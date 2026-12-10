"""Address management endpoints"""

from datetime import datetime, timedelta
from typing import Optional

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Request
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import stats
from app.api_tokens import SCOPE_TEMP_CREATE, require_scope, resolve_token
from app.config import settings
from app.database import get_db
from app.models import Address
from app.rate_limit import ip_rate_limit
from app.schemas import AddressCreate, AddressResponse, DomainListResponse
from app.utils import (
    default_domain,
    enabled_domains,
    generate_random_email,
    generate_token,
    validate_domain,
    validate_username,
)

router = APIRouter(prefix="/api/v1", tags=["addresses"])

# Public endpoint - limit address creation to deter DB-filling abuse.
create_address_rate_limit = ip_rate_limit(
    limit=50, window_seconds=60, scope="create_address", setting_name="RL_ADDRESS_CREATE"
)
# Token-authenticated temp creation. The token is itself the credential; the
# total is bounded by the address lifetime and cleanup, so the default is 0
# (no extra limit), matching the permanent integration endpoint.
api_temp_create_rate_limit = ip_rate_limit(
    limit=0, window_seconds=60, scope="api_temp_create", setting_name="RL_API_CREATE"
)


@router.get("/domains", response_model=DomainListResponse)
async def list_domains():
    """
    List available domains for email address creation.

    Private domains are not advertised here; they can still be used by sending
    a scoped API token in the X-API-Key header to the creation endpoint.
    """
    # Only domains that can actually be used for creation: a disabled domain
    # would otherwise be offered by the picker and then rejected.
    return DomainListResponse(domains=enabled_domains())


def _create_temp_address(
    request: AddressCreate,
    db: Session,
    domain: str,
    background_tasks: Optional[BackgroundTasks] = None,
) -> dict:
    """Shared temp-address creation. The caller has already resolved `domain`."""
    now = datetime.utcnow()
    expires_at = now + timedelta(hours=settings.ADDRESS_LIFETIME_HOURS)

    if request.username:
        # Custom username: keep the explicit 409 and the expired-name reuse.
        validate_username(request.username)
        email = f"{request.username}@{domain}"

        existing = db.query(Address).filter(Address.email == email).first()
        if existing:
            if existing.is_expired():
                # Conditional bulk DELETE: a concurrent cleanup may already
                # have removed this row, and deleting a stale ORM instance
                # would turn the request into an unhandled 500.
                deleted = (
                    db.query(Address)
                    .filter(
                        Address.id == existing.id,
                        Address.expires_at.isnot(None),
                        Address.expires_at < now,
                    )
                    .delete(synchronize_session=False)
                )
                db.commit()
                if not deleted:
                    raise HTTPException(
                        status_code=409,
                        detail=f"Email address '{email}' is already taken"
                    )
            else:
                raise HTTPException(
                    status_code=409,
                    detail=f"Email address '{email}' is already taken"
                )

        address = Address(
            email=email,
            domain=domain,
            domain_rev=domain[::-1],
            token=generate_token(),
            created_at=now,
            expires_at=expires_at,
        )
        try:
            db.add(address)
            db.flush()
        except IntegrityError:
            db.rollback()
            raise HTTPException(
                status_code=409,
                detail=f"Email address '{email}' is already taken"
            )
    else:
        # Random generation: insert directly and let the unique index decide.
        # The old SELECT-then-INSERT wasted a round trip on every creation and
        # still had a race; a collision (vanishingly rare with 8 random chars)
        # now just retries with a new name.
        max_attempts = 10
        address = None
        for attempt in range(max_attempts):
            email = generate_random_email(domain)
            candidate = Address(
                email=email,
                domain=domain,
                domain_rev=domain[::-1],
                token=generate_token(),
                created_at=now,
                expires_at=expires_at,
            )
            try:
                db.add(candidate)
                db.flush()
                address = candidate
                break
            except IntegrityError:
                db.rollback()
                if attempt == max_attempts - 1:
                    raise HTTPException(
                        status_code=500,
                        detail="Failed to generate unique email address"
                    )
        if address is None:
            raise HTTPException(
                status_code=500,
                detail="Failed to generate unique email address"
            )

    # Capture the response fields before commit. Returning a plain dict avoids
    # the post-commit SELECT that db.refresh()/expired attributes caused.
    payload = {
        'id': address.id,
        'email': address.email,
        'token': address.token,
        'created_at': address.created_at,
        'expires_at': address.expires_at,
    }
    db.commit()

    # Statistics outlive this address (cleanup will delete it in a day or two).
    # Run it after the response so the creation request does not hold a second
    # transaction/connection; stats.bump is best-effort by design.
    if background_tasks is not None:
        background_tasks.add_task(stats.bump, addresses_created=1)
    else:
        stats.bump(addresses_created=1)

    return payload


def _is_web_client(value: Optional[str]) -> bool:
    """The bundled web panel adds this non-secret marker to creation calls.

    It is not a security boundary (the static JS is public), but it lets the
    operator turn off direct API creation while keeping the web UI working.
    """
    return (value or "").strip().lower() in ("1", "web", "true")


@router.post("/addresses", response_model=AddressResponse)
def create_address(
    background_tasks: BackgroundTasks,
    request: AddressCreate = AddressCreate(),
    x_api_key: Optional[str] = Header(None),
    x_web_client: Optional[str] = Header(None),
    db: Session = Depends(get_db),
    _: None = Depends(create_address_rate_limit),
):
    """
    Generate a new temporary email address.

    Public domains work without credentials. Private domains (and explicitly
    passing an API key) require an X-API-Key with the `temp.create` scope.

    Args:
        username: Optional custom username (3-64 chars, alphanumeric + . _ -)
        domain: Optional domain selection (must be in configured domains)
        X-API-Key: Optional scoped API token

    Returns:
        - email: The generated email address
        - token: Access token for viewing emails
        - expires_at: When this address will be deleted
    """
    identity = resolve_token(db, x_api_key)
    if identity is not None:
        if not settings.ALLOW_API_CREATION:
            raise HTTPException(
                status_code=403,
                detail='API mailbox creation is disabled (integration.allow_creation)',
            )
        require_scope(identity, SCOPE_TEMP_CREATE)

    if not settings.ALLOW_API_CREATION and not _is_web_client(x_web_client):
        raise HTTPException(
            status_code=403,
            detail='Mailbox creation is only available from the web panel',
        )

    domain = request.domain
    if domain is None:
        # Exact public domains win; an authenticated token may also fall back
        # to a private domain when no public one exists.
        domain = default_domain(include_private=identity is not None)
    else:
        domain = (domain or '').strip().lower().rstrip('.')
        validate_domain(domain, allow_private=identity is not None)

    return _create_temp_address(request, db, domain, background_tasks)


@router.post("/api/temp-addresses", response_model=AddressResponse)
def create_temp_address_api(
    http_request: Request,
    background_tasks: BackgroundTasks,
    request: AddressCreate = AddressCreate(),
    x_api_key: Optional[str] = Header(None),
    db: Session = Depends(get_db),
    _: None = Depends(api_temp_create_rate_limit),
):
    """Create a temporary address; the token is optional for public domains.

    Public domains behave like POST /api/v1/addresses. A scoped token with
    `temp.create` is required only for private domains (and, when supplied, is
    validated on public domains too).
    """
    if not settings.ALLOW_API_CREATION:
        raise HTTPException(
            status_code=403,
            detail='API mailbox creation is disabled (integration.allow_creation)',
        )
    identity = resolve_token(db, x_api_key)
    if identity is not None:
        require_scope(identity, SCOPE_TEMP_CREATE)
    else:
        # Without a token this is the creation POST /api/v1/addresses makes,
        # so it is counted in the same budget. With only this route's own
        # limit applied (off by default), a client that was already over the
        # address-creation limit kept creating through here.
        create_address_rate_limit(http_request)

    domain = request.domain
    if domain is None:
        domain = default_domain(include_private=identity is not None)
    else:
        domain = (domain or '').strip().lower().rstrip('.')
        validate_domain(domain, allow_private=identity is not None)

    return _create_temp_address(request, db, domain, background_tasks)
