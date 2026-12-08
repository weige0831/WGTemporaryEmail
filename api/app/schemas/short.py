"""Pydantic schemas for the short-domain temp mail module"""

from datetime import datetime
from typing import List, Literal, Optional
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_serializer

from app.schemas.email import EmailSummary

# One add request may carry this many domains: thousands at once is the point,
# but a runaway paste should not become one giant statement.
MAX_DOMAINS_PER_REQUEST = 5000
# Only the first few invalid entries are echoed back; the rest are counted.
MAX_INVALID_ECHO = 100
# Batch actions operate on what the panel can select in one go.
MAX_BATCH_IDS = 500


def _iso_z(dt: Optional[datetime]) -> Optional[str]:
    return dt.strftime('%Y-%m-%dT%H:%M:%S.%f')[:-3] + 'Z' if dt else None


class ShortPublicCategory(BaseModel):
    """What a visitor may ask a mailbox on: a category, with the suffixes
    that have a ready domain. No counts: those are the panel's."""
    name: str
    suffixes: List[str]


class ShortStatusResponse(BaseModel):
    """Public module status: only what the page needs to show."""
    address_lifetime_hours: int
    categories: List[ShortPublicCategory]
    # A ready domain is in no category: the page may offer those too.
    uncategorized: bool = False


class ShortAddressCreate(BaseModel):
    """The queue picks the domain. A request may narrow the choice to the
    domains of one ``category``, to those whose name ends with one ``suffix``,
    or to those in no category (``uncategorized``) -- one of the three, never
    to a single name by ``domain`` or to a local part by ``username``."""
    # extra="forbid" is the "no choosing a domain" rule itself: sending
    # `domain` or `username` is a 422, not a silently ignored field.
    model_config = ConfigDict(extra='forbid')
    category: Optional[str] = Field(None, max_length=40)
    suffix: Optional[str] = Field(None, max_length=63)
    # A real true or false only: "true" in quotes is not quietly taken for it.
    uncategorized: Optional[StrictBool] = None


class ShortAddressResponse(BaseModel):
    id: UUID
    # A plain string on purpose: the address is built here from a validated
    # domain and a random local part. Running it through EmailStr would let a
    # domain email-validator does not consider deliverable (a brand-new TLD,
    # an internal name) fail the response after the mailbox was committed.
    email: str
    token: str
    domain: str
    # The category (shortmail.categories) the domain belongs to, None for none.
    category: Optional[str] = None
    created_at: datetime
    expires_at: datetime

    @field_serializer('created_at', 'expires_at')
    def serialize_dt(self, dt: datetime, _info):
        return _iso_z(dt)


class ShortDomainInvalid(BaseModel):
    domain: str
    reason: str


class ShortDomainAddRequest(BaseModel):
    """Bulk add. Each entry may itself hold several names separated by
    whitespace, commas or semicolons, so a pasted list works either way."""
    domains: List[str] = Field(..., min_length=1, max_length=MAX_DOMAINS_PER_REQUEST)


class ShortDomainAddResult(BaseModel):
    added: int
    duplicates: int
    # New names dropped because the pool is at its size cap.
    limited: int = 0
    invalid: List[ShortDomainInvalid] = []
    invalid_count: int = 0


class ShortDomainResult(BaseModel):
    id: int
    domain: str
    # The first category (shortmail.categories) a suffix of which the name
    # ends with; None for a domain in no category.
    category: Optional[str] = None
    enabled: bool
    # The domain is switched off by the automatic MX check (not by the
    # operator), which switches it back on once its MX records point here.
    auto_disabled: bool
    mx_ok: bool
    # ready | pending | mx_failed | disabled
    status: str
    mx_records: str
    check_error: str
    checked_at: Optional[datetime]
    next_check_at: datetime
    # How many checks in a row found no MX record (or no such domain); any
    # other answer starts it over.
    gone_streak: int
    # When the check disabled the domain for good (gone_streak reached
    # shortmail.mx_gone_disable_after); None while it did not.
    retired_at: Optional[datetime] = None
    # Takes already used in the current natural minute.
    take_count: int
    taken_total: int
    created_at: datetime

    @field_serializer('checked_at', 'next_check_at', 'retired_at', 'created_at')
    def serialize_dt(self, dt: Optional[datetime], _info):
        return _iso_z(dt)


class ShortDomainListResponse(BaseModel):
    items: List[ShortDomainResult]
    total: int
    page: int
    per_page: int
    has_next: bool


class ShortDomainIdsResponse(BaseModel):
    # The ids of every domain the list's filters select, in the order of the
    # list (the whole pool at most; total says how many there are).
    ids: List[int]
    total: int


class ShortDomainToggleRequest(BaseModel):
    enabled: bool


class ShortDomainCheckRequest(BaseModel):
    # Omitted or empty: re-check every domain.
    ids: Optional[List[int]] = Field(None, max_length=MAX_BATCH_IDS)


class ShortDomainBatchRequest(BaseModel):
    ids: List[int] = Field(..., min_length=1, max_length=MAX_BATCH_IDS)
    action: Literal['enable', 'disable', 'delete', 'check']


class ShortDomainBatchResult(BaseModel):
    action: str
    affected: int
    # Only for delete: mailboxes removed together with their domains.
    affected_mailboxes: int = 0


class ShortSuffixStats(BaseModel):
    suffix: str
    # Domains of the category whose name ends with the suffix.
    total: int


class ShortCategoryStats(BaseModel):
    name: str
    suffixes: List[str]
    total: int
    ready: int
    suffix_counts: List[ShortSuffixStats]


class ShortStatsResponse(BaseModel):
    domains_total: int
    domains_ready: int
    domains_pending: int
    domains_mx_failed: int
    domains_disabled: int
    # Of the disabled ones: those the check disabled for good.
    domains_retired: int
    # Creation quota of the current natural minute.
    takes_limit: int
    takes_used: int
    takes_capacity: int
    mailboxes_active: int
    emails_last_hour: int
    address_lifetime_hours: int
    mx_check_minutes: int
    # After how many checks in a row without an MX record a domain is
    # disabled for good (0: never).
    mx_gone_disable_after: int
    # The pool by category (shortmail.categories) and the domains in none.
    categories: List[ShortCategoryStats]
    uncategorized: int


class ShortMailboxItem(BaseModel):
    id: UUID
    email: str
    domain: str
    created_at: datetime
    expires_at: datetime
    email_count: int

    @field_serializer('created_at', 'expires_at')
    def serialize_dt(self, dt: datetime, _info):
        return _iso_z(dt)


class ShortMailboxListResponse(BaseModel):
    items: List[ShortMailboxItem]
    total: int
    page: int
    per_page: int
    has_next: bool


class ShortMailboxDetail(ShortMailboxItem):
    emails: List[EmailSummary] = []


class ShortCleanupResult(BaseModel):
    mailboxes_deleted: int
    emails_deleted_over_storage: int
