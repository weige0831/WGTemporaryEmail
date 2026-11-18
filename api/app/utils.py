"""Utility functions and helpers for address and email management"""

from fastapi import HTTPException
from sqlalchemy.orm import Session
from typing import List
import re
import secrets
import random
import string

from app.config import settings
from app.models import Address


# ============================================================================
# Address Generation Utilities
# ============================================================================

# A configured domain entry is either an exact name ("example.com") or a
# wildcard ("*.example.com"). A wildcard accepts any sub-domain at any depth:
# "a.example.com" and "a.b.example.com" both match "*.example.com".
_DOMAIN_SYNTAX = re.compile(
    r'^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$'
)


def is_wildcard_domain(entry: str) -> bool:
    return entry.startswith('*.')


def wildcard_base(entry: str) -> str:
    """The part after "*." (e.g. "jsip.us")."""
    return entry[2:]


def domain_matches_entry(domain: str, entry: str) -> bool:
    """Whether a concrete domain is covered by a configured entry."""
    domain = (domain or '').strip().lower().rstrip('.')
    entry = (entry or '').strip().lower().rstrip('.')
    if not domain or not entry:
        return False
    if is_wildcard_domain(entry):
        base = wildcard_base(entry)
        # At least one label in front of the base: *.jsip.us covers
        # "abc.jsip.us" but not "jsip.us" itself.
        return domain.endswith('.' + base) and len(domain) > len(base) + 1
    return domain == entry


def domain_entry_for(domain: str, entries=None):
    """The configured entry that covers `domain` (exact first, then wildcard)."""
    domain = (domain or '').strip().lower().rstrip('.')
    pool = list(settings.DOMAINS if entries is None else entries)
    if domain in pool:
        return domain
    best = None
    for entry in pool:
        if is_wildcard_domain(entry) and domain_matches_entry(domain, entry):
            # The longest base is the most specific match.
            if best is None or len(entry) > len(best):
                best = entry
    return best


def valid_domain_syntax(domain: str) -> bool:
    """Concrete domain shape (labels, no wildcard), used before storing."""
    domain = (domain or '').strip().lower().rstrip('.')
    return bool(domain) and len(domain) <= 253 and bool(_DOMAIN_SYNTAX.match(domain))


def is_private_domain(entry: str) -> bool:
    """Whether a configured entry is private (token-only creation)."""
    return entry in (getattr(settings, 'PRIVATE_DOMAINS', None) or [])


def enabled_domains(include_private: bool = False) -> List[str]:
    """Domain entries on which a new address may be created.

    Wildcard entries are returned as patterns ("*.jsip.us"): the caller picks
    the concrete sub-domain. A disabled entry still serves its existing
    addresses, it just cannot be used for new ones. Private entries are hidden
    from the public picker unless the caller explicitly asks for them (the
    creation routes do that only after validating an API token).
    """
    disabled = set(getattr(settings, 'DISABLED_DOMAINS', None) or [])
    private = set(getattr(settings, 'PRIVATE_DOMAINS', None) or [])
    return [
        d for d in settings.DOMAINS
        if d not in disabled and (include_private or d not in private)
    ]


def default_domain(include_private: bool = False) -> str:
    """The domain used when the caller does not pick one.

    Exact entries win: a wildcard cannot be used verbatim, so a wildcard-only
    configuration gets a generated sub-domain instead.
    """
    domains = enabled_domains(include_private=include_private)
    for entry in domains:
        if not is_wildcard_domain(entry):
            return entry
    if domains:
        chars = string.ascii_lowercase + string.digits
        label = ''.join(secrets.choice(chars) for _ in range(6))
        return f'{label}.{wildcard_base(domains[0])}'
    if getattr(settings, 'PRIVATE_DOMAINS', None):
        raise HTTPException(
            status_code=503,
            detail=(
                "No public domains are enabled for new addresses; "
                "an API key is required for private domains"
            ),
        )
    raise HTTPException(
        status_code=503,
        detail="No domains are currently enabled for new addresses",
    )


def generate_random_email(domain: str = None) -> str:
    """
    Generate a random email address.

    Args:
        domain: Optional domain to use. If None, uses first from config.

    Returns:
        Random email address (8-char username)
    """
    # Generate 8-character random string (lowercase + numbers)
    chars = string.ascii_lowercase + string.digits
    local_part = ''.join(secrets.choice(chars) for _ in range(8))

    # Use provided domain, or the first enabled domain from config
    if domain is None:
        if not settings.DOMAINS:
            raise ValueError("No domains configured")
        domain = default_domain()

    return f"{local_part}@{domain}"


def generate_token() -> str:
    """
    Generate a secure random token for address access.

    Returns:
        64-character URL-safe token
    """
    return secrets.token_urlsafe(48)


def escape_like(term: str) -> str:
    """
    Escape LIKE/ILIKE wildcards in a user-provided search term.

    Prevents users from injecting % or _ wildcards to alter match semantics
    (e.g. `search=%` matching every row). Pair with `ilike(..., escape='\\')`.
    """
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


# ============================================================================
# Address Validation
# ============================================================================

def validate_username(username: str) -> None:
    """
    Validate username against reserved names and config settings.

    Args:
        username: Username to validate (already validated by Pydantic schema)

    Raises:
        HTTPException: If username is reserved or custom usernames disabled
    """
    # Check if custom usernames are allowed
    if not settings.ALLOW_CUSTOM_USERNAMES:
        raise HTTPException(
            status_code=403,
            detail="Custom usernames are not allowed on this server"
        )

    # Check reserved usernames
    if username.lower() in [name.lower() for name in settings.RESERVED_USERNAMES]:
        raise HTTPException(
            status_code=400,
            detail=f"Username '{username}' is reserved and cannot be used"
        )


def validate_domain(domain: str, allow_private: bool = False) -> str:
    """
    Validate that domain is in the configured domains list.

    Args:
        domain: Domain to validate
        allow_private: True when the request was authenticated with an API
            token that may create addresses on private domains

    Returns:
        The matching configured entry (exact name or wildcard pattern)

    Raises:
        HTTPException: If domain is not configured, disabled, or private and
            no token was supplied
    """
    if not settings.DOMAINS:
        raise HTTPException(
            status_code=500,
            detail="No domains configured on server"
        )

    domain = (domain or '').strip().lower().rstrip('.')
    if not valid_domain_syntax(domain):
        raise HTTPException(
            status_code=400,
            detail=f"Domain '{domain}' is not a valid domain name"
        )

    entry = domain_entry_for(domain)
    if entry is None:
        raise HTTPException(
            status_code=400,
            detail=f"Domain '{domain}' is not available. Use GET /api/v1/domains to see available domains"
        )

    if entry in (getattr(settings, 'DISABLED_DOMAINS', None) or []):
        raise HTTPException(
            status_code=403,
            detail=f"Domain '{entry}' is disabled for new addresses"
        )

    if is_private_domain(entry) and not allow_private:
        raise HTTPException(
            status_code=401,
            detail=f"Domain '{entry}' is private; supply a valid X-API-Key"
        )

    return entry


# ============================================================================
# Authentication Utilities
# ============================================================================

def get_address_by_token(token: str, db: Session) -> Address:
    """
    Get address by token and verify not expired.

    Args:
        token: The access token
        db: Database session

    Returns:
        Address object

    Raises:
        HTTPException: If token invalid or expired
    """
    address = db.query(Address).filter(Address.token == token).first()

    if not address:
        raise HTTPException(status_code=404, detail="Address not found")

    if address.is_expired():
        raise HTTPException(status_code=404, detail="Address has expired")

    return address
