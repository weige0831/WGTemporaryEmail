"""Address management endpoints"""

from datetime import datetime, timedelta
from typing import Optional

from fastapi import APIRouter, Depends, Header, HTTPException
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
def list_domains():
    """
    List available domains for email address creation.

    Private domains are not advertised here; they can still be used by sending
    a scoped API token in the X-API-Key header to the creation endpoint.
    """
    # Only domains that can actually be used for creation: a disabled domain
    # would otherwise be offered by the picker and then rejected.
    return DomainListResponse(domains=enabled_domains())


def _create_temp_address(request: AddressCreate, db: Session, domain: str) -> Address:
    """Shared temp-address creation. The caller has already resolved `domain`."""
    # Determine username and construct email
    if request.username:
        # Custom username provided
        validate_username(request.username)
        email = f"{request.username}@{domain}"

        # Check if email already exists
        existing = db.query(Address).filter(Address.email == email).first()

        if existing:
            if existing.is_expired():
                # Email expired - delete it and create new one
                db.delete(existing)
                db.commit()
            else:
                # Email is active - not available
                raise HTTPException(
                    status_code=409,
                    detail=f"Email address '{email}' is already taken"
                )
    else:
        # Random generation
        max_attempts = 10
        for attempt in range(max_attempts):
            email = generate_random_email(domain)

            # Check if already exists
            existing = db.query(Address).filter(Address.email == email).first()
            if not existing:
                break

            if attempt == max_attempts - 1:
                raise HTTPException(
                    status_code=500,
                    detail="Failed to generate unique email address"
                )

    # Generate token
    token = generate_token()

    # Calculate timestamps - use same base time to ensure accurate lifetime
    now = datetime.utcnow()
    expires_at = now + timedelta(hours=settings.ADDRESS_LIFETIME_HOURS)

    # Create address
    address = Address(
        email=email,
        token=token,
        created_at=now,
        expires_at=expires_at
    )

    db.add(address)
    db.commit()
    db.refresh(address)

    # Statistics outlive this address (cleanup will delete it in a day or two),
    # so the creation is counted now. Best effort: see app.stats.bump.
    stats.bump(addresses_created=1)

    return address


@router.post("/addresses", response_model=AddressResponse)
def create_address(
    request: AddressCreate = AddressCreate(),
    x_api_key: Optional[str] = Header(None),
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
        require_scope(identity, SCOPE_TEMP_CREATE)

    domain = request.domain
    if domain is None:
        # Exact public domains win; an authenticated token may also fall back
        # to a private domain when no public one exists.
        domain = default_domain(include_private=identity is not None)
    else:
        domain = (domain or '').strip().lower().rstrip('.')
        validate_domain(domain, allow_private=identity is not None)

    return _create_temp_address(request, db, domain)


@router.post("/api/temp-addresses", response_model=AddressResponse)
def create_temp_address_api(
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
    identity = resolve_token(db, x_api_key)
    if identity is not None:
        require_scope(identity, SCOPE_TEMP_CREATE)

    domain = request.domain
    if domain is None:
        domain = default_domain(include_private=identity is not None)
    else:
        domain = (domain or '').strip().lower().rstrip('.')
        validate_domain(domain, allow_private=identity is not None)

    return _create_temp_address(request, db, domain)
