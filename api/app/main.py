"""Tempmail Server FastAPI application"""

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
import faulthandler
import threading
import logging
import os
import sys
import time

from sqlalchemy.exc import TimeoutError as PoolTimeout

from app.config import settings, enforce_credential_policy, reload_settings
from app.database import check_db_connection
from app import adaptive, stats
from app.inflight import InflightLimit, inflight_limit
from app.maintenance import MaintenanceMode, is_on as maintenance_is_on, sync_flag as sync_maintenance_flag
from app.routers import addresses_router, emails_router, admin_router, setup_router, permanent_router
from app.routers.setup import ensure_setup_key
from app.cleanup import run_cleanup_loop
from app.runtime_config import read_config, write_config, write_web_config
from app.short.admin_router import router as short_admin_router
from app.short.router import domain_router as short_domain_router, router as short_router
from app.short.worker import run_worker as run_short_worker

# Configure logging
logging.basicConfig(
    level=getattr(logging, settings.LOG_LEVEL.upper(), logging.INFO),
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s'
)

logger = logging.getLogger(__name__)

def _enforce_credential_policy(cfg) -> None:
    """Compatibility wrapper; the policy also runs on every config reload."""
    enforce_credential_policy(cfg)


# Optional stack dumps: when FAULTHANDLER_SECONDS is set (e.g. 120), Python
# prints the stack of every thread to stderr at that interval. If the service
# ever hangs again (pool exhaustion, deadlock), `docker logs` then shows exactly
# where the threads are stuck instead of leaving us to guess.
#
# The dump is taken by faulthandler.dump_traceback() from a thread of our own:
# it stops the other threads for the moment of the dump. It must not be
# faulthandler.dump_traceback_later(), whose timer thread walks the stacks
# while the threads keep running, without the GIL. On a busy worker that
# crashed the process every few hours - in the middle of writing a stack, and
# without a word, because that thread blocks every signal - and uvicorn
# replaced the worker ("Child process died").
_faulthandler_seconds = int(os.getenv('FAULTHANDLER_SECONDS', '0') or 0)


def _dump_stacks_periodically(interval: float) -> None:
    while True:
        time.sleep(interval)
        sys.stderr.write(f'--- thread stacks of process {os.getpid()}:\n')
        sys.stderr.flush()
        faulthandler.dump_traceback(all_threads=True)


if _faulthandler_seconds > 0:
    faulthandler.enable()
    threading.Thread(
        target=_dump_stacks_periodically, args=(_faulthandler_seconds,), name='stack-dump', daemon=True,
    ).start()

# Create FastAPI app
app = FastAPI(
    title="Tempmail Server API",
    description="Tempmail backend API - receive and manage temporary email addresses",
    version="1.6.25",
    docs_url="/docs" if settings.DOCS_ENABLED else None,
    redoc_url="/redoc" if settings.DOCS_ENABLED else None,
    openapi_url="/openapi.json" if settings.DOCS_ENABLED else None
)

# CORS middleware - configured via config.yaml
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ALLOW_ORIGINS,
    allow_credentials=settings.CORS_ALLOW_CREDENTIALS,
    allow_methods=settings.CORS_ALLOW_METHODS,
    allow_headers=settings.CORS_ALLOW_HEADERS,
)


@app.middleware("http")
async def slow_request_logger(request, call_next):
    """Log slow requests with the route template (never the raw token path)."""
    import time as _time

    start = _time.perf_counter()
    response = await call_next(request)
    elapsed_ms = (_time.perf_counter() - start) * 1000
    if elapsed_ms >= 1000:
        route = request.scope.get("route")
        # The template keeps mailbox tokens out of the log.
        path = getattr(route, "path", "<unmatched>")
        logger.warning(
            "Slow request: %s %s -> %s in %.0f ms",
            request.method, path, response.status_code, elapsed_ms,
        )
    return response


@app.middleware("http")
async def adaptive_load_gate(request, call_next):
    """Apply the host-CPU-driven global budget to user API routes.

    Health and admin routes are exempt: the operator must be able to observe
    and recover the service while the public surface is shedding load.
    """
    path = request.url.path
    if not path.startswith('/api/') or path in (
            '/api/v1/health', '/api/v1/live', '/api/v1/setup/status') \
            or path.startswith('/api/v1/admin/'):
        return await call_next(request)

    browser = adaptive.is_browser(request.headers.get('user-agent', ''))
    refusal = adaptive.gate.admit(browser)
    if refusal is not None:
        status, retry_after = refusal
        return JSONResponse(
            status_code=status,
            content={
                'detail': (
                    'Server is under high load; retry shortly'
                    if status == 503 else
                    'Too many requests; server is under high load'
                )
            },
            headers={'Retry-After': str(retry_after)},
        )
    try:
        return await call_next(request)
    finally:
        adaptive.gate.release(browser)


# Added after the load gate, so it wraps it: a request held at this limit is
# a suspended task that has not built the middleware stack a request inside
# carries. Only the maintenance switch sits outside it.
app.add_middleware(
    InflightLimit,
    limit=inflight_limit(settings.DB_POOL_SIZE + settings.DB_MAX_OVERFLOW),
)

# Outermost: while maintenance is on, visitors get the notice before a request
# takes an in-flight slot or reaches the load gate.
app.add_middleware(MaintenanceMode)


def _validate_connection_budget() -> None:
    """Refuse to start with more DB connections budgeted than PostgreSQL has.

    The API can open pool_size + max_overflow connections; the MX uses the same
    database.pool_size for its own pool. Leave 20 slots for admin/autovacuum.
    With the default max_connections=100 this allows at most
    2*pool_size + max_overflow <= 80 (the admin panel caps it at 70).
    """
    from sqlalchemy import text

    from app.database import SessionLocal

    max_connections = 100
    db = None
    try:
        db = SessionLocal()
        max_connections = int(db.execute(text('SHOW max_connections')).scalar() or 100)
    except Exception as exc:  # pragma: no cover - depends on the live database
        logger.warning("Could not read max_connections (assuming 100): %s", exc)
    finally:
        if db is not None:
            db.close()

    workers = max(1, int(getattr(settings, 'API_WORKERS', 1)))
    api_budget = workers * (settings.DB_POOL_SIZE + settings.DB_MAX_OVERFLOW)
    budget = api_budget + settings.DB_POOL_SIZE
    reserve = 20
    if budget + reserve > max_connections:
        raise Exception(
            'Database connection budget is too high: '
            f'workers({workers}) * (pool_size({settings.DB_POOL_SIZE}) + '
            f'max_overflow({settings.DB_MAX_OVERFLOW})) + MX pool_size({settings.DB_POOL_SIZE}) '
            f'+ reserve({reserve}) = {budget + reserve} > max_connections({max_connections}). '
            'Lower API_WORKERS, database.pool_size or database.max_overflow.'
        )
    logger.info(
        "DB connection budget: API %d worker(s) x %d + MX %d + reserve %d <= max_connections %d",
        workers,
        settings.DB_POOL_SIZE + settings.DB_MAX_OVERFLOW,
        settings.DB_POOL_SIZE,
        reserve,
        max_connections,
    )


def _validate_schema() -> None:
    """Fail fast with an actionable message when an upgrade migration is missing.

    The 1.6.x MX/API write domain/domain_rev on every insert. Without migration
    007 an upgraded instance accepts mail over SMTP but every delivery bounces
    with "column domain does not exist", which is hard to diagnose from logs.
    """
    from sqlalchemy import text

    from app.database import SessionLocal

    db = None
    try:
        db = SessionLocal()
        db.execute(text('SELECT domain, domain_rev FROM addresses LIMIT 1'))
        db.execute(text('SELECT domain, domain_rev FROM emails LIMIT 1'))
    except Exception as exc:
        raise Exception(
            'Database schema is missing the domain/domain_rev columns: '
            f'{exc}. Apply db/migrations/006_*.sql, 007_*.sql and 008_*.sql '
            'in order (psql -f, not inside a transaction) and restart the API/MX.'
        ) from exc
    finally:
        if db is not None:
            db.close()


@app.on_event("startup")
async def startup_event():
    """Run on application startup"""
    # Skip startup tasks in test mode
    if os.getenv("TESTING"):
        logger.info("Running in test mode - skipping startup tasks")
        return

    logger.info("Tempmail Server API starting...")

    # A config copied from the example still carries placeholder credentials.
    # Reject or disable them before anything is served.
    _enforce_credential_policy(settings)

    # Check database connection
    if not check_db_connection():
        logger.error("Failed to connect to database!")
        raise Exception("Database connection failed")

    logger.info("Database connection successful")
    _validate_schema()
    _validate_connection_budget()
    stats.start_flusher()
    adaptive.gate.start()
    logger.info(f"Configured domains: {settings.DOMAINS}")
    logger.info(f"Address lifetime: {settings.ADDRESS_LIFETIME_HOURS}h")
    logger.info(f"CORS allowed origins: {settings.CORS_ALLOW_ORIGINS}")

    # While the instance is uninitialized the setup wizard is reachable
    # unauthenticated, so it is gated by a one-time key. Make sure one exists
    # and print it where only someone with server access can read it.
    if not settings.SETUP_INITIALIZED:
        try:
            key = ensure_setup_key(read_config())
            # ensure_setup_key writes the file directly; keep the in-memory
            # singleton in sync so /setup/status reports setup_key_required.
            settings.SETUP_KEY = key
            logger.warning("=" * 62)
            logger.warning("First-run setup is pending. Setup key: %s", key)
            logger.warning("Enter it in the setup wizard (/setup) to finish initialization.")
            logger.warning("=" * 62)
        except Exception as e:  # never block startup on this
            logger.error("Could not prepare the setup key: %s", e)
    elif settings.SETUP_KEY:
        # Instances initialized before the key was dropped still carry it in
        # config.yaml. It is no longer useful, so remove it at startup.
        try:
            config = read_config()
            if (config.get('setup') or {}).get('key'):
                config.setdefault('setup', {})['key'] = ''
                write_config(config)
                logger.info("Cleared the one-time setup key from config.yaml")
        except Exception as e:  # never block startup on this
            logger.warning("Could not clear the stored setup key: %s", e)

    # If config.yaml was empty/corrupt at import time, ensure_setup_key (or the
    # setup-key cleanup above) may have restored it from config.yaml.bak. The
    # module-level settings still reflect the empty file until this reload;
    # without it the process can run with no domains/admin token even though
    # the recovered file on disk is complete.
    try:
        reload_settings()
    except Exception as e:  # never block startup on a transient read
        logger.warning("Could not reload configuration after startup recovery: %s", e)

    # Publish the handful of settings nginx needs (panel hostname, IP-access
    # policy, TLS/docs switches) into a separate file, so the web container no
    # longer needs config.yaml with its DB password and admin token.
    try:
        write_web_config()
        logger.info("Published web-config.env for the nginx container")
    except Exception as e:
        logger.error("Could not publish web-config.env: %s", e)
    # The pages follow the maintenance switch from the first request on.
    sync_maintenance_flag()

    # Start cleanup thread
    cleanup_thread = threading.Thread(target=run_cleanup_loop, daemon=True)
    cleanup_thread.start()
    logger.info("Cleanup thread started")

    # Background work of the short-domain module (MX checks, its own cleanup).
    # It touches only that module's tables; when its migration is missing it
    # logs the fix once and the rest of the service is unaffected.
    threading.Thread(target=run_short_worker, daemon=True).start()

    # Pool watchdog: a request that hangs keeps its connection until the client
    # gives up, and if enough of them pile up the pool starves and every later
    # request fails. Watching the checked-out count turns that silent failure
    # into a log line (with thread stacks) while it is still developing.
    threading.Thread(target=_pool_watchdog, daemon=True).start()

    # The certificate changes when one is issued or renewed, and with it
    # whether nginx may force HTTPS. Nothing else would rewrite web-config.env
    # at that moment, so the web container would keep serving with the stale
    # flag until the next restart.
    threading.Thread(target=_cert_watch, daemon=True).start()
    threading.Thread(target=_config_watch, daemon=True).start()

    logger.info("Tempmail Server API ready!")


def _config_watch(interval_seconds: int = 5) -> None:
    """Reload config.yaml in every worker after an admin save.

    The admin endpoint reloads only the worker that handled the PUT. With
    multiple uvicorn workers the other processes need the file watcher to pick
    up domain/token changes without a restart.
    """
    import time as _time

    path = settings.CONFIG_PATH
    try:
        last = os.path.getmtime(path)
    except OSError:
        last = 0.0
    while True:
        _time.sleep(interval_seconds)
        try:
            current = os.path.getmtime(path)
            if current == last:
                continue
            reload_settings()
            last = current
            logger.info("Configuration file changed - reloaded settings")
        except Exception as exc:
            logger.warning("Configuration watcher reload failed: %s", exc)


def _cert_watch(interval_seconds: int = 60) -> None:
    """Republish web-config.env when the TLS certificate file changes."""
    import time as _time

    def _stamp() -> float:
        try:
            return os.path.getmtime(settings.TLS_CERT_FILE)
        except OSError:
            return 0.0

    last = _stamp()
    while True:
        _time.sleep(interval_seconds)
        try:
            current = _stamp()
            if current != last:
                write_web_config()
                logger.info("TLS certificate changed - republished web-config.env")
                last = current
        except Exception as exc:  # never let the watcher kill the app
            logger.debug("Certificate watcher error: %s", exc)


def _pool_watchdog(interval_seconds: int = 30) -> None:
    """Log a warning (and dump thread stacks) when the DB pool runs low."""
    import re as _re
    import time as _time

    warned = False
    while True:
        _time.sleep(interval_seconds)
        try:
            from app.database import engine

            if not hasattr(engine, "pool") or not hasattr(engine.pool, "status"):
                continue
            status = engine.pool.status()
            match = _re.search(r"Checked out connections: (\d+)", status)
            if not match:
                continue
            checked_out = int(match.group(1))
            capacity = getattr(engine.pool, "size", lambda: 0)() + getattr(engine.pool, "_max_overflow", 0)
            if capacity and checked_out >= max(1, int(capacity * 0.8)):
                logger.warning("DB pool nearly exhausted (%d/%d): %s", checked_out, capacity, status)
                faulthandler.dump_traceback()
                warned = True
            elif warned:
                logger.info("DB pool back to normal: %s", status)
                warned = False
        except Exception as exc:  # never let the watchdog kill the app
            logger.debug("Pool watchdog error: %s", exc)


@app.on_event("shutdown")
async def shutdown_event():
    """Run on application shutdown"""
    adaptive.gate.stop()
    stats.flush()
    logger.info("Tempmail Server API shutting down...")


@app.get("/api/v1/live")
async def live_check():
    """Cheap process liveness without a database round trip."""
    return {"status": "alive"}


# Health check endpoint with rate limiting
_last_health_check = {"time": 0, "result": None}
_health_check_cache_seconds = 5

@app.get("/api/v1/health")
def health_check():
    """Health check endpoint for monitoring (cached for 5 seconds).

    Deliberately unauthenticated and therefore kept free of configuration
    detail: it reports only service liveness.
    """
    now = time.time()

    # Use cached result if less than 5 seconds old
    if now - _last_health_check["time"] < _health_check_cache_seconds and _last_health_check["result"]:
        return _last_health_check["result"]

    # Perform actual health check
    db_ok = check_db_connection()

    content = {
        "status": "healthy" if db_ok else "unhealthy",
        "database": "connected" if db_ok else "disconnected"
    }
    # Said only while it is on: the check stays free of configuration detail
    # otherwise, and monitoring can tell a closed site from a broken one.
    if maintenance_is_on():
        content["maintenance"] = True

    result = JSONResponse(
        status_code=200 if db_ok else 503,
        content=content,
    )

    # Update cache
    _last_health_check["time"] = now
    _last_health_check["result"] = result

    return result


# Include routers
# The admin router must be registered first: the emails router exposes
# /{token}/emails patterns that would otherwise shadow /admin/emails.
app.include_router(setup_router)
app.include_router(admin_router)
# Short-domain module: its static paths must also come before the emails
# router, or /api/v1/short/<token> would be read as one mailbox token.
app.include_router(short_admin_router)
app.include_router(short_domain_router)
app.include_router(permanent_router)
app.include_router(addresses_router)
app.include_router(short_router)
app.include_router(emails_router)


# Error handlers
@app.exception_handler(404)
async def not_found_handler(request, exc):
    return JSONResponse(
        status_code=404,
        content={"detail": "Not found"}
    )


@app.exception_handler(500)
async def internal_error_handler(request, exc):
    logger.error(f"Internal error: {exc}")
    return JSONResponse(
        status_code=500,
        content={"detail": "Internal server error"}
    )


@app.exception_handler(PoolTimeout)
async def pool_exhausted_handler(request, exc):
    """Every pooled connection was busy for the whole pool_timeout.

    This is the database being slow or unreachable, not a bug: say so with a
    retry hint and one log line. As an unhandled error each of these printed a
    full traceback, and under load the printing alone kept the workers busy.
    """
    route = request.scope.get("route")
    path = getattr(route, "path", "<unmatched>")
    logger.warning("Database pool exhausted: %s %s", request.method, path)
    return JSONResponse(
        status_code=503,
        content={"detail": "Database is busy; retry shortly"},
        headers={"Retry-After": "1"}
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "main:app",
        host=settings.API_HOST,
        port=settings.API_PORT,
        reload=True,  # For development
        log_level=settings.LOG_LEVEL.lower()
    )
