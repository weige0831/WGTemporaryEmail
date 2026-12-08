"""Background work of the short-domain module: MX checks, cleanup, storage cap.

A pass works through the due domains in slices. The domains that were never
checked come first - a fresh import, a domain switched back on by hand - and
then the longest overdue, so a large backlog never holds an import back. An
import of up to 5,000 names (the most one request adds) is one slice, and a
slice is written in one transaction: it enters the pool as a whole once
checked. A slice whose lookups are slow (a zone that answers with timeouts)
is written as far as it got after half a minute, and the pass holds one slice
in memory however many domains are due.

A check also works the switch: a domain whose MX records no longer point
here is switched off (and marked as switched off by the check), and switched
back on by a later check once they do again. The first wrong verdict is
looked at again three minutes later, so a repaired record is noticed at
once; a domain that is still wrong then is left to its regular rounds. Only
domains that are switched on, or were switched off by the check, are ever
looked at: one the operator switched off stays off.

A domain that can no longer receive mail here - a check that finds no MX
record, or no such domain - counts: after shortmail.mx_gone_disable_after
such checks in a row (15 by default) it is switched off for good, which
makes it a domain like one the operator switched off (not looked at again,
and back on only by hand). Any other answer starts the count over: the
records point here again, or they point somewhere else. A lookup that got
no answer at all neither counts nor starts it over - it is not a verdict.

An unanswered lookup is tried again two minutes later, and four times later
each time it is unanswered again, up to the regular interval: a zone that
stays silent costs no more than a healthy domain. After a slice in which
most lookups went unanswered the checker pauses: the resolver itself is in
trouble. The regular interval is spread by a tenth up and down, so the
domains of one import do not all come due again in the same second. When a
round outlasts the interval a warning says so: with a pool this large the
interval is too short for the checks to keep up.

Every API worker starts this thread, but only the leader does the work. The
others block on flock and take over by themselves when the leader exits, so
a restarted worker never leaves the module without its checker.
"""

import logging
import os
import random
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta

from sqlalchemy import func, or_, text

from app import stats
from app.database import SessionLocal
from app.models import ShortAddress, ShortAttachment, ShortDomain, ShortEmail
from app.short import categories, domains, mxcheck, queue
from app.short.common import max_storage_mb, mx_check_minutes, mx_gone_disable_after

logger = logging.getLogger(__name__)

# The worker looks for due domains this often, so a fresh import is checked
# about a second after it lands instead of at a slow tick. With nothing due
# that is two indexed queries per second.
POLL_INTERVAL_SECONDS = 1
# How long the loop waits after a round that raised.
FAILED_INTERVAL_SECONDS = 60
# The DNS lookups run this many at a time. A lookup waits on the network for
# most of its time, so a backlog is checked about as many times faster as
# there are lookups in flight; small slices use fewer threads than this.
CHECK_CONCURRENCY = 100
# A pass takes the due domains this many at a time: what it holds in memory
# and writes in one transaction is bounded, however large the backlog. One
# import (at most 5,000 names, the most a request adds) is one slice.
SLICE_ROWS = 5000
# The lookups of a slice are started in chunks, and the verdicts of the slice
# are written when they are all in - or, should they take longer than this
# (a zone that times out), as far as they got, so that nothing waits for the
# slowest name of a large slice.
LOOKUP_CHUNK = 500
COMMIT_AFTER_SECONDS = 30.0
# A lookup that got no answer at all is tried again this soon, then four
# times later each time it is unanswered again (2, 8, 32 ... minutes), never
# later than its regular round.
ERROR_RETRY = timedelta(minutes=2)
ERROR_BACKOFF = 4
# A domain a check has just found wrong is looked at again this soon; one
# that is still wrong then goes back to its regular interval.
RECHECK_AFTER = timedelta(minutes=3)
# The regular interval is spread by this share up and down.
SPREAD = 0.10
# After a slice in which at least this share of the lookups went unanswered
# (and at least a handful of them were made), the checker waits this long
# before asking on.
UNANSWERED_SHARE = 0.5
UNANSWERED_PAUSE_SECONDS = 30
# A round this long is reported every this many domains while it runs.
PROGRESS_ROWS = 50000
# The leader files the pool under the category list again this often. Every
# process does so when it sees a new list; this also catches rows that were
# stored by a process whose copy of the list was a few seconds old.
REFILE_SECONDS = 10 * 60
# On PostgreSQL the verdicts are written this many rows per statement, all
# the statements of a slice in the same transaction.
_STATEMENT_ROWS = 1000

# How many times in a row the lookup of a domain went unanswered. Kept by the
# leader that makes the lookups; it starts over when the leader changes.
_unanswered = {}
# The count of a domain that keeps being gone is kept in its row (it must
# survive a restart of the worker and a change of leader); this is its ceiling.
GONE_STREAK_MAX = 32767


def _pause(seconds: float) -> None:
    time.sleep(seconds)


# One statement updates many domains at once: the pool changes for the whole
# slice in a single step and the row locks are held for milliseconds. A
# domain the operator switched off while the lookups ran is left alone.
#
# The rows go in as arrays, one parameter per column: PostgreSQL parses and
# plans that in a fraction of the time of a VALUES list of eight literals per
# row (measured on a slice of 5,000: 109 ms against 278 ms). A space before
# each cast: SQLAlchemy does not recognise a bind parameter that is
# immediately followed by "::".
_BULK_UPDATE = text("""
    UPDATE short_domains AS d
       SET mx_ok = v.mx_ok,
           mx_records = v.mx_records,
           check_error = v.check_error,
           checked_at = v.checked_at,
           next_check_at = v.next_check_at,
           enabled = v.enabled,
           auto_disabled = v.auto_disabled,
           gone_streak = v.gone_streak,
           retired_at = v.retired_at
      FROM unnest(:ids ::int[],
                  :mx_ok ::boolean[], :mx_records ::text[], :check_error ::text[],
                  :checked_at ::timestamp[], :next_check_at ::timestamp[],
                  :enabled ::boolean[], :auto_disabled ::boolean[],
                  :gone_streak ::smallint[], :retired_at ::timestamp[])
            AS v(id, mx_ok, mx_records, check_error, checked_at, next_check_at,
                 enabled, auto_disabled, gone_streak, retired_at)
     WHERE d.id = v.id AND (d.enabled OR d.auto_disabled)
""")

_DUE_COLUMNS = (
    ShortDomain.id, ShortDomain.domain, ShortDomain.mx_ok, ShortDomain.mx_records,
    ShortDomain.checked_at, ShortDomain.enabled, ShortDomain.auto_disabled, ShortDomain.gone_streak,
)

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

    last_cleanup = last_storage = last_filed = 0.0
    reported = _ReportOnce()
    _file_pool()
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
        if now - last_filed >= REFILE_SECONDS:
            last_filed = now
            _file_pool()
        if failed:
            # Typically the module's migration is not applied yet: do not
            # retry every second.
            time.sleep(FAILED_INTERVAL_SECONDS)
        else:
            reported.recovered()
            time.sleep(POLL_INTERVAL_SECONDS)


def _file_pool() -> None:
    """File the pool under the category list in effect, from this process."""
    db = SessionLocal()
    try:
        categories.file(db)
    except Exception as exc:
        _filing_reported.error('Filing the pool under the category list failed', exc)
    else:
        _filing_reported.recovered()
    finally:
        db.close()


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


# Filing failures are reported apart from the failures of the round, so that
# one does not make the other look recovered.
_filing_reported = _ReportOnce()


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
                   current_enabled: bool = True, current_auto_disabled: bool = False,
                   errors: int = 0, current_streak: int = 0) -> dict:
    """The columns one check result sets.

    A definitive answer works the switch: a wrong MX switches the domain off
    and marks it as switched off by the check, a correct one switches it back
    on. An unanswered lookup keeps everything as it was except the error text
    and the retry time, so a resolver hiccup can neither switch a working
    domain off nor leave a broken one on. ``errors`` is how many times in a
    row the lookup went unanswered before: each one makes the next try later.

    The first wrong verdict about a domain, found by a check, is looked at
    again three minutes later; if it has not cleared by then, the domain is
    looked at again only at its regular interval, like every other.

    ``current_streak`` is how many checks in a row found the domain gone (no
    MX record, or no such domain) before this one. Such a verdict counts;
    any other answer starts the count over. Once the count reaches
    shortmail.mx_gone_disable_after the domain is switched off for good: from
    then on it is like a domain the operator switched off (not marked, so
    never looked at again), with the time set.
    """
    regular = timedelta(minutes=mx_check_minutes())
    if verdict.kind == mxcheck.ERROR:
        return {
            'mx_ok': bool(current_ok),
            'enabled': bool(current_enabled),
            'auto_disabled': bool(current_auto_disabled),
            'mx_records': current_records,
            'checked_at': current_checked_at,
            'check_error': verdict.message[:255],
            'next_check_at': now + min(ERROR_RETRY * ERROR_BACKOFF ** min(errors, 8), regular),
            # No verdict: the count of a domain that keeps being gone stands.
            'gone_streak': current_streak,
            'retired_at': None,
        }
    ok = verdict.kind == mxcheck.OK
    gone = verdict.gone()
    streak = min(current_streak + 1, GONE_STREAK_MAX) if gone else 0
    fields = {
        'mx_ok': ok,
        'mx_records': ', '.join(verdict.records)[:2000],
        'checked_at': now,
        'check_error': '' if ok else verdict.message[:255],
        'gone_streak': streak,
        'retired_at': None,
    }
    limit = mx_gone_disable_after()
    if gone and 0 < limit <= streak:
        # Off for good. The mark of the check goes with it: that is what takes
        # the domain out of the check's rounds, as with a domain the operator
        # switched off.
        fields.update(enabled=False, auto_disabled=False, retired_at=now, next_check_at=now + regular)
        return fields
    # Not checked before, or fine at its last check: this verdict is what
    # finds the domain wrong.
    first_wrong = bool(current_ok) or current_checked_at is None
    fields.update(
        # Every due domain is the check's to switch (one the operator
        # switched off is never due): on while its MX points here, otherwise
        # off and marked as switched off by the check.
        enabled=ok,
        auto_disabled=not ok,
        # The regular interval, spread by up to a tenth up and down: the
        # domains checked in one pass do not all come due again together.
        next_check_at=now + (
            regular * (1 + random.uniform(-SPREAD, SPREAD)) if ok or not first_wrong else RECHECK_AFTER
        ),
    )
    return fields


def check_due_domains(db=None) -> int:
    """Check the due domains, a slice at a time, and write every slice.

    Due are the switched-on domains and those the check switched off itself,
    whose next check is due. A pass goes on until nothing is due; an import is
    usable as a whole once its slice is written. Returns how many domains
    were checked.
    """
    owns_session = db is None
    db = db or SessionLocal()
    totals = {'checked': 0, 'wrong': 0, 'off': 0, 'unanswered': 0, 'newly_ready': 0, 'on': 0, 'slice_unanswered': 0, 'retired': 0}
    try:
        started = time.monotonic()
        reported, outlasted = 0, False
        with ThreadPoolExecutor(
            max_workers=CHECK_CONCURRENCY, thread_name_prefix='short-mx'
        ) as pool:
            while True:
                due = _next_slice(db, datetime.utcnow())
                if not due:
                    break
                # The lookups of a slice take seconds. End the read
                # transaction here: a session that sits in a transaction
                # doing nothing is ended by PostgreSQL after
                # idle_in_transaction_session_timeout (60 s in this project's
                # compose file), and the results could not be written.
                db.commit()

                totals['slice_unanswered'] = 0
                _check_slice(db, pool, due, totals)

                if totals['checked'] // PROGRESS_ROWS > reported:
                    reported = totals['checked'] // PROGRESS_ROWS
                    logger.info('Short-domain MX check: %d checked so far, in %.0f s',
                                totals['checked'], time.monotonic() - started)
                if len(due) < SLICE_ROWS:
                    break
                if (
                    totals['slice_unanswered'] >= UNANSWERED_SHARE * len(due)
                    and totals['slice_unanswered'] >= 10
                ):
                    _pause(UNANSWERED_PAUSE_SECONDS)
                if not outlasted and time.monotonic() - started > 60 * mx_check_minutes():
                    outlasted = True
                    logger.warning(
                        'Short-domain MX check: this round has already taken longer than mx_check_minutes '
                        '(%d minutes) with domains still waiting (%d checked so far): with a pool this '
                        'large raise the interval, or name faster resolvers in shortmail.mx_nameservers',
                        mx_check_minutes(), totals['checked'],
                    )
        if totals['checked']:
            logger.info(
                'Short-domain MX check: %d checked, %d not pointing here, %d switched off, %d unanswered, '
                '%d newly usable, %d switched back on, %d disabled for good, in %.1f s',
                totals['checked'], totals['wrong'], totals['off'], totals['unanswered'],
                totals['newly_ready'], totals['on'], totals['retired'], time.monotonic() - started,
            )
        if totals['retired']:
            # A round that disabled domains for good is worth a line of its own:
            # it is the one change of the pool the operator may not expect.
            logger.info(
                'Short-domain MX check: %d domain(s) had no MX record (or no longer exist) for %d checks '
                'in a row and are disabled now; the panel lists them as disabled', totals['retired'], mx_gone_disable_after(),
            )
        return totals['checked']
    except Exception:
        db.rollback()
        raise
    finally:
        if owns_session:
            db.close()


def _next_slice(db, now: datetime) -> list:
    """The next slice of due domains: those never checked before first, then
    the longest overdue."""
    due = (
        or_(ShortDomain.enabled.is_(True), ShortDomain.auto_disabled.is_(True)),
        ShortDomain.next_check_at <= now,
    )
    order = (ShortDomain.next_check_at, ShortDomain.id)
    fresh = (
        db.query(*_DUE_COLUMNS).filter(ShortDomain.checked_at.is_(None), *due)
        .order_by(*order).limit(SLICE_ROWS).all()
    )
    rest = []
    if len(fresh) < SLICE_ROWS:
        rest = (
            db.query(*_DUE_COLUMNS).filter(ShortDomain.checked_at.isnot(None), *due)
            .order_by(*order).limit(SLICE_ROWS - len(fresh)).all()
        )
    return list(fresh) + list(rest)


def _check_slice(db, pool: ThreadPoolExecutor, due: list, totals: dict) -> None:
    """Look one slice up and write its verdicts: in one transaction when the
    lookups are quick, in several when they are slow."""
    slice_started = time.monotonic()
    done = []
    for start in range(0, len(due), LOOKUP_CHUNK):
        chunk = due[start:start + LOOKUP_CHUNK]
        # Only the lookups run in threads; the database is touched here.
        verdicts = list(pool.map(_safe_lookup, [row.domain for row in chunk]))
        done.extend(zip(chunk, verdicts))
        if time.monotonic() - slice_started >= COMMIT_AFTER_SECONDS and start + LOOKUP_CHUNK < len(due):
            _write(db, done, totals)
            done = []
    _write(db, done, totals)


def _write(db, pairs: list, totals: dict) -> None:
    """Store the verdicts looked up so far, in one transaction."""
    if not pairs:
        return
    finished = datetime.utcnow()
    rows, newly_ready = [], 0
    for row, verdict in pairs:
        # errors counts the unanswered looks before this one, which is what
        # sets how long this one waits.
        errors = _unanswered.get(row.id, 0)
        if verdict.kind == mxcheck.ERROR:
            _unanswered[row.id] = errors + 1
        else:
            _unanswered.pop(row.id, None)
            errors = 0
        fields = verdict_fields(
            verdict, finished, row.mx_ok, row.mx_records, row.checked_at,
            row.enabled, row.auto_disabled, errors=errors, current_streak=row.gone_streak or 0,
        )
        totals['wrong'] += verdict.kind == mxcheck.WRONG
        totals['unanswered'] += verdict.kind == mxcheck.ERROR
        totals['slice_unanswered'] += verdict.kind == mxcheck.ERROR
        totals['retired'] += fields['retired_at'] is not None
        newly_ready += bool(fields['mx_ok']) and not row.mx_ok
        totals['off'] += not fields['enabled'] and bool(row.enabled)
        totals['on'] += bool(fields['enabled']) and not row.enabled
        rows.append({'id': row.id, **fields})

    _apply_verdicts(db, rows)
    db.commit()
    totals['checked'] += len(pairs)
    totals['newly_ready'] += newly_ready
    if newly_ready:
        # Domains just became usable: drop this worker's memory of an
        # empty pool so the queue can hand them out right away.
        queue.forget_refusal()


_COLUMNS = ('id', 'mx_ok', 'mx_records', 'check_error', 'checked_at', 'next_check_at', 'enabled', 'auto_disabled',
            'gone_streak', 'retired_at')


def _bulk_statement(chunk):
    """The set-based UPDATE for one slice of the verdicts, and its parameters:
    each column as one array."""
    return _BULK_UPDATE, {
        'ids' if column == 'id' else column: [row[column] for row in chunk] for column in _COLUMNS
    }


def _apply_verdicts(db, rows) -> None:
    """Write the verdicts of a slice inside the open transaction."""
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
