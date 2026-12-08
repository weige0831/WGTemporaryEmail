"""Settings access and small helpers shared by the short-domain module.

Every knob of the module lives in the ``shortmail`` section of config.yaml,
so it can be changed without touching anything the temp/permanent mailboxes
use. Values are read on each call because the settings singleton is reloaded
in place after an admin save.
"""

import logging

from fastapi import HTTPException
from sqlalchemy import text

from app.config import settings

logger = logging.getLogger(__name__)

STATUS_READY = 'ready'
STATUS_PENDING = 'pending'
STATUS_MX_FAILED = 'mx_failed'
STATUS_DISABLED = 'disabled'
STATUSES = (STATUS_READY, STATUS_PENDING, STATUS_MX_FAILED, STATUS_DISABLED)

# Once the tables have been seen, they stay; only the failure is re-checked.
_schema = {'ok': False}


def _int(name: str, default: int, lo: int = None, hi: int = None) -> int:
    """settings.<name> as an int, clamped to [lo, hi]; the default on garbage."""
    try:
        value = int(getattr(settings, name, default))
    except (TypeError, ValueError):
        value = default
    if lo is not None:
        value = max(lo, value)
    if hi is not None:
        value = min(hi, value)
    return value


def lifetime_hours() -> int:
    return _int('SHORT_LIFETIME_HOURS', 12, 1, 720)


def mx_check_minutes() -> int:
    return _int('SHORT_MX_CHECK_MINUTES', 480, 1, 1440)


def mx_gone_disable_after() -> int:
    """How many checks in a row may find no MX record (or no such domain)
    before the check disables the domain for good; 0 = never."""
    return _int('SHORT_MX_GONE_DISABLE_AFTER', 15, 0, 1000)


def takes_per_minute() -> int:
    return _int('SHORT_TAKES_PER_MINUTE', 2, 1, 20)


def max_storage_mb() -> int:
    return _int('SHORT_MAX_STORAGE_MB', 51200, 0)


def allow_api_creation() -> bool:
    return getattr(settings, 'SHORT_ALLOW_API_CREATION', True) is not False


def ensure_ready(db) -> None:
    """503 with the fix when the module's tables (or a column a later
    migration added, which the endpoints of the module read) are missing.

    The tables come from db/migrations/009_short_domains.sql. Nothing else in
    the service depends on them, so a missing migration must not surface as a
    bare 500 on this module's endpoints.
    """
    if _schema['ok']:
        return
    try:
        # PostgreSQL names the unknown column whether or not the table has rows.
        db.execute(text('SELECT auto_disabled, category, suffix, gone_streak, retired_at FROM short_domains LIMIT 1'))
    except Exception:
        logger.error(
            'short-domain module is not installed completely: apply '
            'db/migrations/009_short_domains.sql, db/migrations/010_short_domain_auto_disable.sql, '
            'db/migrations/011_short_domain_scale.sql and db/migrations/012_short_domain_retire.sql'
        )
        raise HTTPException(
            status_code=503,
            detail='Short-domain module is not installed: apply db/migrations/009_short_domains.sql, '
                   'db/migrations/010_short_domain_auto_disable.sql, db/migrations/011_short_domain_scale.sql '
                   'and db/migrations/012_short_domain_retire.sql',
        )
    _schema['ok'] = True
