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

A creation request may narrow the choice to one category, to domains ending
with one suffix, or to the domains in no category. The pick and the quota are
the same then, among the ready domains that match; a refusal is remembered
per request kind, since one category can be used up while the rest of the
pool is not. A refusal says which category, suffix or domains in no category
it was about (``category``, ``suffix`` or ``uncategorized`` in the detail), so
a page can name it.
"""

import threading
import time
from datetime import datetime
from typing import List, Optional

from fastapi import HTTPException
from sqlalchemy import or_

from app.models import ShortDomain
from app.short.common import takes_per_minute

# How long a "nothing to take" answer is reused without asking the database.
EXHAUSTED_CACHE_SECONDS = 2.0
# Refusals of narrowed requests are kept per category/suffix; this many is
# enough for any real traffic and stops a client from growing the map.
SCOPED_CACHE_ENTRIES = 1000

CODE_EXHAUSTED = 'quota_exhausted'
CODE_EMPTY = 'pool_empty'

_lock = threading.Lock()
# The refusal of the whole pool, which covers every narrowed request too.
_refused = {'minute': -1, 'limit': 0, 'at': 0.0, 'status': 0, 'code': '', 'scope': {}}
# Refusals of single categories or suffixes, by the key the request gave.
_scoped = {}
_scoped_minute = -1


def _ending(scope: dict) -> str:
    """The ending of the sentence that says which domains were meant."""
    if 'category' in scope:
        return f' in the category "{scope["category"]}"'
    if 'suffix' in scope:
        # A suffix of the category list is matched on the ending of the names;
        # anything else is taken for a whole domain name.
        if scope.get('listed') is False:
            return f' named "{scope["suffix"]}"'
        return f' ending with "{scope["suffix"]}"'
    if scope.get('uncategorized'):
        return ' that is in no category'
    return ''


def current_minute() -> int:
    """Natural minute on the host clock. All API workers share it."""
    return int(time.time() // 60)


def seconds_until_next_minute() -> int:
    return 60 - int(time.time() % 60)


def _refuse(status: int, code: str, scope: Optional[dict] = None) -> HTTPException:
    scope = scope or {}
    what = _ending(scope)
    retry_after = seconds_until_next_minute()
    message = (
        f'Every short domain{what} has used its quota for this minute; retry at the next minute'
        if code == CODE_EXHAUSTED else
        f'No short domain{what} is ready: none has been added, all are disabled, or none passed the MX check'
    )
    return HTTPException(
        status_code=status,
        detail={'code': code, 'retry_after': retry_after, 'message': message, **scope},
        headers={'Retry-After': str(retry_after)},
    )


def forget_refusal() -> None:
    """Drop the cached refusals: the set of ready domains may have grown."""
    with _lock:
        _refused['minute'] = -1
        _scoped.clear()


def _current(state: dict, minute: int, limit: int) -> bool:
    return (
        state['minute'] == minute and state['limit'] == limit
        and time.monotonic() - state['at'] < EXHAUSTED_CACHE_SECONDS
    )


def _cached_refusal(minute: int, limit: int) -> Optional[dict]:
    with _lock:
        state = dict(_refused)
    return state if _current(state, minute, limit) else None


def _cached_scoped(key: str, minute: int, limit: int) -> Optional[dict]:
    with _lock:
        state = _scoped.get(key)
        state = dict(state) if state else None
    return state if state is not None and _current(state, minute, limit) else None


def _remember_refusal(minute: int, limit: int, status: int, code: str, scope: dict) -> None:
    with _lock:
        _refused.update(
            minute=minute, limit=limit, at=time.monotonic(), status=status, code=code, scope=scope,
        )


def _remember_scoped(key: str, minute: int, limit: int, status: int, code: str, scope: dict) -> None:
    global _scoped_minute
    with _lock:
        # Keys come from requests: start over when the minute changes, and
        # should a client still send more kinds of request than the map holds.
        if _scoped_minute != minute or len(_scoped) >= SCOPED_CACHE_ENTRIES:
            _scoped.clear()
            _scoped_minute = minute
        _scoped[key] = {
            'minute': minute, 'limit': limit, 'at': time.monotonic(), 'status': status, 'code': code,
            'scope': scope,
        }


def take_domain(
    db, condition: Optional[List] = None, key: str = '', scope: Optional[dict] = None,
) -> ShortDomain:
    """Take one domain out of the queue and charge it against its quota.

    With ``condition`` the domain comes from the ready domains that satisfy it
    (one category, domains ending with one suffix, or the domains in no
    category); ``key`` then tells this kind of request from another, and
    ``scope`` names that category, suffix or set of domains in the message of
    a refusal.

    The row stays locked until the caller commits, so the mailbox insert and
    the quota update succeed or fail together. Raises 429 when every ready
    domain in question is used up for this minute and 503 when there is none.
    """
    minute = current_minute()
    limit = takes_per_minute()
    scope = scope or {}

    cached = _cached_refusal(minute, limit)
    # The whole pool being used up or empty covers every part of it.
    if cached is None and key:
        cached = _cached_scoped(key, minute, limit)
    if cached is not None:
        raise _refuse(cached['status'], cached['code'], cached.get('scope'))

    ready = (ShortDomain.enabled.is_(True), ShortDomain.mx_ok.is_(True))
    quota_left = or_(ShortDomain.take_minute != minute, ShortDomain.take_count < limit)
    matching = list(condition or [])

    # SKIP LOCKED: two workers that pick the same row do not wait on each
    # other; the second one moves on to the next least recently used domain.
    row = (
        db.query(ShortDomain)
        .filter(*ready, quota_left, *matching)
        .order_by(ShortDomain.last_taken_at.asc(), ShortDomain.id.asc())
        .with_for_update(skip_locked=True)
        .first()
    )
    if row is None:
        any_ready = db.query(ShortDomain.id).filter(*ready, *matching).first() is not None
        status, code = (429, CODE_EXHAUSTED) if any_ready else (503, CODE_EMPTY)
        if key:
            _remember_scoped(key, minute, limit, status, code, scope)
        else:
            _remember_refusal(minute, limit, status, code, {})
        raise _refuse(status, code, scope)

    row.take_count = row.take_count + 1 if row.take_minute == minute else 1
    row.take_minute = minute
    row.taken_total = (row.taken_total or 0) + 1
    row.last_taken_at = datetime.utcnow()
    return row
