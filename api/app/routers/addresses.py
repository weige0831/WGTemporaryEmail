"""Address management endpoints"""

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from datetime import datetime, timedelta

from app.database import get_db
from app.models import Address
from app.schemas import AddressResponse, AddressCreate, DomainListResponse
from app.config import settings
from app.rate_limit import ip_rate_limit
from app import stats
from app.utils import (
    default_domain,
    enabled_domains,
    generate_random_email,
    generate_token,
    validate_username,
    validate_domain
)

router = APIRouter(prefix="/api/v1", tags=["addresses"])

# Public endpoint - limit address creation to deter DB-filling abuse.
create_address_rate_limit = ip_rate_limit(limit=50, window_seconds=60, scope="create_address", setting_name="RL_ADDRESS_CREATE")


@router.get("/domains", response_model=DomainListResponse)
def list_domains():
    """
    List available domains for email address creation.

    Returns:
        List of domain names configured on the server

    Example:
        GET /api/v1/domains
        Response: {
            "domains": ["tempmail.example.com", "mail.example.org"]
        }
    """
    # Only domains that can actually be used for creation: a disabled domain
    # would otherwise be offered by the picker and then rejected.
    return DomainListResponse(domains=enabled_domains())


@router.post("/addresses", response_model=AddressResponse)
def create_address(
    request: AddressCreate = AddressCreate(),
    db: Session = Depends(get_db),
    _: None = Depends(create_address_rate_limit),
):
    """
    Generate a new temporary email address.

    Supports both random generation and custom usernames.

    Args:
        username: Optional custom username (3-64 chars, alphanumeric + . _ -)
        domain: Optional domain selection (must be in configured domains)

    Returns:
        - email: The generated email address
        - token: Access token for viewing emails
        - expires_at: When this address will be deleted

    Examples:
        # Random generation
        POST /api/v1/addresses
        Response: {"email": "a8f3k9x2@example.com", ...}

        # Custom username
        POST /api/v1/addresses
        Body: {"username": "myemail"}
        Response: {"email": "myemail@example.com", ...}

        # Custom username and domain
        POST /api/v1/addresses
        Body: {"username": "myemail", "domain": "temp.example.com"}
        Response: {"email": "myemail@temp.example.com", ...}
    """
    # Determine domain to use
    domain = request.domain
    if domain is None:
        # First enabled domain
        domain = default_domain()
    else:
        # Validate provided domain (also rejects disabled ones)
        validate_domain(domain)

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
