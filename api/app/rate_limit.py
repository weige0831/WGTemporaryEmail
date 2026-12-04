"""In-memory sliding-window rate limiting.

Used to protect the public API and the admin API from brute-force and
resource-exhaustion abuse.

The limiter is process-local: each uvicorn worker keeps its own counters.
With ``API_WORKERS=N`` the effective aggregate budget for a configured limit
can therefore be up to N times that limit (requests are distributed by nginx
across workers). This is deliberate: the deployment has no Redis/shared
store, and the edge limits plus the CPU-aware gate remain the global
backstops. The values are still useful per-client guards, but they are not an
exact global quota.

An IPv6 client counts by its /64, the smallest block a provider hands out: a
host has a whole /64 to itself and could otherwise take a fresh bucket with
every request. The table of counters only holds clients seen inside the
window, again so that a flood of new addresses cannot grow it without end.
"""

import ipaddress
import os
import threading
import time
from collections import defaultdict, deque
from functools import lru_cache

from fastapi import HTTPException, Request

from app.config import settings

# A window holds monotonic timestamps of recent requests per key.
_WINDOWS: "defaultdict[str, deque]" = defaultdict(deque)
_LOCK = threading.Lock()
_LAST_SWEEP = 0.0
_LONGEST_WINDOW = 60.0
# Sweep at most this often, and only do the work when the table is large
# enough for it to matter (keeps the common path O(1)).
_SWEEP_INTERVAL_SECONDS = 10
_SWEEP_MIN_KEYS = 512
# Keys a table may hold: about a hundred bytes each with the deque, so this
# is some tens of MB in the worst case rather than the container's whole
# memory. Past it, clients not seen yet share one bucket.
_MAX_KEYS = 50000


def _sweep_locked(now: float, force: bool = False) -> None:
    """Forget the keys that have seen no request for a whole window."""
    global _LAST_SWEEP
    if not force and (now - _LAST_SWEEP < _SWEEP_INTERVAL_SECONDS or len(_WINDOWS) < _SWEEP_MIN_KEYS):
        return
    _LAST_SWEEP = now
    idle = [key for key, q in _WINDOWS.items() if not q or now - q[-1] >= _LONGEST_WINDOW]
    for key in idle:
        del _WINDOWS[key]


def _is_allowed(key: str, limit: int, window_seconds: int) -> bool:
    """Return True if the request should be allowed, False if rate-limited."""
    global _LONGEST_WINDOW
    now = time.monotonic()
    _LONGEST_WINDOW = max(_LONGEST_WINDOW, float(window_seconds))
    with _LOCK:
        if key not in _WINDOWS and len(_WINDOWS) >= _MAX_KEYS:
            _sweep_locked(now, force=True)
            if len(_WINDOWS) >= _MAX_KEYS:
                # Full: new clients wait their turn together rather than
                # each taking a bucket of their own.
                key = key.split(":", 1)[0] + ":overflow"
        q = _WINDOWS[key]
        # Drop timestamps older than the window.
        while q and now - q[0] >= window_seconds:
            q.popleft()
        if len(q) >= limit:
            return False
        q.append(now)
        _sweep_locked(now)
        return True


@lru_cache(maxsize=65536)
def _client_key(address: str) -> str:
    """The bucket a client address counts in: an IPv6 address by its /64."""
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return address
    if ip.version == 6:
        mapped = ip.ipv4_mapped
        if mapped is not None:
            return str(mapped)
        return str(ipaddress.ip_network("%s/64" % ip, strict=False).network_address)
    return address


def get_client_ip(request: Request) -> str:
    """Resolve the client IP, trusting nginx's X-Forwarded-For override.

    The nginx config sets `proxy_set_header X-Forwarded-For $remote_addr`
    (overwrite, not append), so the header carries the single real client IP.
    When the API is hit directly (local dev), fall back to the socket peer.
    """
    xff = request.headers.get("x-forwarded-for")
    if xff:
        return xff.split(",")[0].strip()
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


def client_bucket(request: Request) -> str:
    """What the client counts as for the limiter: see _client_key."""
    return _client_key(get_client_ip(request))


def ip_rate_limit(
    limit: int,
    window_seconds: int = 60,
    scope: str = "",
    setting_name: str = "",
):
    """Return a FastAPI dependency enforcing a per-client request budget.

    `limit` is the built-in default; when `setting_name` is given the value is
    read from the config (settings.<setting_name>) on every request, so the
    operator can adjust it from the admin panel without a restart. A value of 0
    disables the limit entirely.

    Disabled when TESTING is set so the test suite is unaffected.
    """

    def dependency(request: Request) -> None:
        if os.getenv("TESTING"):
            return

        effective = limit
        if setting_name:
            try:
                effective = int(getattr(settings, setting_name, limit))
            except (TypeError, ValueError):
                effective = limit
        if effective <= 0:
            return

        key = f"{scope}:{client_bucket(request)}"
        if not _is_allowed(key, effective, window_seconds):
            raise HTTPException(
                status_code=429,
                detail="Too many requests",
                headers={"Retry-After": str(window_seconds)},
            )

    return dependency
