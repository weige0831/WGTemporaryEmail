"""Incrementing and reading the daily counters (see app.models.stats).

Every counter update is best effort: statistics must never break the operation
they describe. Counters are accumulated in memory and flushed in batches, so
the creation/receipt path does not pay for a separate database transaction per
event. A crash can lose at most the last flush window (a few seconds).
"""

import logging
import os
import threading
import time
from datetime import date, datetime, timedelta
from typing import Dict, List, Optional

from sqlalchemy.exc import IntegrityError

from app.database import SessionLocal
from app.models import StatsDaily

logger = logging.getLogger(__name__)

# Columns that may be incremented, to catch typos early.
FIELDS = {
    'addresses_created', 'permanent_created',
    'emails_received', 'permanent_emails_received', 'bytes_received',
    'addresses_deleted', 'emails_purged',
}

# Window selector values accepted by the API and offered by the panel.
WINDOWS = {'1d': 1, '7d': 7, '30d': 30, '365d': 365, 'all': None}

try:
    _FLUSH_SECONDS = float(os.getenv('STATS_BATCH_SECONDS', '5'))
except ValueError:
    _FLUSH_SECONDS = 5.0

# One bucket per UTC day; the flusher normally sees a single day.
_buffer: Dict[date, Dict[str, int]] = {}
_buffer_lock = threading.Lock()
_flusher_started = False


def today() -> date:
    """The UTC day the counters are keyed on."""
    return datetime.utcnow().date()


def _write_day(day: date, deltas: Dict[str, int]) -> bool:
    """Persist one day's accumulated deltas; retry once on a row race."""
    session = None
    try:
        session = SessionLocal()
        updated = session.query(StatsDaily).filter(StatsDaily.day == day).update(
            {name: getattr(StatsDaily, name) + value
             for name, value in deltas.items() if value},
            synchronize_session=False,
        )
        if not updated:
            session.add(StatsDaily(day=day, **deltas))
        session.commit()
        return True
    except IntegrityError:
        # Another process created today's row first: retry as an update.
        session.rollback()
        try:
            session.query(StatsDaily).filter(StatsDaily.day == day).update(
                {name: getattr(StatsDaily, name) + value
                 for name, value in deltas.items() if value},
                synchronize_session=False,
            )
            session.commit()
            return True
        except Exception as exc:
            logger.warning('Stats: could not record %s for %s: %s', deltas, day, exc)
            return False
    except Exception as exc:
        logger.warning('Stats: could not record %s for %s: %s', deltas, day, exc)
        return False
    finally:
        if session is not None:
            session.close()


def _flush_locked() -> None:
    if not _buffer:
        return
    snapshot = {day: dict(values) for day, values in _buffer.items() if values}
    _buffer.clear()
    for day, deltas in snapshot.items():
        if not _write_day(day, deltas):
            # Keep the deltas for the next flush instead of silently losing
            # them; the buffer stays tiny because it is one dict per day.
            target = _buffer.setdefault(day, {})
            for name, value in deltas.items():
                target[name] = target.get(name, 0) + value


def flush() -> None:
    """Flush all buffered counters now (used by shutdown and tests)."""
    with _buffer_lock:
        _flush_locked()


def reset_buffer() -> None:
    """Discard buffered counters (test isolation helper)."""
    with _buffer_lock:
        _buffer.clear()


def start_flusher() -> None:
    """Start the periodic flush thread (no-op in tests / when disabled)."""
    global _flusher_started
    if _flusher_started or _FLUSH_SECONDS <= 0:
        return
    _flusher_started = True

    def loop() -> None:
        while True:
            time.sleep(_FLUSH_SECONDS)
            try:
                flush()
            except Exception as exc:  # never let the thread die
                logger.warning('Stats flusher error: %s', exc)

    threading.Thread(target=loop, daemon=True, name='stats-flusher').start()


def bump(**deltas: int) -> None:
    """Accumulate counters for today; flush immediately in tests/if disabled."""
    unknown = set(deltas) - FIELDS
    if unknown:
        raise ValueError(f'unknown stats field(s): {sorted(unknown)}')
    if not any(deltas.values()):
        return

    day = today()
    with _buffer_lock:
        bucket = _buffer.setdefault(day, {})
        for name, value in deltas.items():
            if value:
                bucket[name] = bucket.get(name, 0) + value
        # Tests need to observe the counters immediately; operators can also
        # set STATS_BATCH_SECONDS=0 to restore the old synchronous behaviour.
        if os.getenv('TESTING') or _FLUSH_SECONDS <= 0:
            _flush_locked()


def series(db, days: Optional[int]) -> List[Dict]:
    """Counter rows for the window, oldest first, empty days included.

    `days=None` means "everything recorded so far".
    """
    query = db.query(StatsDaily)
    if days:
        query = query.filter(StatsDaily.day >= today() - timedelta(days=days - 1))
    rows = {row.day: row for row in query.all()}

    if days is None:
        first = min(rows) if rows else today()
    else:
        first = today() - timedelta(days=days - 1)

    points = []
    day = first
    end = today()
    while day <= end:
        row = rows.get(day)
        points.append({
            'day': day.isoformat(),
            'addresses_created': row.addresses_created if row else 0,
            'permanent_created': row.permanent_created if row else 0,
            'emails_received': row.emails_received if row else 0,
            'permanent_emails_received': row.permanent_emails_received if row else 0,
            'bytes_received': row.bytes_received if row else 0,
            'addresses_deleted': row.addresses_deleted if row else 0,
            'emails_purged': row.emails_purged if row else 0,
        })
        day += timedelta(days=1)
    return points


def group_series(points: List[Dict], bucket: int) -> List[Dict]:
    """Merge consecutive days into buckets so long windows stay readable."""
    if bucket <= 1:
        return points

    grouped = []
    for start in range(0, len(points), bucket):
        chunk = points[start:start + bucket]
        merged = dict(chunk[0])
        for key in ('addresses_created', 'permanent_created', 'emails_received',
                    'permanent_emails_received', 'bytes_received',
                    'addresses_deleted', 'emails_purged'):
            merged[key] = sum(item[key] for item in chunk)
        merged['to'] = chunk[-1]['day']
        grouped.append(merged)
    return grouped


def bucket_days_for(window: str) -> int:
    """Chart granularity: daily up to a month, weekly up to a year, monthly beyond."""
    if window in ('1d', '7d', '30d'):
        return 1
    if window == '365d':
        return 7
    return 30
