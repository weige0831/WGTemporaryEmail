"""Admin API of the short-domain module, under /api/v1/admin/short.

Guarded exactly like the regular admin router: the per-IP limit runs before
the admin token check. It only touches the module's own tables.
"""

from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app.database import get_db
from app.routers.admin import admin_rate_limit, require_admin
from app.schemas import (
    ShortCleanupResult,
    ShortDomainAddRequest,
    ShortDomainAddResult,
    ShortDomainBatchRequest,
    ShortDomainBatchResult,
    ShortDomainCheckRequest,
    ShortDomainIdsResponse,
    ShortDomainListResponse,
    ShortDomainResult,
    ShortDomainToggleRequest,
    ShortMailboxDetail,
    ShortMailboxListResponse,
    ShortStatsResponse,
)
from app.short import domains, mailboxes, worker
from app.short.common import STATUSES, ensure_ready, lifetime_hours, mx_check_minutes, mx_gone_disable_after


def _ready(db: Session = Depends(get_db)) -> None:
    """Every endpoint needs the module's tables; say which migration is
    missing instead of answering with a bare 500."""
    ensure_ready(db)


router = APIRouter(
    prefix='/api/v1/admin/short',
    tags=['admin-short'],
    dependencies=[Depends(admin_rate_limit), Depends(require_admin), Depends(_ready)],
)


@router.get('/stats', response_model=ShortStatsResponse)
def short_stats(db: Session = Depends(get_db)):
    """Totals for the module's page."""
    return ShortStatsResponse(
        **domains.stats(db),
        address_lifetime_hours=lifetime_hours(),
        mx_check_minutes=mx_check_minutes(),
        mx_gone_disable_after=mx_gone_disable_after(),
    )


@router.get('/domains', response_model=ShortDomainListResponse)
def list_short_domains(
    page: int = Query(1, ge=1, le=100000),
    per_page: int = Query(20, ge=1, le=100),
    search: Optional[str] = Query(None, description="Part of the domain name"),
    status: Optional[str] = Query(None, description="ready | pending | mx_failed | disabled"),
    category: Optional[str] = Query(None, description="Name of a category of shortmail.categories"),
    uncategorized: bool = Query(False, description="Only domains that belong to no category"),
    exact: bool = Query(False, description="search is the whole domain name, not a part of it"),
    suffix: Optional[str] = Query(None, description="Domains whose name ends with this suffix"),
    retired: Optional[bool] = Query(None, description="Only the domains the check disabled for good (true), or the others (false)"),
    db: Session = Depends(get_db),
):
    """One page of the domain pool, counted and filtered in the database."""
    if status is not None and status not in STATUSES:
        raise HTTPException(status_code=422, detail=f'status must be one of {", ".join(STATUSES)}')
    return domains.list_domains(
        db, page=page, per_page=per_page, search=search, status=status,
        category=category, uncategorized=uncategorized, exact=exact, suffix=suffix, retired=retired,
    )


@router.get('/domains/ids', response_model=ShortDomainIdsResponse)
def list_short_domain_ids(
    search: Optional[str] = Query(None, description="Part of the domain name"),
    status: Optional[str] = Query(None, description="ready | pending | mx_failed | disabled"),
    category: Optional[str] = Query(None, description="Name of a category of shortmail.categories"),
    uncategorized: bool = Query(False, description="Only domains that belong to no category"),
    exact: bool = Query(False, description="search is the whole domain name, not a part of it"),
    suffix: Optional[str] = Query(None, description="Domains whose name ends with this suffix"),
    retired: Optional[bool] = Query(None, description="Only the domains the check disabled for good (true), or the others (false)"),
    db: Session = Depends(get_db),
):
    """The ids of every domain the list's filters select (for a selection
    that spans pages; the batch actions take ids)."""
    if status is not None and status not in STATUSES:
        raise HTTPException(status_code=422, detail=f'status must be one of {", ".join(STATUSES)}')
    return domains.list_domain_ids(
        db, search=search, status=status,
        category=category, uncategorized=uncategorized, exact=exact, suffix=suffix, retired=retired,
    )


@router.post('/domains', response_model=ShortDomainAddResult)
def add_short_domains(request: ShortDomainAddRequest, db: Session = Depends(get_db)):
    """Add domains in bulk (up to 5000 per request).

    Existing names are skipped. New domains are checked by the background
    worker within seconds and enter the queue once their MX points here.
    """
    return domains.add_domains(db, request.domains)


@router.patch('/domains/{domain_id}', response_model=ShortDomainResult)
def toggle_short_domain(domain_id: int, request: ShortDomainToggleRequest, db: Session = Depends(get_db)):
    """The operator's switch. Switching a domain on re-checks its MX first; one
    the operator switched off is never switched back on by the check."""
    return domains.to_result(domains.set_enabled(db, domain_id, request.enabled))


@router.post('/domains/check')
def check_short_domains(request: Optional[ShortDomainCheckRequest] = None, db: Session = Depends(get_db)):
    """Re-check domains now (every domain the check looks after when no id is
    given, including those it switched off)."""
    ids = request.ids if request is not None else None
    return {'scheduled': domains.schedule_check(db, ids)}


@router.post('/domains/batch', response_model=ShortDomainBatchResult)
def batch_short_domains(request: ShortDomainBatchRequest, db: Session = Depends(get_db)):
    """Enable, disable, re-check or delete several domains at once."""
    ids, mailboxes_removed = request.ids, 0
    if request.action == 'check':
        affected = domains.schedule_check(db, ids)
    elif request.action == 'delete':
        affected, mailboxes_removed = domains.delete_domains(db, ids)
    else:
        affected = domains.set_many_enabled(db, ids, request.action == 'enable')
    return ShortDomainBatchResult(
        action=request.action, affected=affected, affected_mailboxes=mailboxes_removed,
    )


@router.delete('/domains/{domain_id}')
def delete_short_domain(domain_id: int, db: Session = Depends(get_db)):
    """Remove a domain together with the mailboxes and mail created on it."""
    domains.get_domain(db, domain_id)
    removed, mailboxes_removed = domains.delete_domains(db, [domain_id])
    return {'removed': bool(removed), 'affected_mailboxes': mailboxes_removed}


@router.post('/cleanup', response_model=ShortCleanupResult)
def run_short_cleanup(db: Session = Depends(get_db)):
    """Run the module's cleanup now instead of waiting for its schedule."""
    deleted = worker.cleanup_expired(db)
    trimmed = worker.enforce_storage_limit(db)
    return ShortCleanupResult(mailboxes_deleted=deleted, emails_deleted_over_storage=trimmed)


@router.get('/addresses', response_model=ShortMailboxListResponse)
def list_short_mailboxes(
    page: int = Query(1, ge=1, le=100000),
    per_page: int = Query(20, ge=1, le=100),
    search: Optional[str] = Query(None, description="Part of the address or domain"),
    db: Session = Depends(get_db),
):
    """Find a mailbox by address or domain (to see whether it received)."""
    return mailboxes.admin_list_mailboxes(db, page=page, per_page=per_page, search=search)


@router.get('/addresses/{mailbox_id}', response_model=ShortMailboxDetail)
def get_short_mailbox(mailbox_id: UUID, db: Session = Depends(get_db)):
    """A mailbox with its latest emails."""
    return mailboxes.admin_mailbox_detail(db, mailbox_id)


@router.delete('/addresses/{mailbox_id}', status_code=204)
def delete_short_mailbox_by_id(mailbox_id: UUID, db: Session = Depends(get_db)):
    mailboxes.admin_delete_mailbox(db, mailbox_id)
