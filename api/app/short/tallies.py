"""The module's mail in the terms the dashboard counts it.

The dashboard adds these to its own numbers: from the user's point of view a
short-domain mailbox is a mailbox. Nothing else is shared - the module keeps
its own pages, settings and limits.
"""

from datetime import datetime, timedelta

from sqlalchemy import func
from sqlalchemy.exc import SQLAlchemyError

from app.models import ShortAddress, ShortAttachment, ShortEmail

FIELDS = ('addresses_total', 'addresses_active', 'emails_stored', 'unread_emails', 'attachments',
          'emails_24h')


def _count(db) -> dict:
    now = datetime.utcnow()
    return {
        'addresses_total': db.query(func.count(ShortAddress.id)).scalar() or 0,
        'addresses_active': db.query(func.count(ShortAddress.id)).filter(
            ShortAddress.expires_at > now
        ).scalar() or 0,
        'emails_stored': db.query(func.count(ShortEmail.id)).scalar() or 0,
        'unread_emails': db.query(func.count(ShortEmail.id)).filter(
            ShortEmail.is_read.is_(False)
        ).scalar() or 0,
        'attachments': db.query(func.count(ShortAttachment.id)).scalar() or 0,
        'emails_24h': db.query(func.count(ShortEmail.id)).filter(
            ShortEmail.received_at >= now - timedelta(hours=24)
        ).scalar() or 0,
        # Kept apart from the dashboard's own: the module has its own cap.
        'storage_bytes': db.query(func.coalesce(func.sum(ShortEmail.size_bytes), 0)).scalar() or 0,
        'attachment_bytes': db.query(
            func.coalesce(func.sum(ShortAttachment.size_bytes), 0)
        ).scalar() or 0,
    }


def _missing_table(exc: Exception) -> bool:
    code = getattr(getattr(exc, 'orig', None), 'pgcode', None)
    return code in ('42P01', '42703') or 'no such table' in str(exc)


def live(db) -> dict:
    """Live counts of the module's mail; all zero until its migration (009) is applied."""
    try:
        return _count(db)
    except SQLAlchemyError as exc:
        if not _missing_table(exc):
            raise
        db.rollback()
        return dict.fromkeys(FIELDS + ('storage_bytes', 'attachment_bytes'), 0)
