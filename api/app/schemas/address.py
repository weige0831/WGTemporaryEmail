"""Pydantic schemas for addresses"""

from pydantic import BaseModel, field_validator, field_serializer
from typing import Optional, List
from datetime import datetime
from uuid import UUID
import re

# A local part is a dot-separated sequence of non-empty labels. The old
# character-class check accepted ".abc", "abc." and "a..b"; those pass this
# schema but fail EmailStr in the response, after the row was already committed.
_LOCAL_PART_RE = re.compile(r'^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$')


class AddressCreate(BaseModel):
    """Schema for creating a new address (API request)"""
    username: Optional[str] = None  # If None, generates random username
    domain: Optional[str] = None    # If None, uses first configured domain

    @field_validator('username')
    @classmethod
    def validate_username(cls, v: Optional[str]) -> Optional[str]:
        """Validate username format (basic checks only)"""
        if v is None:
            return v

        # Remove whitespace
        v = v.strip()

        # Check length against the configured bounds (tempmail.min/max_username_length).
        # 64 is the most a name before the @ may have, whatever the setting says.
        try:
            from app.config import settings as _settings

            min_len = int(getattr(_settings, 'MIN_USERNAME_LENGTH', 3))
            max_len = min(int(getattr(_settings, 'MAX_USERNAME_LENGTH', 64)), 64)
        except Exception:  # never fail validation because of a config hiccup
            min_len, max_len = 3, 64
        if len(v) < min_len:
            raise ValueError(f'Username must be at least {min_len} characters')
        if len(v) > max_len:
            raise ValueError(f'Username must be at most {max_len} characters')

        # Check format: alphanumeric, dots, hyphens, underscores
        if not _LOCAL_PART_RE.match(v):
            raise ValueError('Username can only contain letters, numbers, dots, hyphens, and underscores (no leading/trailing or consecutive dots)')

        # Convert to lowercase
        v = v.lower()

        return v

    @field_validator('domain')
    @classmethod
    def validate_domain_format(cls, v: Optional[str]) -> Optional[str]:
        """Validate domain format (basic check, not checking config)"""
        if v is None:
            return v

        v = v.strip().lower()

        # Basic domain format check
        if not re.match(r'^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$', v):
            raise ValueError('Invalid domain format')

        return v


class AddressResponse(BaseModel):
    """Schema for address API response"""
    id: UUID
    # A plain string, as it is stored: the address is built from a name and a
    # domain that were checked when the request came in. Running it through
    # EmailStr here let a domain email-validator does not consider deliverable
    # (an internal name, say) fail the response after the row was committed.
    email: str
    token: str
    created_at: datetime
    expires_at: datetime

    @field_serializer('created_at', 'expires_at')
    def serialize_dt(self, dt: datetime, _info):
        return dt.strftime('%Y-%m-%dT%H:%M:%S.%f')[:-3] + 'Z'

    class Config:
        from_attributes = True  # Pydantic v2


class AddressInfo(BaseModel):
    """Detailed address information"""
    id: UUID
    email: str
    created_at: datetime
    expires_at: datetime
    email_count: int = 0  # Number of emails received
    is_expired: bool = False

    @field_serializer('created_at', 'expires_at')
    def serialize_dt(self, dt: datetime, _info):
        return dt.strftime('%Y-%m-%dT%H:%M:%S.%f')[:-3] + 'Z'

    class Config:
        from_attributes = True


class DomainListResponse(BaseModel):
    """Response schema for listing available domains"""
    domains: List[str]


class PermanentAddressCreate(BaseModel):
    """Schema for creating a permanent (long-term) mailbox"""
    username: str
    domain: Optional[str] = None  # If None, uses first configured domain

    @field_validator('username')
    @classmethod
    def validate_username(cls, v: str) -> str:
        v = v.strip().lower()
        if len(v) < 3:
            raise ValueError('Username must be at least 3 characters')
        if len(v) > 64:
            raise ValueError('Username must be at most 64 characters')
        if not _LOCAL_PART_RE.match(v):
            raise ValueError('Username can only contain letters, numbers, dots, hyphens, and underscores (no leading/trailing or consecutive dots)')
        return v

    @field_validator('domain')
    @classmethod
    def validate_domain_format(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return v
        v = v.strip().lower()
        if not re.match(r'^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$', v):
            raise ValueError('Invalid domain format')
        return v


class PermanentAddressResponse(BaseModel):
    """Schema for permanent mailbox API response"""
    id: UUID
    email: str
    token: str
    address_type: str = 'permanent'
    created_at: datetime
    # Always null for permanent mailboxes; present so clients do not have to
    # special-case the missing field.
    expires_at: Optional[datetime] = None

    @field_serializer('created_at', 'expires_at')
    def serialize_dt(self, dt: datetime, _info):
        return dt.strftime('%Y-%m-%dT%H:%M:%S.%f')[:-3] + 'Z' if dt else None

    class Config:
        from_attributes = True
