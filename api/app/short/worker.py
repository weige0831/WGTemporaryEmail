"""Background work of the short-domain module: MX checks, cleanup, storage cap.

A pass checks every due domain and writes all of its results in one
transaction: an import is checked about a second after it lands, and it
enters the pool as a whole once checked - not batch by batch.

A check also works the switch: a domain whose MX records no longer point
here is switched off (and marked as switched off by the check), and switched
back on by a later check once they do again. The first wrong verdict is
looked at again three minutes later, so a repaired record is noticed at
once; a domain that is still wrong then is left to its regular rounds. Only
domains that are switched on, or were switched off by the check, are ever
looked at: one the operator switched off stays off.

Every API worker starts this thread, but only the leader does the work. The
others block on flock and take over by themselves when the leader exits, so
a restarted worker never leaves the module without its checker.
"""

import logging
import os
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta

from sqlalchemy import func, or_, text

from app import stats
from app.database import SessionLocal
from app.models import ShortAddress, ShortAttachment, ShortDomain, ShortEmail
from app.short import domains, mxcheck, queue
from app.short.common import max_storage_mb, mx_check_minutes

logger = logging.getLogger(__name__)

# The worker looks for due domains this often, so a fresh import is checked
# about a second after it lands instead of at a slow tick. With nothing due
# that is one indexed query per second.
POLL_INTERVAL_SECONDS = 1
# How long the loop waits after a round that raised.
FAILED_INTERVAL_SECONDS = 60
# The DNS lookups of a pass run this many at a time.
CHECK_CONCURRENCY = 50
# A lookup that got no answer at all is retried this soon.
ERROR_RETRY = timedelta(minutes=2)
# A domain a check has just found wrong is looked at again this soon; one
# that is still wrong then goes back to its regular interval.
RECHECK_AFTER = timedelta(minutes=3)
# On PostgreSQL the verdicts of a pass are written in set-based statements of
# this many rows (eight values each, well below the parameter limit), all in
# the same transaction.
_STATEMENT_ROWS = 1000

# One statement updates many domains at once: the pool changes for the whole
# batch in a single step and the row locks are held for milliseconds. A
# domain the operator switched off while the lookups ran is left alone.
_BULK_UPDATE = text("""
    WITH verdict (id, mx_ok, mx_records, check_error, checked_at, next_check_at,
                  enabled, auto_disabled) AS (VALUES {values})
    UPDATE short_domains AS d
       SET mx_ok = v.mx_ok,
           mx_records = v.mx_records,
           check_error = v.check_error,
           checked_at = v.checked_at,
           next_check_at = v.next_check_at,
           enabled = v.enabled,
           auto_disabled = v.auto_disabled
      FROM verdict AS v
     WHERE d.id = v.id AND (d.enabled OR d.auto_disabled)
""")

CLEANUP_INTERVAL_SECONDS = 15 * 60
STORAGE_INTERVAL_SECONDS = 60 * 60
# Deletes go in slices so a large pool never produces one huge transaction.
CLEANUP_BATCH = 2000
TRIM_BATCH = 2000

LOCK_PATH = '/tmp/tempmail-short-worker.lock'


def run_worker() -> None:
    """Thread body, started by the API at startup."""
    leader = _become_leader()
    logger.info('Short-domain worker started (leader=%s)', leader is not None)

    last_cleanup = last_storage = 0.0
    reported = _ReportOnce()
    while True:
        failed = False
        try:
            check_due_domains()
        except Exception as exc:
            failed = True
            reported.error('Short-domain MX check failed', exc)
        now = time.monotonic()
        # The timestamps move on success only, so a failed job is retried on
        # the next round instead of after a whole interval.
        if now - last_cleanup >= CLEANUP_INTERVAL_SECONDS:
            try:
                deleted = cleanup_expired()
            except Exception as exc:
                failed = True
                reported.error('Short-domain cleanup failed', exc)
            else:
                last_cleanup = now
                if deleted:
                    logger.info('Short-domain cleanup: %d expired mailbox(es) removed', deleted)
        if now - last_storage >= STORAGE_INTERVAL_SECONDS:
            try:
                trimmed = enforce_storage_limit()
            except Exception as exc:
                failed = True
                reported.error('Short-domain storage trim failed', exc)
            else:
                last_storage = now
                if trimmed:
                    logger.info('Short-domain storage cap: %d oldest email(s) removed', trimmed)
        if failed:
            # Typically the module's migration is not applied yet: do not
            # retry every second.
            time.sleep(FAILED_INTERVAL_SECONDS)
        else:
            reported.recovered()
            time.sleep(POLL_INTERVAL_SECONDS)


class _ReportOnce:
    """Log a repeating failure once, then stay quiet until its text changes."""

    def __init__(self):
        self._messages = set()
        self._failed = False

    def error(self, prefix: str, exc: Exception) -> None:
        self._failed = True
        message = f'{prefix}: {type(exc).__name__}: {exc}'
        if message in self._messages:
            return
        self._messages.add(message)
        logger.error('%s (further occurrences are not repeated)', message, exc_info=exc)

    def recovered(self) -> None:
        self._messages.clear()
        if self._failed:
            self._failed = False
            logger.info('Short-domain worker recovered')


def _become_leader():
    """Hold the cross-process lock for this thread's lifetime.

    Blocks while another worker holds it and returns as soon as that worker
    is gone, which is the takeover. Without fcntl (Windows development) or
    when the lock file cannot be created, every process runs the loop: the
    work is idempotent, so that costs only duplicate DNS lookups.
    """
    try:
        import fcntl
    except ImportError:
        return None
    try:
        # Held for the lifetime of the thread on purpose.
        handle = open(os.getenv('SHORT_WORKER_LOCK_PATH', LOCK_PATH), 'a+')  # noqa: SIM115
    except OSError as exc:
        logger.warning('Short-domain worker lock unavailable (%s); running unlocked', exc)
        return None
    while True:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX)
            return handle
        except OSError:
            time.sleep(5)


def verdict_fields(verdict: 'mxcheck.Verdict', now: datetime,
                   current_ok: bool, current_records, current_checked_at,
                   current_enabled: bool = True, current_auto_disabled: bool = False) -> dict:
    """The columns one check result sets.

    A definitive answer works the switch: a wrong MX switches the domain off
    and marks it as switched off by the check, a correct one switches it back
    on. An unanswered lookup keeps everything as it was except the error text
    and the retry time, so a resolver hiccup can neither switch a working
    domain off nor leave a broken one on.

    The first wrong verdict about a domain, found by a check, is looked at
    again three minutes later; if it has not cleared by then, the domain is
    looked at again only at its regular interval, like every other.
    """
    if verdict.kind == mxcheck.ERROR:
        return {
            'mx_ok': bool(current_ok),
            'enabled': bool(current_enabled),
            'auto_disabled': bool(current_auto_disabled),
            'mx_records': current_records,
            'checked_at': current_checked_at,
            'check_error': verdict.message[:255],
            'next_check_at': now + ERROR_RETRY,
        }
    ok = verdict.kind == mxcheck.OK
    regular = timedelta(minutes=mx_check_minutes())
    # Not checked before, or fine at its last check: this verdict is what
    # finds the domain wrong.
    first_wrong = bool(current_ok) or current_checked_at is None
    return {
        'mx_ok': ok,
        # Every due domain is the check's to switch (one the operator
        # switched off is never due): on while its MX points here, otherwise
        # off and marked as switched off by the check.
        'enabled': ok,
        'auto_disabled': not ok,
        'mx_records': ', '.join(verdict.records)[:2000],
        'checked_at': now,
        'check_error': '' if ok else verdict.message[:255],
        'next_check_at': now + (regular if ok or not first_wrong else RECHECK_AFTER),
    }


def check_due_domains(db=None) -> int:
    """Check every due domain and write all results in one transaction.

    Due are the switched-on domains and those the check switched off itself,
    whose next check is due. A pass covers the whole set, however large, so
    an import becomes usable as a whole once it has been checked. Returns how
    many domains were checked.
    """
    owns_session = db is None
    db = db or SessionLocal()
    try:
        due = (
            db.query(
                ShortDomain.id, ShortDomain.domain, ShortDomain.mx_ok,
                ShortDomain.mx_records, ShortDomain.checked_at,
                ShortDomain.enabled, ShortDomain.auto_disabled,
            )
            .filter(
                or_(ShortDomain.enabled.is_(True), ShortDomain.auto_disabled.is_(True)),
                ShortDomain.next_check_at <= datetime.utcnow(),
            )
            .order_by(ShortDomain.next_check_at, ShortDomain.id)
            .all()
        )
        if not due:
            return 0
        # The lookups of a full pool take minutes. End the read transaction
        # here: a session that sits in a transaction doing nothing is ended
        # by PostgreSQL after idle_in_transaction_session_timeout (60 s in
        # this project's compose file), and the results could not be written.
        # The rows are loaded; nothing is written until they all are in.
        db.commit()

        # Only the lookups run in threads; the database is touched here.
        started = time.monotonic()
        names = [row.domain for row in due]
        with ThreadPoolExecutor(
            max_workers=min(CHECK_CONCURRENCY, len(names)), thread_name_prefix='short-mx'
        ) as pool:
            verdicts = list(pool.map(_safe_lookup, names))

        finished = datetime.utcnow()
        spent = time.monotonic() - started
        rows, wrong, unresolved, newly_ready, off, on = [], 0, 0, 0, 0, 0
        for row, verdict in zip(due, verdicts):
            fields = verdict_fields(
                verdict, finished, row.mx_ok, row.mx_records, row.checked_at,
                row.enabled, row.auto_disabled,
            )
            wrong += verdict.kind == mxcheck.WRONG
            unresolved += verdict.kind == mxcheck.ERROR
            newly_ready += bool(fields['mx_ok']) and not row.mx_ok
            off += not fields['enabled'] and bool(row.enabled)
            on += bool(fields['enabled']) and not row.enabled
            rows.append({'id': row.id, **fields})

        _apply_verdicts(db, rows)
        db.commit()
        if newly_ready:
            # Domains just became usable: drop this worker's memory of an
            # empty pool so the queue can hand them out right away.
            queue.forget_refusal()

        logger.info(
            'Short-domain MX check: %d checked, %d not pointing here, %d switched off, %d unanswered, '
            '%d newly usable, %d switched back on, in %.1f s',
            len(due), wrong, off, unresolved, newly_ready, on, spent,
        )
        return len(due)
    except Exception:
        db.rollback()
        raise
    finally:
        if owns_session:
            db.close()


_COLUMNS = ('id', 'mx_ok', 'mx_records', 'check_error', 'checked_at', 'next_check_at', 'enabled', 'auto_disabled')
_CASTS = ('int', 'boolean', 'text', 'text', 'timestamp', 'timestamp', 'boolean', 'boolean')


def _bulk_statement(chunk):
    """The set-based UPDATE for one slice of the verdicts, and its parameters."""
    values, params = [], {}
    for index, row in enumerate(chunk):
        # A space before each cast: SQLAlchemy does not recognise a bind
        # parameter that is immediately followed by "::".
        values.append('(' + ', '.join(
            f':{column}_{index} ::{cast}' for column, cast in zip(_COLUMNS, _CASTS)) + ')')
        for column in _COLUMNS:
            params[f'{column}_{index}'] = row[column]
    return text(_BULK_UPDATE.text.format(values=', '.join(values))), params


def _apply_verdicts(db, rows) -> None:
    """Write every verdict of a pass inside the open transaction."""
    if not rows:
        return
    if db.get_bind().dialect.name != 'postgresql':
        # SQLite (tests): row by row, still one transaction.
        db.bulk_update_mappings(ShortDomain, rows)
        return
    for start in range(0, len(rows), _STATEMENT_ROWS):
        statement, params = _bulk_statement(rows[start:start + _STATEMENT_ROWS])
        db.execute(statement, params)


def _safe_lookup(domain: str) -> 'mxcheck.Verdict':
    """lookup_mx is written never to raise; this makes that a guarantee, so
    one domain that crashes the lookup cannot hold back the whole batch."""
    try:
        return mxcheck.lookup_mx(domain)
    except Exception as exc:  # pragma: no cover - defensive
        return mxcheck.Verdict(mxcheck.ERROR, [], f'lookup crashed ({type(exc).__name__})')


def cleanup_expired(db=None) -> int:
    """Delete expired mailboxes with their mail. Returns how many went."""
    owns_session = db is None
    db = db or SessionLocal()
    deleted = purged = 0
    try:
        while True:
            batch = [
                row[0] for row in db.query(ShortAddress.id)
                .filter(ShortAddress.expires_at <= datetime.utcnow())
                .order_by(ShortAddress.expires_at)
                .limit(CLEANUP_BATCH)
                .all()
            ]
            if not batch:
                break
            mailboxes, mails = domains.delete_mailboxes_counted(db, batch)
            deleted += mailboxes
            purged += mails
            db.commit()
            if len(batch) < CLEANUP_BATCH:
                break
            time.sleep(0.05)
        if deleted or purged:
            # The dashboard's "cleaned up" figures cover this module's mail too.
            stats.bump(addresses_deleted=deleted, emails_purged=purged)
        return deleted
    except Exception:
        db.rollback()
        raise
    finally:
        if owns_session:
            db.close()


def enforce_storage_limit(db=None) -> int:
    """Trim the oldest mail while the module's mail exceeds shortmail.max_storage_mb."""
    limit_mb = max_storage_mb()
    if limit_mb <= 0:
        return 0
    owns_session = db is None
    db = db or SessionLocal()
    deleted = 0
    try:
        used = db.query(func.coalesce(func.sum(ShortEmail.size_bytes), 0)).scalar() or 0
        limit = limit_mb * 1024 * 1024
        while used > limit:
            oldest = (
                db.query(ShortEmail.id, ShortEmail.size_bytes)
                .order_by(ShortEmail.received_at)
                .limit(TRIM_BATCH)
                .all()
            )
            if not oldest:
                break
            # Only as much of the oldest mail as brings the total back down.
            ids, freed = [], 0
            for email_id, size in oldest:
                ids.append(email_id)
                freed += size or 0
                if used - freed <= limit:
                    break
            db.query(ShortAttachment).filter(ShortAttachment.email_id.in_(ids)).delete(synchronize_session=False)
            db.query(ShortEmail).filter(ShortEmail.id.in_(ids)).delete(synchronize_session=False)
            db.commit()
            used -= freed
            deleted += len(ids)
        if deleted:
            stats.bump(emails_purged=deleted)
        return deleted
    except Exception:
        db.rollback()
        raise
    finally:
        if owns_session:
            db.close()
