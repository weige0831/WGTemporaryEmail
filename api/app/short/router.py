"""Public API of the short-domain module.

- queue creation and mail access under /api/v1/short
- domain management under /api/v1/short/domains for tokens that carry the
  ``short.domains.manage`` scope

Both routers are registered before the /api/v1/{token} router in main.py,
which would otherwise read /api/v1/short/<anything> as a mailbox token.
"""

import logging
from datetime import datetime
from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.api_tokens import (
    SCOPE_SHORT_DOMAINS,
    SCOPE_TEMP_CREATE,
    TokenIdentity,
    require_scope,
    resolve_token,
)
from app.database import get_db
from app.rate_limit import ip_rate_limit
from app.routers.emails import content_disposition
from app.schemas import (
    EmailDetail,
    EmailListResponse,
    ShortAddressCreate,
    ShortAddressResponse,
    ShortDomainAddRequest,
    ShortDomainAddResult,
    ShortDomainCheckRequest,
    ShortDomainListResponse,
    ShortDomainResult,
    ShortDomainToggleRequest,
    ShortStatusResponse,
)
from app.short import categories, domains, mailboxes, tallies
from app.short.common import STATUSES, allow_api_creation, ensure_ready, lifetime_hours

logger = logging.getLogger(__name__)

# The module's own per-IP limits (shortmail.create_per_minute / read_per_minute).
create_rate_limit = ip_rate_limit(20, 60, scope='short_create', setting_name='SHORT_CREATE_PER_MINUTE')
read_rate_limit = ip_rate_limit(300, 60, scope='short_read', setting_name='SHORT_READ_PER_MINUTE')

router = APIRouter(prefix='/api/v1/short', tags=['short'])


def _is_web_client(value: Optional[str]) -> bool:
    """The bundled panel's marker, the same one the regular creation routes
    accept (routers/addresses.py). Not a security boundary: it only lets the
    operator keep the web page working while refusing direct API creation."""
    return (value or '').strip().lower() in ('1', 'web', 'true')


@router.get('/status', response_model=ShortStatusResponse)
def short_status(db: Session = Depends(get_db)):
    """What the page needs to show before a mailbox exists: the lifetime, the
    categories and suffixes that have a ready domain to create on, and whether
    the domains in no category have one."""
    try:
        offered = categories.offered(db)
    except SQLAlchemyError as exc:
        # The page must still open before the module's migration (009) is
        # applied; creation then says what is missing.
        if not tallies.missing_table(exc):
            raise
        db.rollback()
        offered = {'categories': [], 'uncategorized': False}
    return ShortStatusResponse(
        address_lifetime_hours=lifetime_hours(),
        categories=offered['categories'],
        uncategorized=offered['uncategorized'],
    )


@router.post('/addresses', response_model=ShortAddressResponse, dependencies=[Depends(create_rate_limit)])
def create_short_address(
    request: ShortAddressCreate = ShortAddressCreate(),
    x_api_key: Optional[str] = Header(None),
    x_web_client: Optional[str] = Header(None),
    db: Session = Depends(get_db),
):
    """Create a mailbox on a short domain. The queue picks the domain.

    The request body carries nothing, or one of three ways to narrow the pick:
    `category` chooses among the ready domains of that category of
    `shortmail.categories`, `suffix` among the ready domains filed under that
    suffix of the list (the status lists the ones that have a ready domain),
    and `uncategorized` (true) among the ready domains that belong to no
    category. A `suffix` that is not one of the list is taken for a whole
    domain name. Giving more than one of them, an unknown category, or
    `domain` or `username`, is a 422. Each domain is handed out at most
    ``shortmail.takes_per_domain_per_minute`` times per natural minute.

    **Responses:**
    - `429` with `Retry-After`: every ready domain in question has used its
      quota for this minute; retry at the next minute. Body
      `{"detail": {"code": "quota_exhausted", "retry_after": N}}`, with the
      `category` or `suffix` asked for, or `"uncategorized": true`
    - `503`: no domain is ready (none added, all disabled, or none passed the
      MX check), or none of them is in the category, ends with the suffix, or
      is in no category. Body `{"detail": {"code": "pool_empty", "retry_after": N}}`

    **Admission** mirrors the regular creation routes, with the module's own
    switch ``shortmail.allow_api_creation``: a supplied `X-API-Key` must carry
    `temp.create`; without a key the switch must be on or the request must
    come from the web panel.
    """
    ensure_ready(db)

    allowed = allow_api_creation()
    identity = resolve_token(db, x_api_key)
    if identity is not None:
        require_scope(identity, SCOPE_TEMP_CREATE)
        if not allowed:
            raise HTTPException(
                status_code=403,
                detail='Short-domain mailbox creation is disabled (shortmail.allow_api_creation)',
            )
    elif not allowed and not _is_web_client(x_web_client):
        raise HTTPException(
            status_code=403,
            detail='Mailbox creation is only available from the web panel',
        )

    # Admission first: the categories are told only to a caller that may create.
    categories.ensure_filed(db)
    pick = categories.creation_filter(request.category, request.suffix, request.uncategorized)
    address = mailboxes.create_mailbox(db, pick)
    return ShortAddressResponse(
        id=address.id,
        email=address.email,
        token=address.token,
        domain=address.domain,
        category=categories.category_of(address.domain),
        created_at=address.created_at,
        expires_at=address.expires_at,
    )


# --- Mail access by mailbox token ----------------------------------------

@router.get('/{token}/info')
def short_address_info(token: str, db: Session = Depends(get_db), _: None = Depends(read_rate_limit)):
    """The mailbox behind this token."""
    address = mailboxes.get_short_address(token, db)
    return {
        "id": str(address.id),
        "email": address.email,
        "address_type": "short",
        "domain": address.domain,
        "created_at": address.created_at.strftime('%Y-%m-%dT%H:%M:%S.%f')[:-3] + 'Z',
        "expires_at": address.expires_at.strftime('%Y-%m-%dT%H:%M:%S.%f')[:-3] + 'Z',
    }


@router.get('/{token}/emails', response_model=EmailListResponse)
def list_short_emails(
    token: str,
    page: int = Query(1, ge=1, le=100000),
    per_page: int = Query(50, ge=1, le=100),
    unread_only: bool = Query(False),
    search: Optional[str] = Query(None, description="Search in subject, from, body"),
    since: Optional[datetime] = Query(None, description="Only emails received at/after this UTC timestamp"),
    db: Session = Depends(get_db),
    _: None = Depends(read_rate_limit),
):
    """List the mail of a short-domain mailbox (same shape as the regular mailbox listing)."""
    address = mailboxes.get_short_address(token, db)
    return mailboxes.list_emails(
        db, address, page=page, per_page=per_page, unread_only=unread_only, search=search, since=since,
    )


@router.get('/{token}/emails/{email_id}', response_model=EmailDetail)
def get_short_email(
    token: str,
    email_id: UUID,
    mark_read: bool = Query(True, description="Mark email as read"),
    db: Session = Depends(get_db),
    _: None = Depends(read_rate_limit),
):
    """Full content of one email."""
    address = mailboxes.get_short_address(token, db)
    return mailboxes.get_email(db, address, email_id, mark_read=mark_read)


@router.get('/{token}/emails/{email_id}/raw')
def download_raw_short_email(
    token: str, email_id: UUID, db: Session = Depends(get_db), _: None = Depends(read_rate_limit)
):
    """The message as received (.eml)."""
    address = mailboxes.get_short_address(token, db)
    email = mailboxes.get_email_with_raw(db, address, email_id)
    return Response(
        content=email.raw_message,
        media_type="message/rfc822",
        headers={
            "Content-Disposition": f'attachment; filename="{email_id}.eml"',
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.get('/{token}/emails/{email_id}/attachments/{attachment_id}')
def download_short_attachment(
    token: str,
    email_id: UUID,
    attachment_id: UUID,
    db: Session = Depends(get_db),
    _: None = Depends(read_rate_limit),
):
    """Download an attachment."""
    address = mailboxes.get_short_address(token, db)
    attachment = mailboxes.get_attachment(db, address, email_id, attachment_id)

    # Same policy as the regular attachment route: the stored MIME type is
    # attacker-controlled, so only render-inert types keep theirs.
    renderable = {
        "image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp",
        "application/pdf", "text/plain",
    }
    content_type = (attachment.content_type or "").split(";")[0].strip().lower()
    return Response(
        content=attachment.data,
        media_type=content_type if content_type in renderable else "application/octet-stream",
        headers={
            "Content-Disposition": content_disposition(attachment.filename),
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.delete('/{token}/emails/{email_id}', status_code=204)
def delete_short_email(
    token: str, email_id: UUID, db: Session = Depends(get_db), _: None = Depends(read_rate_limit)
):
    """Delete one email."""
    address = mailboxes.get_short_address(token, db)
    mailboxes.delete_email(db, address, email_id)
    return Response(status_code=204)


@router.delete('/{token}', status_code=204)
def delete_short_mailbox(token: str, db: Session = Depends(get_db), _: None = Depends(read_rate_limit)):
    """Delete the mailbox and all of its mail."""
    address = mailboxes.get_short_address(token, db)
    mailboxes.delete_mailbox(db, address)
    return Response(status_code=204)


# --- Domain management for scoped tokens ---------------------------------

def require_domain_scope(db: Session = Depends(get_db), x_api_key: Optional[str] = Header(None)) -> TokenIdentity:
    """A token (or the global key) carrying short.domains.manage."""
    identity = resolve_token(db, x_api_key, required=True)
    require_scope(identity, SCOPE_SHORT_DOMAINS)
    ensure_ready(db)
    return identity


def _note(identity: TokenIdentity, action: str) -> None:
    """Who changed the pool through the token API, and what was done. The
    name of the token is written, never the key: the access log has no
    identity, and without this a change could not be told back to a token."""
    logger.info('Short-domain API, token "%s": %s', identity.name, action)


# Router-level guards apply to the routes added after them, so the scope is
# declared together with the router.
domain_router = APIRouter(
    prefix='/api/v1/short/domains',
    tags=['short-domains'],
    dependencies=[Depends(require_domain_scope)],
)


@domain_router.post('', response_model=ShortDomainAddResult)
def token_add_domains(
    request: ShortDomainAddRequest, db: Session = Depends(get_db), identity: TokenIdentity = Depends(require_domain_scope)
):
    """Add domains to the pool in bulk (up to 5000 per request).

    New domains wait for their first MX check before the queue uses them.
    """
    result = domains.add_domains(db, request.domains)
    if result['added']:
        _note(identity, 'added %d domain(s), %d refused as invalid' % (result['added'], result['invalid_count']))
    return result


@domain_router.get('', response_model=ShortDomainListResponse)
def token_list_domains(
    page: int = Query(1, ge=1, le=100000),
    per_page: int = Query(20, ge=1, le=100),
    search: Optional[str] = Query(None),
    status: Optional[str] = Query(None, description="ready | pending | mx_failed | disabled"),
    category: Optional[str] = Query(None, description="Name of a category of shortmail.categories"),
    uncategorized: bool = Query(False, description="Only domains that belong to no category"),
    exact: bool = Query(False, description="search is the whole domain name, not a part of it"),
    suffix: Optional[str] = Query(None, description="Domains whose name ends with this suffix"),
    retired: Optional[bool] = Query(None, description="Only the domains the check disabled for good (true), or the others (false)"),
    db: Session = Depends(get_db),
):
    """One page of the pool."""
    if status is not None and status not in STATUSES:
        raise HTTPException(status_code=422, detail=f'status must be one of {", ".join(STATUSES)}')
    return domains.list_domains(
        db, page=page, per_page=per_page, search=search, status=status,
        category=category, uncategorized=uncategorized, exact=exact, suffix=suffix, retired=retired,
    )


@domain_router.patch('/{domain}', response_model=ShortDomainResult)
def token_toggle_domain(
    domain: str,
    request: ShortDomainToggleRequest,
    db: Session = Depends(get_db),
    identity: TokenIdentity = Depends(require_domain_scope),
):
    """Switch one domain on or off."""
    row = domains.get_domain_by_name(db, domain)
    row_id, enabled = row.id, request.enabled
    result = domains.set_enabled(db, row_id, enabled)
    _note(identity, 'switched domain %d %s' % (row_id, 'on' if enabled else 'off'))
    return domains.to_result(result)


@domain_router.post('/check')
def token_check_domains(
    request: Optional[ShortDomainCheckRequest] = None,
    db: Session = Depends(get_db),
    identity: TokenIdentity = Depends(require_domain_scope),
):
    """Re-check domains now (every domain the check looks after when no id is
    given, including those it switched off)."""
    ids = request.ids if request is not None else None
    scheduled = domains.schedule_check(db, ids)
    _note(identity, 'scheduled a check of %d domain(s)%s' % (scheduled, '' if ids is None else ' named in the request'))
    return {'scheduled': scheduled}


@domain_router.delete('/{domain}')
def token_delete_domain(domain: str, db: Session = Depends(get_db), identity: TokenIdentity = Depends(require_domain_scope)):
    """Remove a domain together with the mailboxes created on it."""
    row = domains.get_domain_by_name(db, domain)
    row_id = row.id
    removed, mailboxes_removed = domains.delete_domains(db, [row_id])
    _note(identity, 'removed domain %d with %d mailbox(es)' % (row_id, mailboxes_removed))
    return {'removed': bool(removed), 'affected_mailboxes': mailboxes_removed}
