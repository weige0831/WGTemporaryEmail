"""Maintenance mode: visitors are told the service is down, the operator stays in.

Switched by ``maintenance.enabled`` in config.yaml - on the settings page of
the panel, or by hand: every API worker reloads the file within seconds.
While it is on:

  - the API answers every visitor request with 503 and a notice, before
    anything else on the stack spends a thread, a database connection or an
    in-flight slot;
  - the pages nginx serves answer with the same notice (nginx tests a flag
    file that this module keeps in the shared web-config volume);
  - the admin API, the health checks and the setup wizard stay available, so
    the mode can always be switched off again from the panel;
  - the MX keeps accepting mail: nothing is lost while the site is closed.
"""
import logging
import os

from starlette.responses import JSONResponse

from app.config import settings
from app.runtime_config import WEB_CONFIG_PATH

logger = logging.getLogger(__name__)

# nginx tests this file for every page request (web/locations.conf).
FLAG_PATH = os.path.join(os.path.dirname(WEB_CONFIG_PATH), 'maintenance.on')
RETRY_AFTER_SECONDS = 300
# Closed to visitors while maintenance is on ...
GUARDED = ('/api/', '/docs', '/redoc', '/openapi.json')
# ... except what the operator and the infrastructure needs.
OPEN = ('/api/v1/admin', '/api/v1/setup', '/api/v1/health', '/api/v1/live')


def is_on() -> bool:
    return bool(getattr(settings, 'MAINTENANCE_ENABLED', False))


def closed(path: str) -> bool:
    """Whether a request for this path is refused while maintenance is on.

    The open paths are whole prefixes only: /api/v1/health is the health
    check, /api/v1/health-something else is a visitor's path like any other.
    """
    if not path.startswith(GUARDED):
        return False
    return not any(path == prefix or path.startswith(prefix + '/') for prefix in OPEN)


def sync_flag() -> None:
    """Create or remove the flag file nginx tests, to match the setting.

    Called whenever a worker has loaded the configuration, never on a timer:
    a worker only syncs the state it has just read, so workers that have not
    reloaded yet cannot undo it.
    """
    directory = os.path.dirname(FLAG_PATH)
    if not directory:
        return
    try:
        os.makedirs(directory, exist_ok=True)
        # nginx tests the file from its worker process, which runs as its own
        # user: it must be able to look inside the directory. The API creates
        # it for itself (0770), which keeps that user out.
        os.chmod(directory, 0o755)
        if is_on():
            with open(FLAG_PATH, 'a'):
                pass
        elif os.path.exists(FLAG_PATH):
            os.remove(FLAG_PATH)
    except OSError as exc:
        logger.warning('Maintenance flag %s could not be updated: %s', FLAG_PATH, exc)


def refusal() -> JSONResponse:
    """What every visitor request gets while maintenance is on."""
    return JSONResponse(
        status_code=503,
        content={
            'detail': {
                'code': 'maintenance',
                'message': 'Service is under maintenance. Please try again later.',
            }
        },
        headers={
            'Retry-After': str(RETRY_AFTER_SECONDS),
            'Cache-Control': 'no-store',
            # Lets the web panel show its own words for this instead of a generic error.
            'X-Maintenance-Mode': '1',
        },
    )


class MaintenanceMode:
    """Pure ASGI, so the notice costs no thread and needs no in-flight slot."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope['type'] == 'http' and is_on() and closed(scope['path']):
            await refusal()(scope, receive, send)
            return
        await self.app(scope, receive, send)
