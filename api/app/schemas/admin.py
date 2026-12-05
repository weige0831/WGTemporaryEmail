"""Pydantic schemas for the admin API"""

from pydantic import BaseModel, EmailStr, field_serializer, model_validator
from datetime import datetime
from typing import Optional, List, Union
from uuid import UUID


def _serialize_dt(dt: datetime, _info):
    return dt.strftime('%Y-%m-%dT%H:%M:%S.%f')[:-3] + 'Z'


class AdminStats(BaseModel):
    """System-wide statistics for the admin dashboard"""
    domains: List[str]
    total_addresses: int
    active_addresses: int
    total_emails: int
    unread_emails: int
    emails_24h: int
    total_attachments: int
    email_size_bytes: int
    attachment_size_bytes: int
    max_storage_mb: int
    db_ok: bool
    uptime_seconds: float
    address_lifetime_hours: int
    cleanup_interval_hours: int
    permanent_email_retention_days: int = 30


class AdminAddressSummary(BaseModel):
    """Address row for the admin address list"""
    id: UUID
    email: str
    address_type: str = 'temp'  # temp | permanent
    created_at: datetime
    expires_at: Optional[datetime] = None  # None = permanent mailbox
    is_expired: bool
    email_count: int
    unread_count: int
    last_email_at: Optional[datetime] = None

    @field_serializer('created_at', 'expires_at', 'last_email_at')
    def serialize_dt(self, dt: datetime, _info):
        return _serialize_dt(dt, _info) if dt else None


class AdminAddressList(BaseModel):
    """Paginated admin address list"""
    items: List[AdminAddressSummary]
    total: int
    page: int
    per_page: int
    has_next: bool


class AdminEmailSummary(BaseModel):
    """Email row for the admin email list"""
    id: UUID
    subject: Optional[str]
    from_address: str
    to_address: str
    addresses: List[str]
    received_at: datetime
    is_read: bool
    has_attachments: bool
    size_bytes: int
    spf_result: Optional[str] = None
    dmarc_result: Optional[str] = None

    @field_serializer('received_at')
    def serialize_dt(self, dt: datetime, _info):
        return _serialize_dt(dt, _info)


class AdminEmailList(BaseModel):
    """Paginated admin email list"""
    items: List[AdminEmailSummary]
    total: int
    page: int
    per_page: int
    has_next: bool


class AdminAttachmentInfo(BaseModel):
    id: UUID
    filename: str
    content_type: str
    size_bytes: int

    class Config:
        from_attributes = True


class AdminEmailDetail(BaseModel):
    """Full email detail (without raw message bytes)"""
    id: UUID
    message_id: Optional[str]
    subject: Optional[str]
    from_address: str
    to_address: str
    addresses: List[str]
    raw_headers: str
    body_plain: Optional[str]
    body_html: Optional[str]
    size_bytes: int
    dkim_valid: Optional[bool]
    spf_result: Optional[str]
    dmarc_result: Optional[str]
    has_attachments: bool
    received_at: datetime
    is_read: bool
    attachments: List[AdminAttachmentInfo]

    @field_serializer('received_at')
    def serialize_dt(self, dt: datetime, _info):
        return _serialize_dt(dt, _info)


class AdminAddressDetail(BaseModel):
    """Address detail plus its emails"""
    id: UUID
    email: str
    address_type: str = 'temp'  # temp | permanent
    created_at: datetime
    expires_at: Optional[datetime] = None  # None = permanent mailbox
    is_expired: bool
    emails: List[AdminEmailSummary]

    @field_serializer('created_at', 'expires_at')
    def serialize_dt(self, dt: datetime, _info):
        return _serialize_dt(dt, _info) if dt else None


class DomainAddRequest(BaseModel):
    domain: str


class DomainBatchAddRequest(BaseModel):
    """Bulk import: one domain per line, or a list of lines."""
    domains: Union[str, List[str]]
    # Look up MX records for the newly added domains. Costs one DNS round trip
    # each, so it is optional and bounded; the panel offers it as a checkbox.
    check: bool = True


class DomainStats(BaseModel):
    domain: str
    address_count: int
    email_count: int
    # A disabled domain still serves its existing addresses but cannot be used
    # to create new ones.
    enabled: bool = True
    # A private domain is hidden from the public picker and requires a scoped
    # API token for both temporary and permanent creation.
    private: bool = False


class DomainToggleRequest(BaseModel):
    """Update either the enabled state or the private flag (or both)."""

    enabled: Optional[bool] = None
    private: Optional[bool] = None

    @model_validator(mode='after')
    def _at_least_one(self):
        if self.enabled is None and self.private is None:
            raise ValueError('enabled or private is required')
        return self


class ApiTokenCreateRequest(BaseModel):
    """Create a scoped token. The plaintext is returned only once."""

    name: str
    scopes: List[str]


class ApiTokenUpdateRequest(BaseModel):
    """Rename, re-scope or enable/disable an existing token."""

    name: Optional[str] = None
    scopes: Optional[List[str]] = None
    enabled: Optional[bool] = None


class ApiTokenSummary(BaseModel):
    id: UUID
    name: str
    prefix: str
    scopes: List[str]
    enabled: bool
    created_at: datetime
    last_used_at: Optional[datetime] = None

    @field_serializer('created_at', 'last_used_at')
    def serialize_dt(self, dt: datetime, _info):
        return _serialize_dt(dt, _info) if dt else None


class ApiTokenCreated(ApiTokenSummary):
    # Shown once at creation; never retrievable again.
    token: str


class ApiTokenList(BaseModel):
    tokens: List[ApiTokenSummary]
    # The config.yaml integration key still exists for compatibility and has
    # both create scopes. The panel shows it as a read-only legacy entry.
    legacy_configured: bool = False


class DomainCheckResult(BaseModel):
    """Result of checking a domain's MX records."""
    domain: str
    # Hostname this server expects MX to point at (server.hostname).
    expected: str = ""
    records: List[str] = []
    matches: bool = False
    error: Optional[str] = None
    # Where the answer came from: "system", a DoH endpoint, or None on failure.
    source: Optional[str] = None


class AdminDomainList(BaseModel):
    domains: List[DomainStats]


class DomainBatchAddResponse(BaseModel):
    """Outcome of a bulk import, one entry per input line that was not added."""
    added: List[str] = []
    skipped: List[str] = []      # already configured
    invalid: List[str] = []      # failed the format check
    limited: List[str] = []      # dropped because the domain cap was reached
    checks: List[DomainCheckResult] = []
    domains: List[str] = []      # full domain list after the import


class DomainRemoveResponse(BaseModel):
    removed: str
    affected_addresses: int
    domains: List[str]


class CleanupResult(BaseModel):
    deleted_addresses: int
    deleted_emails: int
    retention_deleted_emails: int = 0
    storage_bytes_before: int
    storage_bytes_after: int


class TlsIssueRequest(BaseModel):
    email: EmailStr


class TlsStatus(BaseModel):
    """TLS certificate status for the admin panel"""
    enabled: bool
    hostname: str
    web_hostname: str = ""
    cert_exists: bool
    not_after: Optional[str] = None
    issuer: Optional[str] = None
    cert_path: str
    job_pending: bool
    job_result: Optional[dict] = None
    last_renew: Optional[dict] = None


class AdminConfigResponse(BaseModel):
    config: dict
    config_path: str
    # True when the saved change only takes effect after restarting the
    # containers (CORS, DB pool size, max message size).
    restart_required: bool = False
    # The value in force for each editable boolean that config.yaml does not
    # set, by section (runtime_config.config_defaults): what the panel shows
    # for it, and what it keeps meaning while nothing is written for it.
    defaults: dict = {}

# ---------------------------------------------------------------------------
# Permanent mailbox management (admin panel)
# ---------------------------------------------------------------------------

class AdminPermanentAddressSummary(BaseModel):
    """One permanent mailbox row."""
    id: UUID
    email: str
    created_at: datetime
    email_count: int
    unread_count: int
    size_bytes: int
    last_email_at: Optional[datetime] = None

    @field_serializer('created_at', 'last_email_at')
    def serialize_dt(self, dt: datetime, _info):
        return _serialize_dt(dt, _info) if dt else None


class AdminPermanentAddressList(BaseModel):
    items: List[AdminPermanentAddressSummary]
    total: int
    page: int
    per_page: int
    has_next: bool


class AdminPermanentStats(BaseModel):
    """Aggregate view of all permanent mailboxes."""
    total: int
    with_emails: int
    total_emails: int
    unread_emails: int
    size_bytes: int
    retention_days: int
    # 0 = unlimited
    max_allowed: int
    oldest_created_at: Optional[datetime] = None
    newest_created_at: Optional[datetime] = None

    @field_serializer('oldest_created_at', 'newest_created_at')
    def serialize_dt(self, dt: datetime, _info):
        return _serialize_dt(dt, _info) if dt else None


class PermanentCreateRequest(BaseModel):
    """Admin-side creation of a permanent mailbox."""
    username: str
    domain: Optional[str] = None


class PermanentCreateResponse(BaseModel):
    id: UUID
    email: str
    # Returned once so the operator can hand it to the mailbox owner.
    token: str
    created_at: datetime

    @field_serializer('created_at')
    def serialize_dt(self, dt: datetime, _info):
        return _serialize_dt(dt, _info)


class PermanentPurgeResponse(BaseModel):
    email: str
    deleted_emails: int
    """Unconditional run of the retention job (emails past the retention window)."""
    retention_deleted_emails: int = 0
