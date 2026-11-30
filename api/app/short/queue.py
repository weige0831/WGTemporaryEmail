"""The queue that hands out short domains for mailbox creation.

Rule: one domain may be taken at most ``takes_per_minute`` times per natural
minute (epoch / 60 on the host clock, the same for every API worker). The
counters live in PostgreSQL, so all workers share one quota. The pick is the
least recently taken ready domain that still has quota, which spreads
mailboxes evenly over the pool.

Nothing is kept in-process except, for two seconds, the knowledge that the
current minute is already exhausted. That keeps a client retrying in a tight
loop from turning every 429 into a database scan, and bounds the staleness
after new domains become ready.
"""

import threading
import time
from datetime import datetime
from typing import Optional

from fastapi import HTTPException
from sqlalchemy import or_

from app.models import ShortDomain
from app.short.common import takes_per_minute

# How long a "nothing to take" answer is reused without asking the database.
EXHAUSTED_CACHE_SECONDS = 2.0

CODE_EXHAUSTED = 'quota_exhausted'
CODE_EMPTY = 'pool_empty'

_lock = threading.Lock()
_refused = {'minute': -1, 'limit': 0, 'at': 0.0, 'status': 0, 'code': ''}


def current_minute() -> int:
    """Natural minute on the host clock. All API workers share it."""
    return int(time.time() // 60)


def seconds_until_next_minute() -> int:
    return 60 - int(time.time() % 60)


def _refuse(status: int, code: str) -> HTTPException:
    retry_after = seconds_until_next_minute()
    message = (
        'Every short domain has used its quota for this minute; retry at the next minute'
        if code == CODE_EXHAUSTED else
        'No short domain is ready: none has been added, all are disabled, or none passed the MX check'
    )
    return HTTPException(
        status_code=status,
        detail={'code': code, 'retry_after': retry_after, 'message': message},
        headers={'Retry-After': str(retry_after)},
    )


def forget_refusal() -> None:
    """Drop the cached refusal: the set of ready domains may have grown."""
    with _lock:
        _refused['minute'] = -1


def _cached_refusal(minute: int, limit: int) -> Optional[dict]:
    with _lock:
        state = dict(_refused)
    if state['minute'] == minute and state['limit'] == limit \
            and time.monotonic() - state['at'] < EXHAUSTED_CACHE_SECONDS:
        return state
    return None


def _remember_refusal(minute: int, limit: int, status: int, code: str) -> None:
    with _lock:
        _refused.update(minute=minute, limit=limit, at=time.monotonic(), status=status, code=code)


def take_domain(db) -> ShortDomain:
    """Take one domain out of the queue and charge it against its quota.

    The row stays locked until the caller commits, so the mailbox insert and
    the quota update succeed or fail together. Raises 429 when every ready
    domain is used up for this minute and 503 when no domain is ready at all.
    """
    minute = current_minute()
    limit = takes_per_minute()

    cached = _cached_refusal(minute, limit)
    if cached is not None:
        raise _refuse(cached['status'], cached['code'])

    ready = (ShortDomain.enabled.is_(True), ShortDomain.mx_ok.is_(True))
    quota_left = or_(ShortDomain.take_minute != minute, ShortDomain.take_count < limit)

    # SKIP LOCKED: two workers that pick the same row do not wait on each
    # other; the second one moves on to the next least recently used domain.
    row = (
        db.query(ShortDomain)
        .filter(*ready, quota_left)
        .order_by(ShortDomain.last_taken_at.asc(), ShortDomain.id.asc())
        .with_for_update(skip_locked=True)
        .first()
    )
    if row is None:
        any_ready = db.query(ShortDomain.id).filter(*ready).first() is not None
        status, code = (429, CODE_EXHAUSTED) if any_ready else (503, CODE_EMPTY)
        _remember_refusal(minute, limit, status, code)
        raise _refuse(status, code)

    row.take_count = row.take_count + 1 if row.take_minute == minute else 1
    row.take_minute = minute
    row.taken_total = (row.taken_total or 0) + 1
    row.last_taken_at = datetime.utcnow()
    return row
