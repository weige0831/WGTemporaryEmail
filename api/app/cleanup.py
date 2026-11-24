"""Background cleanup job for expired addresses and storage cap enforcement"""

import os
import time
import logging
from datetime import datetime, timedelta
from sqlalchemy import text

from app import stats
from app.database import SessionLocal
from app.config import settings

logger = logging.getLogger(__name__)


def _cleanup_batch_size() -> int:
    try:
        return max(1, int(os.getenv('CLEANUP_BATCH_SIZE', '5000')))
    except ValueError:
        return 5000


def cleanup_expired_addresses():
    """
    Delete expired addresses and their associated emails in small batches.

    A single DELETE of everything that expired during the day can hold locks
    and create a large WAL/bloat spike; deleting a bounded batch per commit
    keeps latency smooth. Returns the number of deleted addresses.
    """
    db = None
    total = 0
    batch = _cleanup_batch_size()
    try:
        db = SessionLocal()
        while True:
            result = db.execute(text("""
                DELETE FROM addresses
                WHERE id IN (
                    SELECT id FROM addresses
                    WHERE expires_at < NOW()
                      AND (address_type IS NULL OR address_type <> 'permanent')
                    LIMIT :batch
                )
            """), {"batch": batch})
            deleted = result.rowcount or 0
            db.commit()
            total += deleted
            if deleted < batch:
                break
            # Give readers/autovacuum a moment between batches.
            time.sleep(0.05)

        if total > 0:
            logger.info("Cleanup: Deleted %d expired addresses", total)
            # The rows are gone now: only the daily counter keeps this visible.
            stats.bump(addresses_deleted=total)
        else:
            logger.debug("Cleanup: No expired addresses to delete")
        return total

    except Exception as e:
        logger.error(f"Cleanup error: {e}")
        if db:
            db.rollback()
        return total

    finally:
        if db:
            db.close()


def get_storage_usage_bytes(db) -> int:
    """Return actual stored email+attachment bytes.

    emails.size_bytes is the wire message (which already contains the MIME
    attachment bytes); attachments.data stores decoded attachment payloads in
    a second table. Counting both reflects the real disk usage instead of
    undercounting every attachment.
    """
    result = db.execute(text("""
        SELECT COALESCE((SELECT SUM(size_bytes) FROM emails), 0)
             + COALESCE((SELECT SUM(size_bytes) FROM attachments), 0)
    """))
    return int(result.scalar() or 0)


def enforce_storage_limit():
    """
    Enforce the global storage cap (tempmail.max_storage_mb).

    Deletes the oldest emails across all addresses until total email size
    falls below the cap. Returns the number of deleted emails. A value of 0
    for max_storage_mb disables the cap.
    """
    if settings.MAX_STORAGE_MB <= 0:
        return 0

    limit_bytes = settings.MAX_STORAGE_MB * 1024 * 1024
    db = None
    try:
        db = SessionLocal()

        usage = get_storage_usage_bytes(db)
        if usage <= limit_bytes:
            return 0

        # Keep the newest emails whose cumulative size fits within the cap;
        # delete everything older. Cumulative sum runs from newest to oldest,
        # so emails with cum > limit are the oldest tail to remove.
        result = db.execute(text("""
            WITH sizes AS (
                SELECT e.id,
                       e.size_bytes + COALESCE(SUM(a.size_bytes), 0) AS total
                FROM emails e
                LEFT JOIN attachments a ON a.email_id = e.id
                GROUP BY e.id
            ),
            ranked AS (
                SELECT sizes.id,
                       SUM(total) OVER (
                           ORDER BY emails.received_at DESC, sizes.id DESC
                       ) AS cum
                FROM sizes
                JOIN emails ON emails.id = sizes.id
            )
            DELETE FROM emails
            WHERE id IN (SELECT id FROM ranked WHERE cum > :limit_bytes)
        """), {"limit_bytes": limit_bytes})

        deleted = result.rowcount or 0
        db.commit()

        if deleted > 0:
            stats.bump(emails_purged=deleted)
            logger.info(
                f"Storage cleanup: deleted {deleted} oldest emails "
                f"(was {usage / 1024 / 1024:.1f} MB, cap {settings.MAX_STORAGE_MB} MB)"
            )

        return deleted

    except Exception as e:
        logger.error(f"Storage cleanup error: {e}")
        if db:
            db.rollback()
        return 0

    finally:
        if db:
            db.close()


def cleanup_permanent_email_retention():
    """
    Delete emails of permanent mailboxes that are older than the configured
    retention period (tempmail.permanent_email_retention_days, default 30).

    The mailbox addresses themselves are never deleted by cleanup.
    Returns the number of deleted emails.
    """
    retention_days = settings.PERMANENT_EMAIL_RETENTION_DAYS
    if retention_days <= 0:
        return 0

    db = None
    try:
        db = SessionLocal()
        cutoff = datetime.utcnow() - timedelta(days=retention_days)
        # Only the permanent mailbox's own link is removed: the same message
        # may also sit in a temporary mailbox. Messages left with no recipient
        # are removed right after, so both database backends behave the same
        # (PostgreSQL additionally has a trigger doing this).
        result = db.execute(text("""
            DELETE FROM email_recipients
            WHERE email_id IN (SELECT id FROM emails WHERE received_at < :cutoff)
              AND address_id IN (SELECT id FROM addresses WHERE address_type = 'permanent')
        """), {"cutoff": cutoff})
        db.execute(text("""
            DELETE FROM emails
            WHERE received_at < :cutoff
              AND NOT EXISTS (
                SELECT 1 FROM email_recipients er WHERE er.email_id = emails.id
              )
        """), {"cutoff": cutoff})

        deleted = result.rowcount or 0
        db.commit()

        if deleted > 0:
            stats.bump(emails_purged=deleted)
            logger.info(f"Retention cleanup: removed {deleted} message(s) from permanent mailboxes older than {retention_days} days")
        return deleted

    except Exception as e:
        logger.error(f"Retention cleanup error: {e}")
        if db:
            db.rollback()
        return 0

    finally:
        if db:
            db.close()


def _acquire_cleanup_leader():
    """Return a held lock handle, or None when another worker owns cleanup.

    Multiple uvicorn workers each start this thread. Without a cross-process
    lock every worker would run the same large DELETE/retention jobs.
    """
    try:
        import fcntl
    except ImportError:
        # Windows development: one process, no cross-process lock needed.
        return True
    path = os.getenv('CLEANUP_LOCK_PATH', '/tmp/tempmail-cleanup.lock')
    try:
        handle = open(path, 'w')
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return handle
    except OSError:
        return None


def run_cleanup_loop():
    """
    Run cleanup in an infinite loop.

    This is meant to be run in a separate thread or process. Only one API
    worker acquires the cross-process cleanup lock.
    """
    leader = _acquire_cleanup_leader()
    if leader is None:
        logger.info("Cleanup loop already owned by another API worker; skipping")
        return
    logger.info(f"Starting cleanup loop (interval: {settings.CLEANUP_INTERVAL_HOURS}h)")

    while True:
        try:
            cleanup_expired_addresses()
            enforce_storage_limit()
            cleanup_permanent_email_retention()
        except Exception as e:
            logger.error(f"Cleanup loop error: {e}")

        # Pool visibility: "checked out" creeping up towards pool_size+overflow
        # is the early warning sign of a leak / hung request.
        try:
            from app.database import engine as _engine

            if hasattr(_engine, 'pool') and hasattr(_engine.pool, 'status'):
                logger.info("DB pool: %s", _engine.pool.status())
        except Exception:
            pass

        # Re-read the interval every round so a change made in the admin panel
        # takes effect without restarting the API.
        try:
            interval_seconds = max(1, int(settings.CLEANUP_INTERVAL_HOURS)) * 3600
        except Exception:
            interval_seconds = 3600
        time.sleep(interval_seconds)


if __name__ == "__main__":
    # Configure logging
    logging.basicConfig(
        level=logging.INFO,
        format='%(asctime)s - %(name)s - %(levelname)s - %(message)s'
    )

    # Run cleanup loop
    run_cleanup_loop()
