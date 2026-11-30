"""Permanent (long-term) mailbox endpoints.

The address itself is kept forever; its emails are retained for
tempmail.permanent_email_retention_days (30 days by default) and cleaned up
by the background cleanup loop.

- POST /api/v1/permanent-addresses  public creation from the web UI
  (rate-limited, no auth)
- POST /api/v1/api/addresses         programmatic creation, requires an API
  token with the permanent.create scope in the X-API-Key header (the legacy
  integration.api_key also works)
"""

from fastapi import APIRouter, Depends, Header, HTTPException
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from datetime import datetime
from typing import Optional

from app.api_tokens import SCOPE_PERMANENT_CREATE, require_scope, resolve_token
from app.database import get_db
from app.models import Address
from app.rate_limit import ip_rate_limit
from app.schemas.address import PermanentAddressCreate, PermanentAddressResponse
from app.config import settings
from app import stats
from app.utils import default_domain, generate_token, validate_domain

router = APIRouter(prefix='/api/v1', tags=['permanent'])

public_create_rate_limit = ip_rate_limit(limit=20, window_seconds=60, scope='permanent_create', setting_name='RL_PERMANENT_CREATE')
api_create_rate_limit = ip_rate_limit(limit=0, window_seconds=60, scope='permanent_create_api', setting_name='RL_API_CREATE')


def _create_permanent_address(
    request: PermanentAddressCreate, db: Session, allow_private: bool = False
) -> Address:
    """Shared creation logic. Raises HTTPException on conflicts."""
    domain = request.domain
    if domain is None:
        domain = default_domain(include_private=allow_private)
    else:
        # Handles exact domains and wildcard entries ("*.example.com").
        domain = (domain or '').strip().lower().rstrip('.')
        validate_domain(domain, allow_private=allow_private)

    # Optional cap: without it the public endpoint can create mailboxes (kept
    # forever) without limit. 0 disables the cap.
    if settings.MAX_PERMANENT_ADDRESSES > 0:
        current = db.query(Address).filter(Address.address_type == 'permanent').count()
        if current >= settings.MAX_PERMANENT_ADDRESSES:
            raise HTTPException(
                status_code=403,
                detail='Permanent mailbox limit reached (tempmail.max_permanent_addresses)',
            )

    if not settings.ALLOW_CUSTOM_USERNAMES:
        raise HTTPException(
            status_code=403,
            detail='Custom usernames are disabled (tempmail.allow_custom_usernames is false)',
        )

    username = request.username.strip().lower()
    if len(username) < settings.MIN_USERNAME_LENGTH or len(username) > settings.MAX_USERNAME_LENGTH:
        raise HTTPException(
            status_code=400,
            detail=f'用户名长度需在 {settings.MIN_USERNAME_LENGTH}-{settings.MAX_USERNAME_LENGTH} 字符之间',
        )
    if username in [name.lower() for name in settings.RESERVED_USERNAMES]:
        raise HTTPException(status_code=400, detail=f"用户名 '{username}' 是保留名称，无法使用")

    email = f'{username}@{domain}'

    existing = db.query(Address).filter(Address.email == email).first()
    if existing:
        # 释放已过期的临时地址占用的名称。 Use a conditional bulk DELETE
        # rather than ORM delete: a concurrent cleanup/reuse request may have
        # removed the row between the SELECT and this point, and deleting a
        # stale instance would raise StaleDataError (HTTP 500).
        if existing.address_type == 'temp' and existing.is_expired():
            deleted = (
                db.query(Address)
                .filter(
                    Address.id == existing.id,
                    Address.address_type == 'temp',
                    Address.expires_at.isnot(None),
                    Address.expires_at < datetime.utcnow(),
                )
                .delete(synchronize_session=False)
            )
            db.commit()
            if not deleted:
                raise HTTPException(status_code=409, detail=f"邮箱地址 '{email}' 已被占用")
        else:
            raise HTTPException(status_code=409, detail=f"邮箱地址 '{email}' 已被占用")

    token = generate_token()
    address = Address(
        email=email,
        domain=domain,
        domain_rev=domain[::-1],
        token=token,
        address_type='permanent',
        created_at=datetime.utcnow(),
        expires_at=None,
    )
    db.add(address)
    try:
        db.commit()
    except IntegrityError:
        # Two simultaneous creations for the same custom name: the unique
        # index decides the winner, and the loser gets the normal conflict
        # response instead of an unhandled 500.
        db.rollback()
        raise HTTPException(status_code=409, detail=f"邮箱地址 '{email}' 已被占用")

    # Long-term mailboxes are created deliberately and never auto-expire, so
    # their creation count is the interesting one for the statistics panel.
    stats.bump(permanent_created=1)
    db.refresh(address)
    return address


def _is_web_client(value: Optional[str]) -> bool:
    """Marker added only by the bundled web panel (not a cryptographic boundary)."""
    return (value or "").strip().lower() in ("1", "web", "true")


@router.post('/permanent-addresses', response_model=PermanentAddressResponse)
def create_permanent_address_public(
    request: PermanentAddressCreate,
    x_api_key: Optional[str] = Header(None),
    x_web_client: Optional[str] = Header(None),
    db: Session = Depends(get_db),
    _: None = Depends(public_create_rate_limit),
):
    """Create a permanent mailbox from the web UI (no auth, rate-limited).

    Public domains work anonymously. Private domains require an X-API-Key with
    the `permanent.create` scope.
    """
    identity = resolve_token(db, x_api_key)
    if identity is not None:
        if not settings.ALLOW_API_CREATION:
            raise HTTPException(
                status_code=403,
                detail='API mailbox creation is disabled (integration.allow_creation)',
            )
        require_scope(identity, SCOPE_PERMANENT_CREATE)

    if not settings.ALLOW_API_CREATION and not _is_web_client(x_web_client):
        raise HTTPException(
            status_code=403,
            detail='Mailbox creation is only available from the web panel',
        )

    return _create_permanent_address(request, db, allow_private=identity is not None)


@router.post('/api/addresses', response_model=PermanentAddressResponse)
def create_permanent_address_api(
    request: PermanentAddressCreate,
    x_api_key: Optional[str] = Header(None),
    db: Session = Depends(get_db),
    _: None = Depends(api_create_rate_limit),
):
    """Create a permanent mailbox via the integration API.

    Requires an X-API-Key with the `permanent.create` scope. Both the global
    API key and scoped project tokens are accepted.
    """
    if not settings.ALLOW_API_CREATION:
        raise HTTPException(
            status_code=403,
            detail='API mailbox creation is disabled (integration.allow_creation)',
        )
    identity = resolve_token(db, x_api_key, required=True)
    require_scope(identity, SCOPE_PERMANENT_CREATE)
    return _create_permanent_address(request, db, allow_private=True)
