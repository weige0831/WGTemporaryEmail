"""Mailboxes of the short-domain module: creation through the queue, mail access.

Separate from app.routers.emails on purpose: a short-domain token opens only
short-domain mail, and a regular mailbox token opens nothing here.
"""

import logging
from datetime import datetime, timedelta, timezone
from typing import Optional
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import load_only

from app import stats
from app.models import ShortAddress, ShortAttachment, ShortEmail
from app.schemas import AttachmentInfo, EmailDetail, EmailListResponse, EmailSummary
from app.short import domains, queue
from app.short.common import lifetime_hours
from app.utils import escape_like, generate_random_email, generate_token

logger = logging.getLogger(__name__)

# A random local part or token colliding with an existing row is practically
# impossible; this only bounds the retry loop.
MAX_UNIQ_ATTEMPTS = 5


def create_mailbox(db, pick: Optional[tuple] = None) -> ShortAddress:
    """Take a domain from the queue and create a random mailbox on it.

    ``pick`` narrows the queue to the domains a request asks for, as
    categories.creation_filter() describes it: (conditions, key, what).

    The take and the insert are one transaction: if the insert fails, the
    quota is not charged.
    """
    now = datetime.utcnow()
    expires_at = now + timedelta(hours=lifetime_hours())
    for _ in range(MAX_UNIQ_ATTEMPTS):
        try:
            condition, key, what = pick or (None, '', '')
            domain = queue.take_domain(db, condition, key, what)
            address = ShortAddress(
                email=generate_random_email(domain.domain),
                domain=domain.domain,
                domain_id=domain.id,
                token=generate_token(),
                created_at=now,
                expires_at=expires_at,
            )
            db.add(address)
            db.commit()
            # The dashboard counts a short-domain mailbox like any other.
            stats.bump(addresses_created=1)
            return address
        except IntegrityError:
            db.rollback()
    raise HTTPException(status_code=500, detail='Could not create a unique mailbox')


def get_short_address(token: str, db) -> ShortAddress:
    """The mailbox behind a token; 404 when unknown or expired."""
    address = db.query(ShortAddress).filter(ShortAddress.token == token).first()
    if not address:
        raise HTTPException(status_code=404, detail='Address not found')
    if address.is_expired():
        raise HTTPException(status_code=404, detail='Address has expired')
    return address


def _summary(email: ShortEmail) -> EmailSummary:
    return EmailSummary(
        id=email.id,
        subject=email.subject,
        from_address=email.from_address,
        to_address=email.to_address,
        received_at=email.received_at,
        is_read=bool(email.is_read),
        has_attachments=bool(email.has_attachments),
        size_bytes=email.size_bytes,
    )


def list_emails(
    db,
    address: ShortAddress,
    page: int = 1,
    per_page: int = 50,
    unread_only: bool = False,
    search: Optional[str] = None,
    since: Optional[datetime] = None,
) -> EmailListResponse:
    # The summary never uses the body or the raw message; leaving them out
    # avoids transferring tens of KB per message on every mailbox poll.
    query = db.query(ShortEmail).options(
        load_only(
            ShortEmail.id, ShortEmail.subject, ShortEmail.from_address, ShortEmail.to_address,
            ShortEmail.received_at, ShortEmail.has_attachments, ShortEmail.size_bytes, ShortEmail.is_read,
        )
    ).filter(ShortEmail.address_id == address.id)

    if unread_only:
        query = query.filter(ShortEmail.is_read.is_(False))
    if search:
        term = f'%{escape_like(search)}%'
        query = query.filter(
            or_(
                ShortEmail.subject.ilike(term, escape='\\'),
                ShortEmail.from_address.ilike(term, escape='\\'),
                ShortEmail.body_plain.ilike(term, escape='\\'),
            )
        )
    if since is not None:
        # The column is naive UTC; normalise an aware client timestamp so the
        # comparison does not depend on the server/session timezone.
        if since.tzinfo is not None:
            since = since.astimezone(timezone.utc).replace(tzinfo=None)
        query = query.filter(ShortEmail.received_at >= since)

    total = query.count()
    results = (
        query.order_by(ShortEmail.received_at.desc())
        .offset((page - 1) * per_page)
        .limit(per_page)
        .all()
    )
    total_pages = (total + per_page - 1) // per_page
    return EmailListResponse(
        emails=[_summary(email) for email in results],
        total=total,
        page=page,
        per_page=per_page,
        has_next=page < total_pages,
        has_prev=page > 1,
    )


def get_email(db, address: ShortAddress, email_id: UUID, mark_read: bool = True) -> EmailDetail:
    email = (
        db.query(ShortEmail)
        .options(load_only(
            ShortEmail.id, ShortEmail.message_id, ShortEmail.subject, ShortEmail.from_address,
            ShortEmail.to_address, ShortEmail.raw_headers, ShortEmail.body_plain,
            ShortEmail.body_html, ShortEmail.size_bytes, ShortEmail.dkim_valid,
            ShortEmail.spf_result, ShortEmail.dmarc_result, ShortEmail.has_attachments,
            ShortEmail.received_at, ShortEmail.is_read,
        ))
        .filter(ShortEmail.id == email_id, ShortEmail.address_id == address.id)
        .first()
    )
    if not email:
        raise HTTPException(status_code=404, detail='Email not found')

    # Built before the commit: committing expires the row, and reloading it
    # would fetch the raw message just to throw it away again.
    if mark_read and not email.is_read:
        email.is_read = True
        email.read_at = datetime.utcnow()

    attachments = db.query(
        ShortAttachment.id, ShortAttachment.filename, ShortAttachment.content_type, ShortAttachment.size_bytes
    ).filter(ShortAttachment.email_id == email.id).all()
    detail = EmailDetail(
        id=email.id,
        message_id=email.message_id,
        subject=email.subject,
        from_address=email.from_address,
        to_address=email.to_address,
        raw_headers=email.raw_headers,
        body_plain=email.body_plain,
        body_html=email.body_html,
        size_bytes=email.size_bytes,
        dkim_valid=email.dkim_valid,
        spf_result=email.spf_result,
        dmarc_result=email.dmarc_result,
        has_attachments=email.has_attachments,
        received_at=email.received_at,
        is_read=bool(email.is_read),
        attachments=[
            AttachmentInfo(
                id=att.id, filename=att.filename, content_type=att.content_type, size_bytes=att.size_bytes,
            )
            for att in attachments
        ],
    )
    if mark_read:
        db.commit()
    return detail


def get_email_with_raw(db, address: ShortAddress, email_id: UUID) -> ShortEmail:
    """The stored message, for the raw download."""
    email = (
        db.query(ShortEmail)
        .filter(ShortEmail.id == email_id, ShortEmail.address_id == address.id)
        .first()
    )
    if not email:
        raise HTTPException(status_code=404, detail='Email not found')
    return email


def get_attachment(db, address: ShortAddress, email_id: UUID, attachment_id: UUID) -> ShortAttachment:
    """An attachment of a mail of this mailbox; the mail is never loaded."""
    owns = db.query(ShortEmail.id).filter(
        ShortEmail.id == email_id, ShortEmail.address_id == address.id
    ).first()
    if not owns:
        raise HTTPException(status_code=404, detail='Email not found')
    attachment = db.query(ShortAttachment).filter(
        ShortAttachment.id == attachment_id, ShortAttachment.email_id == email_id
    ).first()
    if not attachment:
        raise HTTPException(status_code=404, detail='Attachment not found')
    return attachment


def delete_email(db, address: ShortAddress, email_id: UUID) -> None:
    deleted = (
        db.query(ShortEmail)
        .filter(ShortEmail.id == email_id, ShortEmail.address_id == address.id)
        .delete(synchronize_session=False)
    )
    if not deleted:
        db.rollback()
        raise HTTPException(status_code=404, detail='Email not found')
    db.query(ShortAttachment).filter(ShortAttachment.email_id == email_id).delete(synchronize_session=False)
    db.commit()


def delete_mailbox(db, address: ShortAddress) -> None:
    domains.delete_mailboxes(db, [address.id])
    db.commit()


# --- Admin lookups -------------------------------------------------------

def _email_count_subquery():
    return (
        select(func.count(ShortEmail.id))
        .where(ShortEmail.address_id == ShortAddress.id)
        .correlate(ShortAddress)
        .scalar_subquery()
    )


def _mailbox_item(address: ShortAddress, email_count: int) -> dict:
    return {
        'id': address.id,
        'email': address.email,
        'domain': address.domain,
        'created_at': address.created_at,
        'expires_at': address.expires_at,
        'email_count': email_count or 0,
    }


def admin_list_mailboxes(db, page: int = 1, per_page: int = 20, search: Optional[str] = None) -> dict:
    """Mailboxes by address or domain, newest first."""
    filters = []
    if search:
        term = f'%{escape_like(search.strip())}%'
        filters.append(
            or_(ShortAddress.email.ilike(term, escape='\\'), ShortAddress.domain.ilike(term, escape='\\'))
        )
    total = db.query(func.count(ShortAddress.id)).select_from(ShortAddress).filter(*filters).scalar() or 0
    rows = (
        db.query(ShortAddress, _email_count_subquery().label('email_count'))
        .filter(*filters)
        .order_by(ShortAddress.created_at.desc())
        .offset((page - 1) * per_page)
        .limit(per_page)
        .all()
    )
    return {
        'items': [_mailbox_item(address, count) for address, count in rows],
        'total': total,
        'page': page,
        'per_page': per_page,
        'has_next': page * per_page < total,
    }


def admin_mailbox_detail(db, mailbox_id: UUID) -> dict:
    row = (
        db.query(ShortAddress, _email_count_subquery().label('email_count'))
        .filter(ShortAddress.id == mailbox_id)
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail='Mailbox not found')
    address, count = row
    emails = (
        db.query(ShortEmail)
        .options(load_only(
            ShortEmail.id, ShortEmail.subject, ShortEmail.from_address, ShortEmail.to_address,
            ShortEmail.received_at, ShortEmail.has_attachments, ShortEmail.size_bytes, ShortEmail.is_read,
        ))
        .filter(ShortEmail.address_id == address.id)
        .order_by(ShortEmail.received_at.desc())
        .limit(50)
        .all()
    )
    detail = _mailbox_item(address, count)
    detail['emails'] = [_summary(email) for email in emails]
    return detail


def admin_delete_mailbox(db, mailbox_id: UUID) -> None:
    address = db.query(ShortAddress).filter(ShortAddress.id == mailbox_id).first()
    if not address:
        raise HTTPException(status_code=404, detail='Mailbox not found')
    delete_mailbox(db, address)
