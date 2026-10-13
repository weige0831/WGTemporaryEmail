"""Incrementing and reading the daily counters (see app.models.stats).

Every counter update is best effort: statistics must never break the operation
they describe. An address is created and the counter is bumped afterwards in its
own transaction, so a failure here loses one increment and nothing else.
"""

import logging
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


def today() -> date:
    """The UTC day the counters are keyed on."""
    return datetime.utcnow().date()


def bump(**deltas: int) -> None:
    """Add to today's counters, creating the row when it is the first event.

    Uses its own session so that a counter failure can never roll back the
    caller's work (an address creation, a cleanup pass); the update is retried
    once if another process inserted the same day in between.
    """
    unknown = set(deltas) - FIELDS
    if unknown:
        raise ValueError(f'unknown stats field(s): {sorted(unknown)}')
    if not any(deltas.values()):
        return

    day = today()
    for attempt in (1, 2):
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
            return
        except IntegrityError:
            # Another process created today's row first: retry as an update.
            session.rollback()
            if attempt == 2:
                logger.warning('Stats: could not record %s for %s', deltas, day)
        except Exception as exc:
            logger.warning('Stats: could not record %s for %s: %s', deltas, day, exc)
            return
        finally:
            if session is not None:
                session.close()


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
