"""Scoped API token authentication.

The global ``integration.api_key`` from config.yaml is still accepted (it has
both create scopes and full admin access), but projects should get their own
row in the ``api_tokens`` table so they can be limited to mailbox creation
and revoked independently.
"""

import hashlib
import hmac
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Iterable, Optional

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.config import settings
from app.models import ApiToken

SCOPE_TEMP_CREATE = 'temp.create'
SCOPE_PERMANENT_CREATE = 'permanent.create'
# Add and manage the domains of the short-domain module.
SCOPE_SHORT_DOMAINS = 'short.domains.manage'
ALL_SCOPES = (SCOPE_TEMP_CREATE, SCOPE_PERMANENT_CREATE, SCOPE_SHORT_DOMAINS)

# Refresh last_used_at at most every few minutes; a write per request would add
# a database commit to every single API call.
LAST_USED_REFRESH = timedelta(minutes=5)


@dataclass(frozen=True)
class TokenIdentity:
    name: str
    scopes: frozenset
    source: str          # 'db' | 'legacy'
    id: Optional[str] = None

    def allows(self, scope: str) -> bool:
        return scope in self.scopes


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode('utf-8')).hexdigest()


def generate_api_token() -> str:
    """Return a new plaintext token; only its hash is stored."""
    # The prefix makes tokens recognizable to secret scanners and humans.
    return 'tms_' + secrets.token_urlsafe(32)


def token_prefix(token: str) -> str:
    return token[:12]


def normalize_scopes(scopes: Iterable[str]) -> list:
    """Keep known scopes only, removing duplicates while preserving order."""
    cleaned = []
    for scope in scopes or []:
        if scope in ALL_SCOPES and scope not in cleaned:
            cleaned.append(scope)
    return cleaned


def legacy_identity() -> Optional[TokenIdentity]:
    key = getattr(settings, 'INTEGRATION_API_KEY', '') or ''
    if not key:
        return None
    return TokenIdentity(
        name='global API key',
        scopes=frozenset(ALL_SCOPES),
        source='legacy',
    )


def resolve_token(db: Session, supplied: Optional[str], required: bool = False) -> Optional[TokenIdentity]:
    """Validate an ``X-API-Key`` value.

    Returns None when no key was supplied and it is not required. Raises 401
    for a missing required key, or for an unknown/disabled key.
    """
    supplied = (supplied or '').strip()
    if not supplied:
        if required:
            raise HTTPException(status_code=401, detail='Missing X-API-Key')
        return None

    legacy_key = getattr(settings, 'INTEGRATION_API_KEY', '') or ''
    if legacy_key and hmac.compare_digest(
        supplied.encode('utf-8'), legacy_key.encode('utf-8')
    ):
        return legacy_identity()

    row = db.query(ApiToken).filter(ApiToken.token_hash == hash_token(supplied)).first()
    if row is None or not row.enabled:
        raise HTTPException(status_code=401, detail='Invalid or disabled API key')

    now = datetime.utcnow()
    if row.last_used_at is None or now - row.last_used_at >= LAST_USED_REFRESH:
        row.last_used_at = now
        try:
            db.commit()
        except Exception:
            # Usage tracking must never turn a valid request into a failure.
            db.rollback()

    return TokenIdentity(
        name=row.name,
        scopes=frozenset(row.scopes or []),
        source='db',
        id=str(row.id),
    )


def require_scope(identity: Optional[TokenIdentity], scope: str) -> None:
    if identity is None:
        raise HTTPException(status_code=401, detail='Missing X-API-Key')
    if not identity.allows(scope):
        raise HTTPException(
            status_code=403,
            detail=f'API key is not allowed to {scope}',
        )
