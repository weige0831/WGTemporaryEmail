"""Admin management endpoints - protected by a bearer token.

All endpoints under /api/v1/admin require:
    Authorization: Bearer <admin.token from config.yaml>

The token is compared with a constant-time comparison. After a config hot
reload the new token takes effect immediately (settings is mutated in place).
"""

import hmac
import json
import logging

import requests
import os
import re
import secrets
import ssl
import subprocess
import time
from datetime import datetime, timedelta
from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from sqlalchemy import func, or_
from sqlalchemy.orm import Session, load_only, selectinload

from app.cleanup import (
    cleanup_expired_addresses,
    cleanup_permanent_email_retention,
    enforce_storage_limit,
    get_storage_usage_bytes,
)
from app.routers.permanent import _create_permanent_address
from app.api_tokens import (
    ALL_SCOPES,
    generate_api_token,
    hash_token,
    normalize_scopes,
    token_prefix,
)
from app.config import reload_settings, settings
from app.database import check_db_connection, get_db
from app.models import Address, ApiToken, Attachment, Email, EmailRecipient
from app.rate_limit import ip_rate_limit
from app.short.tallies import live as short_tallies
from app.runtime_config import (
    RESTART_REQUIRED_KEYS,
    apply_patch,
    config_defaults,
    config_lock,
    mask_config,
    read_config,
    write_config,
    write_web_config,
)
from app import adaptive, stats
from app import system_metrics
from app.utils import escape_like
from app.schemas.address import PermanentAddressCreate
from app.schemas.admin import (
    DomainCheckResult,
    AdminAddressDetail,
    AdminAddressList,
    AdminConfigResponse,
    AdminDomainList,
    AdminEmailDetail,
    AdminEmailList,
    AdminPermanentAddressList,
    AdminPermanentStats,
    ApiTokenCreateRequest,
    ApiTokenCreated,
    ApiTokenList,
    ApiTokenSummary,
    ApiTokenUpdateRequest,
    CleanupResult,
    DomainAddRequest,
    DomainBatchAddRequest,
    DomainBatchAddResponse,
    DomainRemoveResponse,
    DomainToggleRequest,
    PermanentCreateRequest,
    PermanentCreateResponse,
    PermanentPurgeResponse,
    TlsIssueRequest,
    TlsStatus,
)

logger = logging.getLogger(__name__)

_START_TIME = time.time()

# The dashboard tallies (COUNT/SUM over the whole table) cost ~300 ms once a
# deployment holds real mail, and the panel asks for them on every visit and
# every window switch. A short TTL keeps the numbers effectively live without
# re-scanning the tables each time. Set STATS_CACHE_SECONDS=0 to disable.
_stats_cache: dict = {}


def _stats_cache_ttl() -> float:
    try:
        return float(getattr(settings, 'STATS_CACHE_SECONDS', 30))
    except (TypeError, ValueError):
        return 30.0


def _cached_stats(key: str, producer):
    ttl = _stats_cache_ttl()
    if ttl <= 0:
        return producer()
    now = time.time()
    hit = _stats_cache.get(key)
    if hit and now - hit[0] < ttl:
        return hit[1]
    value = producer()
    _stats_cache[key] = (now, value)
    return value


def _compute_dashboard_stats(db) -> dict:
    """Table-wide tallies behind GET /admin/stats (cached, see above).

    Short-domain mailboxes and their mail are counted in like any other. Their
    bytes stay apart, under ``short_domain``: that module has its own cap.
    """
    now = datetime.utcnow()
    short = short_tallies(db)
    short['max_storage_mb'] = settings.SHORT_MAX_STORAGE_MB
    return {
        'domains': settings.DOMAINS,
        'disabled_domains': settings.DISABLED_DOMAINS,
        'private_domains': settings.PRIVATE_DOMAINS,
        'total_addresses': (db.query(func.count(Address.id)).scalar() or 0) + short['addresses_total'],
        'active_addresses': (db.query(func.count(Address.id)).filter(
            or_(Address.expires_at > now, Address.expires_at.is_(None))
        ).scalar() or 0) + short['addresses_active'],
        'total_emails': (db.query(func.count(Email.id)).scalar() or 0) + short['emails_stored'],
        'unread_emails': (db.query(func.count(EmailRecipient.id)).filter(
            EmailRecipient.is_read.is_(False)
        ).scalar() or 0) + short['unread_emails'],
        'emails_24h': (db.query(func.count(Email.id)).filter(
            Email.received_at >= now - timedelta(hours=24)
        ).scalar() or 0) + short['emails_24h'],
        'total_attachments': (db.query(func.count(Attachment.id)).scalar() or 0) + short['attachments'],
        'email_size_bytes': db.query(func.coalesce(func.sum(Email.size_bytes), 0)).scalar() or 0,
        'attachment_size_bytes': db.query(
            func.coalesce(func.sum(Attachment.size_bytes), 0)
        ).scalar() or 0,
        'short_domain': short,
        'max_storage_mb': settings.MAX_STORAGE_MB,
        'address_lifetime_hours': settings.ADDRESS_LIFETIME_HOURS,
        'cleanup_interval_hours': settings.CLEANUP_INTERVAL_HOURS,
        'permanent_email_retention_days': settings.PERMANENT_EMAIL_RETENTION_DAYS,
    }


def _compute_live_counts(db) -> dict:
    """Current-state numbers for the overview endpoint (cached, see above).

    Mailbox and mail counts include the short-domain module; the byte figures
    do not, for the reason given in _compute_dashboard_stats.
    """
    now = datetime.utcnow()
    short = short_tallies(db)
    short['max_storage_mb'] = settings.SHORT_MAX_STORAGE_MB
    return {
        'addresses_total': (db.query(func.count(Address.id)).scalar() or 0) + short['addresses_total'],
        'addresses_active': (db.query(func.count(Address.id)).filter(
            or_(Address.expires_at > now, Address.expires_at.is_(None))
        ).scalar() or 0) + short['addresses_active'],
        'addresses_permanent': db.query(func.count(Address.id)).filter(
            Address.address_type == 'permanent'
        ).scalar() or 0,
        'emails_stored': (db.query(func.count(Email.id)).scalar() or 0) + short['emails_stored'],
        'emails_stored_permanent': db.query(func.count(func.distinct(Email.id))).join(
            EmailRecipient, EmailRecipient.email_id == Email.id
        ).join(Address, Address.id == EmailRecipient.address_id).filter(
            Address.address_type == 'permanent'
        ).scalar() or 0,
        'unread_emails': (db.query(func.count(EmailRecipient.id)).filter(
            EmailRecipient.is_read.is_(False)
        ).scalar() or 0) + short['unread_emails'],
        'attachments': (db.query(func.count(Attachment.id)).scalar() or 0) + short['attachments'],
        'storage_bytes': db.query(func.coalesce(func.sum(Email.size_bytes), 0)).scalar() or 0,
        'attachment_bytes': db.query(
            func.coalesce(func.sum(Attachment.size_bytes), 0)
        ).scalar() or 0,
        'emails_24h': (db.query(func.count(Email.id)).filter(
            Email.received_at >= now - timedelta(hours=24)
        ).scalar() or 0) + short['emails_24h'],
        'short_domain': short,
    }

_DOMAIN_RE = re.compile(
    r'^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$'
)

# Same ceiling as the single-domain endpoint; pasting more than this in one go
# is almost certainly a mistake (or a file that should be scripted).
_MAX_DOMAINS = 100
_MAX_BATCH_LINES = 500
# MX checks are one DNS round trip each, done in parallel; beyond this the
# response would be slow for no real benefit (per-domain re-check exists).
_MAX_BATCH_CHECKS = 40


def require_admin(
    authorization: Optional[str] = Header(None),
    x_api_key: Optional[str] = Header(None),
):
    """Validate full-access admin credentials.

    Accepted:
      - ``Authorization: Bearer <admin.token>``
      - ``Authorization: Bearer <global API key>`` (integration.api_key)
      - ``X-API-Key: <global API key>``

    Scoped project tokens (api_tokens) are deliberately rejected here: they
    only authorize mailbox creation on the public API.
    """
    admin_token = settings.ADMIN_TOKEN or ''
    global_key = settings.INTEGRATION_API_KEY or ''
    if not admin_token and not global_key:
        raise HTTPException(
            status_code=503,
            detail='Admin token not configured (set admin.token in config.yaml)',
        )

    def matches(supplied: str, expected: str) -> bool:
        return bool(
            supplied
            and expected
            and hmac.compare_digest(supplied.encode('utf-8'), expected.encode('utf-8'))
        )

    bearer = ''
    if authorization and authorization.startswith('Bearer '):
        bearer = authorization[len('Bearer '):]

    if (
        matches(bearer, admin_token)
        or matches(bearer, global_key)
        or matches((x_api_key or '').strip(), global_key)
    ):
        return

    raise HTTPException(status_code=401, detail='Unauthorized')


# Rate-limit the whole admin surface per IP to blunt brute-force attempts
# against the bearer token. 32-bit random tokens make brute force infeasible
# even at 30 req/min, while remaining generous for normal admin use.
admin_rate_limit = ip_rate_limit(limit=120, window_seconds=60, scope="admin", setting_name="RL_ADMIN")

router = APIRouter(
    prefix='/api/v1/admin',
    tags=['admin'],
    # Rate limiting must run before authentication: FastAPI stops at the first
    # dependency that raises, so the old order let invalid tokens bypass the
    # brute-force counter entirely.
    dependencies=[Depends(admin_rate_limit), Depends(require_admin)],
)


def _commit_config(new_config: dict) -> None:
    """Write config.yaml, reload settings, and roll back on failure."""
    previous = read_config()
    write_config(new_config)
    try:
        reload_settings()
    except Exception:
        # Roll back the file and settings so the service stays consistent
        try:
            write_config(previous)
            reload_settings()
        except Exception:
            pass
        raise HTTPException(status_code=500, detail='配置重载失败，已回滚到修改前的配置')


def _validate_domain_format(domain: str) -> str:
    """Normalise a configured domain entry.

    Accepts exact names ("example.com") and wildcard entries
    ("*.example.com"), which cover every sub-domain at creation time.
    """
    domain = (domain or '').strip().lower().rstrip('.')
    wildcard = domain.startswith('*.')
    body = domain[2:] if wildcard else domain
    if not body or len(domain) > 253 or not _DOMAIN_RE.match(body):
        raise HTTPException(status_code=400, detail=f'域名格式无效: {domain}')
    return ('*.' + body) if wildcard else body


def _entry_counts(db, entry: str) -> tuple:
    """Address/email counts for a configured entry (wildcard-aware).

    Cached like the dashboard tallies: a wildcard pattern matches most of the
    table, so counting it on every panel visit is a full scan for numbers
    nobody needs to the unit.
    """
    return _cached_stats('counts:' + entry, lambda: _count_entry(db, entry))


def _count_entry(db, entry: str) -> tuple:
    if entry.startswith('*.'):
        # domain_rev has a text_pattern_ops index; reversing the suffix lets a
        # wildcard count use a prefix scan instead of ILIKE '%.base'.
        prefix = entry[2:][::-1] + '.%'
        addresses = db.query(func.count(Address.id)).filter(
            Address.domain_rev.like(prefix)
        ).scalar() or 0
        emails = db.query(func.count(Email.id)).filter(
            Email.domain_rev.like(prefix)
        ).scalar() or 0
    else:
        addresses = db.query(func.count(Address.id)).filter(
            Address.domain == entry
        ).scalar() or 0
        emails = db.query(func.count(Email.id)).filter(
            Email.domain == entry
        ).scalar() or 0
    return addresses, emails


# ============================================================================
# Statistics
# ============================================================================

@router.get('/stats')
def get_stats(db: Session = Depends(get_db)):
    """System-wide statistics for the dashboard (tallies cached briefly)."""
    data = dict(_cached_stats('dashboard', lambda: _compute_dashboard_stats(db)))
    data['db_ok'] = check_db_connection()
    data['uptime_seconds'] = round(time.time() - _START_TIME, 1)
    return data


@router.get('/stats/overview')
def get_stats_overview(window: str = Query('7d'), db: Session = Depends(get_db)):
    """Windowed activity statistics for the dashboard.

    Creation and delivery numbers come from the daily counters
    (app.models.stats), because cleanup deletes the rows those counters
    describe - reading the live tables would silently lose history. Live
    counts still come from the tables: they describe the present.
    """
    if window not in stats.WINDOWS:
        raise HTTPException(
            status_code=400,
            detail=f"window must be one of {', '.join(sorted(stats.WINDOWS))}",
        )

    days = stats.WINDOWS[window]
    points = stats.series(db, days)
    bucket = stats.bucket_days_for(window)
    series = stats.group_series(points, bucket)

    def total(field: str) -> int:
        return sum(p[field] for p in points)

    created_temp = total('addresses_created')
    created_permanent = total('permanent_created')
    received = total('emails_received')
    received_permanent = total('permanent_emails_received')
    purged_addresses = total('addresses_deleted')
    purged_emails = total('emails_purged')
    bytes_received = total('bytes_received')

    span = len(points) or 1
    peak = max(points, key=lambda p: p['emails_received']) if points else None

    # The table-wide counts are cached for a few seconds (see the stats cache
    # above); the cheap per-request fields are refreshed every call.
    live = dict(_cached_stats('live', lambda: _compute_live_counts(db)))
    live.update({
        'domains': settings.DOMAINS,
        'disabled_domains': settings.DISABLED_DOMAINS,
        'private_domains': settings.PRIVATE_DOMAINS,
        'db_ok': check_db_connection(),
        'uptime_seconds': round(time.time() - _START_TIME, 1),
        'max_storage_mb': settings.MAX_STORAGE_MB,
    })

    return {
        'window': window,
        'days': days,
        'from': points[0]['day'] if points else None,
        'to': points[-1]['day'] if points else None,
        'series_bucket_days': bucket,
        'created': {
            'total': created_temp + created_permanent,
            'temporary': created_temp,
            'permanent': created_permanent,
        },
        'received': {
            'total': received,
            'permanent': received_permanent,
            'bytes': bytes_received,
        },
        'purged': {'addresses': purged_addresses, 'emails': purged_emails},
        'averages': {
            'created_per_day': round((created_temp + created_permanent) / span, 2),
            'received_per_day': round(received / span, 2),
        },
        'peak_day': ({
            'day': peak['day'],
            'received': peak['emails_received'],
        } if peak and peak['emails_received'] else None),
        'series': series,
        'live': live,
        'config': {
            'address_lifetime_hours': settings.ADDRESS_LIFETIME_HOURS,
            'cleanup_interval_hours': settings.CLEANUP_INTERVAL_HOURS,
            'permanent_email_retention_days': settings.PERMANENT_EMAIL_RETENTION_DAYS,
        },
    }


# ============================================================================
# Address management
# ============================================================================

@router.get('/addresses', response_model=AdminAddressList)
def list_addresses(
    page: int = Query(1, ge=1, le=100000),
    per_page: int = Query(20, ge=1, le=100),
    search: Optional[str] = Query(None),
    db: Session = Depends(get_db),
):
    """List all temporary addresses with per-address email counts."""
    query = db.query(Address)
    if search:
        query = query.filter(Address.email.ilike(f'%{escape_like(search)}%', escape='\\'))

    total = query.count()
    items = query.order_by(Address.created_at.desc()).offset((page - 1) * per_page).limit(per_page).all()

    ids = [a.id for a in items]

    email_counts = {}
    unread_counts = {}
    last_email = {}
    if ids:
        email_counts = dict(
            db.query(EmailRecipient.address_id, func.count(EmailRecipient.id))
            .filter(EmailRecipient.address_id.in_(ids))
            .group_by(EmailRecipient.address_id).all()
        )
        unread_counts = dict(
            db.query(EmailRecipient.address_id, func.count(EmailRecipient.id))
            .filter(EmailRecipient.address_id.in_(ids), EmailRecipient.is_read.is_(False))
            .group_by(EmailRecipient.address_id).all()
        )
        last_email = dict(
            db.query(EmailRecipient.address_id, func.max(Email.received_at))
            .join(Email, EmailRecipient.email_id == Email.id)
            .filter(EmailRecipient.address_id.in_(ids))
            .group_by(EmailRecipient.address_id).all()
        )

    result = [
        {
            'id': str(a.id),
            'email': a.email,
            'address_type': a.address_type,
            'created_at': a.created_at,
            'expires_at': a.expires_at,
            'is_expired': a.is_expired(),
            'email_count': email_counts.get(a.id, 0),
            'unread_count': unread_counts.get(a.id, 0),
            'last_email_at': last_email.get(a.id),
        }
        for a in items
    ]

    return {
        'items': result,
        'total': total,
        'page': page,
        'per_page': per_page,
        'has_next': page * per_page < total,
    }


@router.get('/addresses/{address_id}', response_model=AdminAddressDetail)
def get_address(address_id: UUID, db: Session = Depends(get_db)):
    """Get address details plus its emails."""
    address = db.query(Address).filter(Address.id == address_id).first()
    if not address:
        raise HTTPException(status_code=404, detail='地址不存在')

    emails = (
        db.query(Email)
        .join(EmailRecipient, EmailRecipient.email_id == Email.id)
        .filter(EmailRecipient.address_id == address_id)
        .options(
            load_only(
                Email.id, Email.subject, Email.from_address, Email.to_address,
                Email.received_at, Email.has_attachments, Email.size_bytes,
                Email.spf_result, Email.dmarc_result,
            )
        )
        .order_by(Email.received_at.desc())
        .all()
    )

    recipients = {}
    if emails:
        rows = (
            db.query(EmailRecipient.email_id, EmailRecipient.is_read)
            .filter(EmailRecipient.address_id == address_id, EmailRecipient.email_id.in_([e.id for e in emails]))
            .all()
        )
        for email_id, is_read in rows:
            recipients.setdefault(email_id, is_read)

    return {
        'id': str(address.id),
        'email': address.email,
        'address_type': address.address_type,
        'created_at': address.created_at,
        'expires_at': address.expires_at,
        'is_expired': address.is_expired(),
        'emails': [
            {
                'id': str(e.id),
                'subject': e.subject,
                'from_address': e.from_address,
                'to_address': e.to_address,
                'addresses': [address.email],
                'received_at': e.received_at,
                'is_read': recipients.get(e.id, False),
                'has_attachments': e.has_attachments,
                'size_bytes': e.size_bytes,
                'spf_result': e.spf_result,
                'dmarc_result': e.dmarc_result,
            }
            for e in emails
        ],
    }


@router.delete('/addresses/{address_id}')
def delete_address(address_id: UUID, db: Session = Depends(get_db)):
    """Delete an address and all of its emails."""
    address = db.query(Address).filter(Address.id == address_id).first()
    if not address:
        raise HTTPException(status_code=404, detail='地址不存在')

    email = address.email
    # ORM cascade deletes recipient rows; the database trigger then removes
    # orphaned emails (and their attachments) automatically.
    db.delete(address)
    db.commit()
    return {'deleted': True, 'email': email}


# ============================================================================
# Email management
# ============================================================================

def _email_summary(email: Email, recipients) -> dict:
    return {
        'id': str(email.id),
        'subject': email.subject,
        'from_address': email.from_address,
        'to_address': email.to_address,
        'addresses': [r.address.email for r in recipients if r.address],
        'received_at': email.received_at,
        'is_read': any(r.is_read for r in recipients),
        'has_attachments': email.has_attachments,
        'size_bytes': email.size_bytes,
        'spf_result': email.spf_result,
        'dmarc_result': email.dmarc_result,
    }


@router.get('/emails', response_model=AdminEmailList)
def list_emails(
    page: int = Query(1, ge=1, le=100000),
    per_page: int = Query(20, ge=1, le=100),
    search: Optional[str] = Query(None),
    db: Session = Depends(get_db),
):
    """List all received emails across every address."""
    query = db.query(Email)
    if search:
        pattern = f'%{escape_like(search)}%'
        query = query.filter(or_(
            Email.subject.ilike(pattern, escape='\\'),
            Email.from_address.ilike(pattern, escape='\\'),
            Email.to_address.ilike(pattern, escape='\\'),
        ))

    total = query.count()
    items = (
        query.order_by(Email.received_at.desc())
        .offset((page - 1) * per_page)
        .limit(per_page)
        .options(
            load_only(
                Email.id, Email.subject, Email.from_address, Email.to_address,
                Email.received_at, Email.has_attachments, Email.size_bytes,
                Email.spf_result, Email.dmarc_result,
            ),
            selectinload(Email.email_recipients).selectinload(EmailRecipient.address),
        )
        .all()
    )

    return {
        'items': [_email_summary(e, e.email_recipients) for e in items],
        'total': total,
        'page': page,
        'per_page': per_page,
        'has_next': page * per_page < total,
    }


@router.get('/emails/{email_id}', response_model=AdminEmailDetail)
def get_email(email_id: UUID, db: Session = Depends(get_db)):
    """Get full email details."""
    email = (
        db.query(Email)
        .filter(Email.id == email_id)
        .options(
            load_only(
                Email.id, Email.message_id, Email.subject, Email.from_address,
                Email.to_address, Email.raw_headers, Email.body_plain,
                Email.body_html, Email.size_bytes, Email.dkim_valid,
                Email.spf_result, Email.dmarc_result, Email.has_attachments,
                Email.received_at,
            ),
            selectinload(Email.email_recipients).selectinload(EmailRecipient.address),
        )
        .first()
    )
    if not email:
        raise HTTPException(status_code=404, detail='邮件不存在')

    attachment_rows = db.query(
        Attachment.id, Attachment.filename, Attachment.content_type, Attachment.size_bytes
    ).filter(Attachment.email_id == email.id).all()

    return {
        'id': str(email.id),
        'message_id': email.message_id,
        'subject': email.subject,
        'from_address': email.from_address,
        'to_address': email.to_address,
        'addresses': [r.address.email for r in email.email_recipients if r.address],
        'raw_headers': email.raw_headers,
        'body_plain': email.body_plain,
        'body_html': email.body_html,
        'size_bytes': email.size_bytes,
        'dkim_valid': email.dkim_valid,
        'spf_result': email.spf_result,
        'dmarc_result': email.dmarc_result,
        'has_attachments': email.has_attachments,
        'received_at': email.received_at,
        'is_read': any(r.is_read for r in email.email_recipients),
        'attachments': [
            {
                'id': str(a.id),
                'filename': a.filename,
                'content_type': a.content_type,
                'size_bytes': a.size_bytes,
            }
            for a in attachment_rows
        ],
    }


@router.delete('/emails/{email_id}')
def delete_email(email_id: UUID, db: Session = Depends(get_db)):
    """Delete an email (cascades to recipients and attachments)."""
    email = db.query(Email).filter(Email.id == email_id).first()
    if not email:
        raise HTTPException(status_code=404, detail='邮件不存在')

    db.delete(email)
    db.commit()
    return {'deleted': True, 'id': str(email_id)}


# ============================================================================
# Domain management (edits config.yaml and hot-reloads)
# ============================================================================

@router.get('/ping')
async def admin_ping():
    """Cheap credential check for the panel login (no database access)."""
    return {'ok': True}


@router.get('/load')
async def adaptive_load():
    """Current host CPU and the adaptive global admission policy."""
    return adaptive.gate.snapshot()


@router.get('/system')
def system_usage(db: Session = Depends(get_db)):
    """Host usage plus API/DB/application occupancy for the overview page."""
    return system_metrics.snapshot(db)


@router.get('/domains', response_model=AdminDomainList)
def list_domains(counts: bool = Query(True), db: Session = Depends(get_db)):
    """List configured domains with usage counts.

    The login/page shell can pass ``counts=false`` to skip the table-wide
    wildcard counts; the panel loads those separately so the page renders
    immediately.
    """
    disabled = set(settings.DISABLED_DOMAINS or [])
    private = set(settings.PRIVATE_DOMAINS or [])
    result = []
    for domain in settings.DOMAINS:
        if counts:
            addresses, emails = _entry_counts(db, domain)
        else:
            addresses, emails = 0, 0
        result.append({
            'domain': domain,
            'address_count': addresses,
            'email_count': emails,
            'enabled': domain not in disabled,
            'private': domain in private,
        })
    return {'domains': result}


@router.get('/domains/counts')
def list_domain_counts(db: Session = Depends(get_db)):
    """Usage counts split out from the domain list (slow on wildcard entries)."""
    counts = {}
    for domain in settings.DOMAINS:
        addresses, emails = _entry_counts(db, domain)
        counts[domain] = {'address_count': addresses, 'email_count': emails}
    return {'counts': counts}


def check_domain_mx(domain: str) -> dict:
    """Look the domain's MX records up and compare them with this server.

    Never raises: a DNS problem must not break domain management. The result is
    what the panel shows, so an operator who just added a domain immediately
    sees whether mail can actually reach this server.
    """
    expected = (settings.HOSTNAME or '').strip().lower().rstrip('.')
    source = None
    records = []
    error = None

    # A wildcard entry has no MX of its own: the record is attached to the
    # wildcard name and answers for sub-domains, so probe one.
    lookup = domain
    if domain.startswith('*.'):
        lookup = f'probe-{secrets.token_hex(3)}.{domain[2:]}'

    try:
        records = _mx_targets_via_system(lookup)
        source = 'system'
    except Exception as system_exc:
        try:
            records, source = _mx_targets_via_doh(lookup)
        except Exception as doh_exc:
            # Short, actionable message: the raw exception (a requests pool
            # traceback) is unreadable in the panel's table.
            error = 'DNS 查询失败：系统解析器与 DNS-over-HTTPS 均不可用'
            logger.warning(
                'MX lookup for %s failed - system resolver: %s; DoH: %s',
                domain, system_exc, doh_exc,
            )

    return {
        'domain': domain,
        'expected': expected,
        'records': records,
        'matches': bool(expected) and expected in records,
        'error': error,
        'source': source,
    }


# The container inherits the host's resolver, so the system path works wherever
# the host's DNS works. DNS-over-HTTPS is the fallback; dns.google is
# unreachable from mainland China, so the domestic resolvers come first.
_DOH_ENDPOINTS = (
    'https://dns.alidns.com/resolve',
    'https://doh.pub/dns-query',
    'https://dns.google/resolve',
)
_DNS_LOOKUP_TIMEOUT = 5

try:
    import dns.resolver as _dns_resolver
except ImportError:  # pragma: no cover - dnspython is a declared dependency
    _dns_resolver = None


def _mx_targets_via_system(domain: str) -> list:
    """MX exchange hosts from the system resolver (raises on transport errors)."""
    if _dns_resolver is None:
        raise RuntimeError('dnspython 不可用')
    try:
        answers = _dns_resolver.resolve(domain, 'MX', lifetime=_DNS_LOOKUP_TIMEOUT)
    except (_dns_resolver.NoAnswer, _dns_resolver.NXDOMAIN):
        # A real answer: the name exists without MX, or does not exist at all.
        return []
    return sorted({t for t in (str(r.exchange).rstrip('.').lower() for r in answers) if t})


def _mx_targets_via_doh(domain: str) -> tuple:
    """MX exchange hosts over DNS-over-HTTPS; returns (records, endpoint used)."""
    last_error = None
    for endpoint in _DOH_ENDPOINTS:
        try:
            response = requests.get(
                endpoint,
                params={'name': domain, 'type': 'MX'},
                headers={'Accept': 'application/dns-json'},
                timeout=_DNS_LOOKUP_TIMEOUT,
            )
            response.raise_for_status()
            payload = response.json()
        except Exception as exc:  # try the next endpoint
            last_error = exc
            continue

        records = set()
        for answer in payload.get('Answer') or []:
            if answer.get('type') == 15:  # MX
                parts = str(answer.get('data', '')).split()
                # A null MX (RFC 7505) is "0 .": a real answer meaning the
                # domain accepts no mail, not a record named "".
                target = parts[-1].rstrip('.').lower() if parts else ''
                if target:
                    records.add(target)
        return sorted(records), endpoint
    raise RuntimeError(f'所有 DNS-over-HTTPS 端点均不可用: {last_error}')


@router.get('/domains/check', response_model=DomainCheckResult)
def check_domain(domain: str = Query(..., min_length=3)):
    """Check whether a domain's MX records point at this server."""
    return check_domain_mx(_validate_domain_format(domain))


@router.post('/domains')
def add_domain(request: DomainAddRequest):
    """Add a domain.

    Takes effect for the API immediately and for the MX on the next incoming
    mail (the MX re-reads config.yaml before rejecting an unknown domain). The
    response carries an MX check so the operator learns right away if the DNS
    record is missing - mail would otherwise silently never arrive.
    """
    domain = _validate_domain_format(request.domain)

    with config_lock():
        config = read_config()
        domains = [d for d in (config.get('domains') or [])]
        if domain in domains:
            raise HTTPException(status_code=409, detail=f'域名已存在: {domain}')
        if len(domains) >= _MAX_DOMAINS:
            raise HTTPException(status_code=400, detail=f'域名数量已达上限 ({_MAX_DOMAINS})')

        config['domains'] = domains + [domain]
        # A domain that was disabled, removed and re-added starts enabled.
        config['disabled_domains'] = [d for d in (config.get('disabled_domains') or []) if d != domain]
        _commit_config(config)
    return {'added': domain, 'domains': settings.DOMAINS, 'check': check_domain_mx(domain)}


@router.post('/domains/batch', response_model=DomainBatchAddResponse)
def add_domains_batch(request: DomainBatchAddRequest):
    """Bulk-import domains, one per line.

    The whole batch is validated first and written in a single config update,
    so a typo half way down the list cannot leave the file half-applied. Lines
    that are already configured, malformed, or beyond the domain cap are
    reported back instead of failing the request - pasting a list that partly
    overlaps with what is already there is the normal case.
    """
    entries = _split_domain_lines(request.domains)
    if len(entries) > _MAX_BATCH_LINES:
        raise HTTPException(
            status_code=400,
            detail=f'一次最多导入 {_MAX_BATCH_LINES} 行（收到 {len(entries)} 行）',
        )

    with config_lock():
        config = read_config()
        domains = list(config.get('domains') or [])
        existing = set(domains)

        added: list = []
        skipped: list = []
        invalid: list = []
        limited: list = []
        seen: set = set()

        for raw, cleaned in entries:
            if cleaned in seen:
                continue
            seen.add(cleaned)
            entry_body = cleaned[2:] if cleaned.startswith('*.') else cleaned
            if not entry_body or len(cleaned) > 253 or not _DOMAIN_RE.match(entry_body):
                invalid.append(raw)
                continue
            if cleaned in existing:
                skipped.append(cleaned)
                continue
            if len(domains) + len(added) >= _MAX_DOMAINS:
                limited.append(cleaned)
                continue
            added.append(cleaned)

        if added:
            config['domains'] = domains + added
            config['disabled_domains'] = [d for d in (config.get('disabled_domains') or []) if d not in added]
            _commit_config(config)

    # MX checks are DNS round trips, so they run in parallel and only for the
    # first few new domains; the panel can re-check any domain individually.
    checks = []
    if request.check and added:
        from concurrent.futures import ThreadPoolExecutor

        with ThreadPoolExecutor(max_workers=8) as pool:
            checks = list(pool.map(check_domain_mx, added[:_MAX_BATCH_CHECKS]))

    return {
        'added': added,
        'skipped': skipped,
        'invalid': invalid,
        'limited': limited,
        'checks': checks,
        'domains': settings.DOMAINS if added else domains,
    }


def _split_domain_lines(value) -> list:
    """Split pasted text into (original, normalized) domain candidates.

    Accepts a list or a single blob, and is forgiving about what people paste:
    one domain per line, but also comma/space separated lists, "https://"
    prefixes, "*.domain.tld", a trailing dot, and "#" comment lines.
    """
    if isinstance(value, str):
        raw_lines = value.replace(',', '\n').splitlines()
    else:
        raw_lines = []
        for item in value or []:
            raw_lines.extend(str(item).replace(',', '\n').splitlines())

    entries = []
    for line in raw_lines:
        raw = line.strip()
        if not raw or raw.startswith('#'):
            continue
        cleaned = raw.lower()
        cleaned = re.sub(r'^[a-z]+://', '', cleaned)   # http://, https://
        cleaned = cleaned.split('/', 1)[0]             # drop any path
        cleaned = cleaned.split('@', 1)[-1]            # accept user@domain
        # A leading "*." is meaningful now (wildcard domain): keep it.
        wildcard = cleaned.startswith('*.')
        cleaned = cleaned.lstrip('*.')                 # stray stars/dots
        cleaned = cleaned.strip().strip('"\'').rstrip('.')
        if wildcard and cleaned:
            cleaned = '*.' + cleaned
        entries.append((raw, cleaned))
    return entries


@router.patch('/domains/{domain}')
def update_domain_state(domain: str, request: DomainToggleRequest):
    """Enable/disable a domain and/or mark it private.

    Disabling only blocks *new* addresses: anything already created keeps
    working (and keeps receiving mail) until it expires, so a domain can be
    retired without cutting off its existing users.

    A private domain is hidden from the public picker and accepts new
    temporary and permanent mailboxes only with a scoped API token.
    """
    domain = _validate_domain_format(domain)

    with config_lock():
        config = read_config()
        domains = [d for d in (config.get('domains') or [])]
        if domain not in domains:
            raise HTTPException(status_code=404, detail=f'域名不存在: {domain}')

        disabled = [d for d in (config.get('disabled_domains') or []) if d in domains]
        private = [d for d in (config.get('private_domains') or []) if d in domains]

        if request.enabled is not None:
            if request.enabled:
                disabled = [d for d in disabled if d != domain]
            elif domain not in disabled:
                disabled.append(domain)

        if request.private is not None:
            if request.private:
                if domain not in private:
                    private.append(domain)
            else:
                private = [d for d in private if d != domain]

        config['disabled_domains'] = disabled
        config['private_domains'] = private
        _commit_config(config)

    logger.info(
        'Domain %s state: enabled=%s private=%s',
        domain, domain not in disabled, domain in private,
    )
    # Report what was written rather than what settings currently holds: the
    # two only differ if the hot reload failed, and the caller needs the truth
    # about the file either way.
    return {
        'domain': domain,
        'enabled': domain not in disabled,
        'private': domain in private,
        'domains': config['domains'],
        'disabled_domains': disabled,
        'private_domains': private,
    }


@router.delete('/domains/{domain}', response_model=DomainRemoveResponse)
def remove_domain(domain: str, db: Session = Depends(get_db)):
    """Remove a domain. Existing addresses keep their emails but the MX
    server stops accepting new mail for the domain within 15s."""
    domain = domain.strip().lower()

    with config_lock():
        config = read_config()
        domains = [d for d in (config.get('domains') or [])]
        if domain not in domains:
            raise HTTPException(status_code=404, detail=f'域名不存在: {domain}')
        if len(domains) <= 1:
            raise HTTPException(status_code=400, detail='不能删除最后一个域名')

        config['domains'] = [d for d in domains if d != domain]
        config['disabled_domains'] = [d for d in (config.get('disabled_domains') or []) if d != domain]
        config['private_domains'] = [d for d in (config.get('private_domains') or []) if d != domain]
        _commit_config(config)

    affected = _entry_counts(db, domain)[0]
    return {
        'removed': domain,
        'affected_addresses': affected,
        'domains': settings.DOMAINS,
    }


# ============================================================================
# Configuration view / hot update
# ============================================================================

@router.get('/config', response_model=AdminConfigResponse)
def get_config():
    """Return the current configuration (secrets masked), and the value in
    force for every editable boolean the file does not set (defaults)."""
    config = read_config()
    return {
        'config': mask_config(config),
        'defaults': config_defaults(config),
        'config_path': settings.CONFIG_PATH,
    }


@router.put('/config', response_model=AdminConfigResponse)
def update_config(patch: dict):
    """Partially update whitelisted configuration keys and hot-reload.

    `restart_required` is set when the patch touched a value the running API
    only reads at startup (CORS, DB pool size, max message size): the change is
    saved, but the panel must tell the operator to restart the containers.
    """
    with config_lock():
        current = read_config()
        try:
            changed = apply_patch(current, patch)
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        _commit_config(current)
    try:
        write_web_config()
    except Exception:
        pass
    saved = read_config()
    return {
        'config': mask_config(saved),
        'defaults': config_defaults(saved),
        'config_path': settings.CONFIG_PATH,
        'restart_required': bool(changed & RESTART_REQUIRED_KEYS),
    }


# ============================================================================
# Manual cleanup
# ============================================================================

@router.post('/cleanup/run', response_model=CleanupResult)
def run_cleanup_now(db: Session = Depends(get_db)):
    """Run both cleanup jobs immediately: expired-address purge and the
    global storage cap (oldest emails first)."""
    storage_before = get_storage_usage_bytes(db)
    deleted_addresses = cleanup_expired_addresses()
    deleted_emails = enforce_storage_limit()
    retention_emails = cleanup_permanent_email_retention()
    storage_after = get_storage_usage_bytes(db)
    return {
        'deleted_addresses': deleted_addresses or 0,
        'deleted_emails': deleted_emails or 0,
        'retention_deleted_emails': retention_emails or 0,
        'storage_bytes_before': storage_before,
        'storage_bytes_after': storage_after,
    }


# ============================================================================
# TLS certificate management (Let's Encrypt via the certbot sidecar)
# ============================================================================

_CERTBOT_JOBS_DIR = os.getenv('CERTBOT_JOBS_DIR', '/certbot-data/jobs')


def _read_json(path: str) -> Optional[dict]:
    try:
        with open(path, 'r') as f:
            data = json.load(f)
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def _read_cert_info() -> dict:
    """Parse the TLS certificate file if present.

    Prefers the openssl CLI (stable interface) and falls back to CPython's
    private decoder, which is not guaranteed to survive a base-image upgrade.
    Any failure degrades to an empty dict instead of erroring the endpoint.
    """
    info: dict = {}
    if not os.path.exists(settings.TLS_CERT_FILE):
        return info

    try:
        out = subprocess.run(
            ['openssl', 'x509', '-in', settings.TLS_CERT_FILE, '-noout', '-enddate', '-issuer'],
            capture_output=True, text=True, timeout=5,
        )
        if out.returncode == 0:
            for line in out.stdout.splitlines():
                if line.startswith('notAfter='):
                    info['not_after'] = line.split('=', 1)[1].strip()
                elif line.startswith('issuer='):
                    match = re.search(r'O\s*=\s*([^,/]+)', line)
                    info['issuer'] = match.group(1).strip() if match else None
            if info:
                return info
    except Exception:
        pass

    try:
        decoded = ssl._ssl._test_decode_cert(settings.TLS_CERT_FILE)  # type: ignore[attr-defined]
        info['not_after'] = decoded.get('notAfter')
        issuer = decoded.get('issuer')
        if isinstance(issuer, (list, tuple)):
            for field, value in issuer:
                if field == 'organizationName':
                    info['issuer'] = value
                    break
        else:
            info['issuer'] = None
    except Exception:
        pass
    return info


@router.get('/tls/status', response_model=TlsStatus)
def tls_status():
    """Return TLS configuration and certificate status."""
    cert_info = _read_cert_info()
    job_path = os.path.join(_CERTBOT_JOBS_DIR, 'issue.json')
    return {
        'enabled': settings.TLS_ENABLED,
        'hostname': settings.HOSTNAME,
        'web_hostname': settings.WEB_HOSTNAME,
        'cert_exists': os.path.exists(settings.TLS_CERT_FILE),
        'not_after': cert_info.get('not_after'),
        'issuer': cert_info.get('issuer'),
        'cert_path': settings.TLS_CERT_FILE,
        'job_pending': os.path.exists(job_path),
        'job_result': _read_json(os.path.join(_CERTBOT_JOBS_DIR, 'result.json')),
        'last_renew': _read_json(os.path.join(_CERTBOT_JOBS_DIR, 'renew-result.json')),
    }


@router.post('/tls/issue')
def tls_issue(request: TlsIssueRequest):
    """Submit a certificate issuance job to the certbot sidecar.

    The certificate is issued for the configured mail server hostname plus
    the optional web panel hostname (SAN certificate, HTTP-01). Their A
    records must point to this server and port 80 must be publicly reachable.
    """
    # Both hostnames end up on the certbot command line, so they are checked
    # against the same strict DNS pattern used everywhere else (no spaces, no
    # leading dashes, no option-looking values).
    hostname = settings.HOSTNAME.strip().lower()
    if not hostname or not _DOMAIN_RE.match(hostname):
        raise HTTPException(status_code=400, detail='server.hostname 未配置有效的域名')

    domains = [hostname]
    web_hostname = settings.WEB_HOSTNAME.strip().lower()
    if web_hostname and web_hostname != hostname:
        if not _DOMAIN_RE.match(web_hostname):
            raise HTTPException(status_code=400, detail='web.hostname 格式无效')
        domains.append(web_hostname)

    job_path = os.path.join(_CERTBOT_JOBS_DIR, 'issue.json')
    if os.path.exists(job_path):
        raise HTTPException(status_code=409, detail='已有签发任务正在进行中，请稍候')

    os.makedirs(_CERTBOT_JOBS_DIR, exist_ok=True)
    job = {'id': str(int(time.time())), 'email': request.email, 'domains': domains}
    tmp = job_path + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(job, f)
    os.replace(tmp, job_path)
    return {'submitted': True, 'hostname': hostname, 'domains': domains}


# ============================================================================
# Permanent mailbox management
# ============================================================================

@router.get('/permanent-addresses/stats', response_model=AdminPermanentStats)
def permanent_stats(db: Session = Depends(get_db)):
    """Aggregate numbers for the permanent-mailbox page."""
    base = db.query(Address).filter(Address.address_type == 'permanent')
    total = base.count()

    rows = (
        db.query(
            func.count(EmailRecipient.id),
            func.count(func.distinct(EmailRecipient.address_id)),
            func.coalesce(func.sum(Email.size_bytes), 0),
        )
        .select_from(EmailRecipient)
        .join(Address, Address.id == EmailRecipient.address_id)
        .join(Email, Email.id == EmailRecipient.email_id)
        .filter(Address.address_type == 'permanent')
        .one()
    )
    total_emails, with_emails, size_bytes = int(rows[0] or 0), int(rows[1] or 0), int(rows[2] or 0)

    unread = (
        db.query(func.count(EmailRecipient.id))
        .join(Address, Address.id == EmailRecipient.address_id)
        .filter(Address.address_type == 'permanent', EmailRecipient.is_read.is_(False))
        .scalar()
        or 0
    )

    bounds = base.with_entities(func.min(Address.created_at), func.max(Address.created_at)).one()

    return {
        'total': total,
        'with_emails': with_emails,
        'total_emails': total_emails,
        'unread_emails': int(unread),
        'size_bytes': size_bytes,
        'retention_days': settings.PERMANENT_EMAIL_RETENTION_DAYS,
        'max_allowed': settings.MAX_PERMANENT_ADDRESSES,
        'oldest_created_at': bounds[0],
        'newest_created_at': bounds[1],
    }


@router.get('/permanent-addresses', response_model=AdminPermanentAddressList)
def list_permanent_addresses(
    page: int = Query(1, ge=1, le=100000),
    per_page: int = Query(20, ge=1, le=100),
    search: Optional[str] = Query(None),
    sort: str = Query('created', pattern='^(created|emails|email)$'),
    db: Session = Depends(get_db),
):
    """List permanent mailboxes with per-mailbox email counts and storage."""
    query = db.query(Address).filter(Address.address_type == 'permanent')
    if search:
        query = query.filter(Address.email.ilike(f'%{escape_like(search)}%', escape="\\"))

    total = query.count()

    counts_subq = (
        db.query(
            EmailRecipient.address_id.label('address_id'),
            func.count(EmailRecipient.id).label('email_count'),
            func.count(func.nullif(EmailRecipient.is_read, True)).label('unread_count'),
            func.coalesce(func.sum(Email.size_bytes), 0).label('size_bytes'),
            func.max(Email.received_at).label('last_email_at'),
        )
        .join(Email, Email.id == EmailRecipient.email_id)
        .group_by(EmailRecipient.address_id)
        .subquery()
    )

    rows = (
        db.query(
            Address,
            func.coalesce(counts_subq.c.email_count, 0),
            func.coalesce(counts_subq.c.unread_count, 0),
            func.coalesce(counts_subq.c.size_bytes, 0),
            counts_subq.c.last_email_at,
        )
        .outerjoin(counts_subq, counts_subq.c.address_id == Address.id)
        # Same filters as the count above: this query builds the rows, so it
        # needs them too (otherwise the page would list every address).
        .filter(Address.address_type == 'permanent')
    )
    if search:
        rows = rows.filter(Address.email.ilike(f'%{escape_like(search)}%', escape="\\"))

    if sort == 'emails':
        rows = rows.order_by(func.coalesce(counts_subq.c.email_count, 0).desc(), Address.created_at.desc())
    elif sort == 'email':
        rows = rows.order_by(Address.email.asc())
    else:
        rows = rows.order_by(Address.created_at.desc())

    items = rows.offset((page - 1) * per_page).limit(per_page).all()

    return {
        'items': [
            {
                'id': str(a.id),
                'email': a.email,
                'created_at': a.created_at,
                'email_count': int(email_count),
                'unread_count': int(unread_count),
                'size_bytes': int(size_bytes),
                'last_email_at': last_email_at,
            }
            for a, email_count, unread_count, size_bytes, last_email_at in items
        ],
        'total': total,
        'page': page,
        'per_page': per_page,
        'has_next': page * per_page < total,
    }


@router.post('/permanent-addresses', response_model=PermanentCreateResponse, status_code=201)
def create_permanent_address_admin(request: PermanentCreateRequest, db: Session = Depends(get_db)):
    """Create a permanent mailbox from the admin panel.

    Reuses the same validation as the public endpoint (reserved names, length
    bounds, configured domains, optional cap) and returns the access token,
    which is the only way to read the mailbox later - it is shown once here.
    """
    address = _create_permanent_address(
        PermanentAddressCreate(username=request.username, domain=request.domain),
        db,
        allow_private=True,
    )
    return {
        'id': address.id,
        'email': address.email,
        'token': address.token,
        'created_at': address.created_at,
    }


@router.post('/permanent-addresses/{address_id}/purge-emails', response_model=PermanentPurgeResponse)
def purge_permanent_emails(address_id: UUID, db: Session = Depends(get_db)):
    """Delete every email of one permanent mailbox, keeping the address itself."""
    address = db.query(Address).filter(
        Address.id == address_id, Address.address_type == 'permanent'
    ).first()
    if not address:
        raise HTTPException(status_code=404, detail='Permanent mailbox not found')

    deleted = (
        db.query(EmailRecipient)
        .filter(EmailRecipient.address_id == address.id)
        .delete(synchronize_session=False)
    )
    # Messages left without any recipient go away with their attachments.
    db.query(Email).filter(
        ~Email.email_recipients.any()
    ).delete(synchronize_session=False)
    db.commit()

    logger.info('Admin purged %d emails from permanent mailbox %s', deleted, address.email)
    return {'email': address.email, 'deleted_emails': int(deleted or 0)}


@router.post('/permanent-addresses/run-retention', response_model=PermanentPurgeResponse)
def run_permanent_retention():
    """Run the retention job immediately (emails older than the configured days)."""
    deleted = cleanup_permanent_email_retention()
    return {
        'email': '*',
        'deleted_emails': 0,
        'retention_deleted_emails': int(deleted or 0),
    }


# ============================================================================
# Global API key (full admin access + mailbox creation)
# ============================================================================

@router.get('/apikey/status')
def apikey_status():
    """Return whether the global API key is configured (masked)."""
    key = settings.INTEGRATION_API_KEY
    # Never echo any part of the live key: the panel only needs to know
    # whether one is configured (regenerate to obtain a new one).
    return {'configured': bool(key), 'masked': '****' if key else ''}


@router.post('/apikey/regenerate')
def apikey_regenerate():
    """Generate a new global API key and hot-reload the configuration.

    The key is returned only once - save it immediately.
    """
    new_key = secrets.token_urlsafe(24)
    with config_lock():
        config = read_config()
        config.setdefault('integration', {})['api_key'] = new_key
        _commit_config(config)
    return {'api_key': new_key}


# ============================================================================
# Scoped API tokens (one per project)
# ============================================================================

_MAX_API_TOKENS = 100


def _token_summary(row: ApiToken) -> dict:
    return {
        'id': row.id,
        'name': row.name,
        'prefix': row.token_prefix,
        'scopes': list(row.scopes or []),
        'enabled': bool(row.enabled),
        'created_at': row.created_at,
        'last_used_at': row.last_used_at,
    }


@router.get('/tokens', response_model=ApiTokenList)
def list_api_tokens(db: Session = Depends(get_db)):
    """List scoped tokens. Plaintext values and hashes are never returned."""
    rows = db.query(ApiToken).order_by(ApiToken.created_at.desc()).all()
    return {
        'tokens': [_token_summary(row) for row in rows],
        'legacy_configured': bool(settings.INTEGRATION_API_KEY),
    }


@router.post('/tokens', response_model=ApiTokenCreated, status_code=201)
def create_api_token(request: ApiTokenCreateRequest, db: Session = Depends(get_db)):
    """Create a token for one project. The plaintext is returned exactly once."""
    name = (request.name or '').strip()
    if not name or len(name) > 100:
        raise HTTPException(status_code=400, detail='令牌名称需为 1-100 个字符')

    unknown = [s for s in (request.scopes or []) if s not in ALL_SCOPES]
    if unknown:
        raise HTTPException(status_code=400, detail=f'未知的权限: {", ".join(unknown)}')
    scopes = normalize_scopes(request.scopes)
    if not scopes:
        raise HTTPException(status_code=400, detail='至少需要选择一个权限')

    if db.query(ApiToken).count() >= _MAX_API_TOKENS:
        raise HTTPException(status_code=400, detail=f'令牌数量已达上限 ({_MAX_API_TOKENS})')

    token = generate_api_token()
    row = ApiToken(
        name=name,
        token_hash=hash_token(token),
        token_prefix=token_prefix(token),
        scopes=scopes,
        enabled=True,
    )
    db.add(row)
    db.commit()
    db.refresh(row)

    logger.info('Created API token %s (%s) scopes=%s', row.id, name, scopes)
    return {**_token_summary(row), 'token': token}


@router.patch('/tokens/{token_id}', response_model=ApiTokenSummary)
def update_api_token(
    token_id: UUID,
    request: ApiTokenUpdateRequest,
    db: Session = Depends(get_db),
):
    """Rename, re-scope, enable or disable a token."""
    if request.name is None and request.scopes is None and request.enabled is None:
        raise HTTPException(status_code=400, detail='没有需要更新的字段')

    row = db.query(ApiToken).filter(ApiToken.id == token_id).first()
    if row is None:
        raise HTTPException(status_code=404, detail='令牌不存在')

    if request.name is not None:
        name = (request.name or '').strip()
        if not name or len(name) > 100:
            raise HTTPException(status_code=400, detail='令牌名称需为 1-100 个字符')
        row.name = name

    if request.scopes is not None:
        unknown = [s for s in request.scopes if s not in ALL_SCOPES]
        if unknown:
            raise HTTPException(status_code=400, detail=f'未知的权限: {", ".join(unknown)}')
        scopes = normalize_scopes(request.scopes)
        if not scopes:
            raise HTTPException(status_code=400, detail='至少需要选择一个权限')
        row.scopes = scopes

    if request.enabled is not None:
        row.enabled = request.enabled

    db.commit()
    db.refresh(row)
    logger.info('Updated API token %s: enabled=%s scopes=%s', row.id, row.enabled, row.scopes)
    return _token_summary(row)


@router.delete('/tokens/{token_id}', status_code=204)
def delete_api_token(token_id: UUID, db: Session = Depends(get_db)):
    """Revoke and delete a token. Requests using it start failing immediately."""
    row = db.query(ApiToken).filter(ApiToken.id == token_id).first()
    if row is None:
        raise HTTPException(status_code=404, detail='令牌不存在')
    db.delete(row)
    db.commit()
    logger.info('Deleted API token %s (%s)', token_id, row.name)
    return None
