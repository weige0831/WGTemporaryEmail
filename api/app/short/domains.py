"""Domain pool of the short-domain module: add, list, switch, check, delete.

Domains live in ``short_domains`` and have nothing to do with the ``domains``
list in config.yaml: they are never offered by GET /api/v1/domains and cannot
be used for a regular temp/permanent mailbox.
"""

import logging
import re
from datetime import datetime, timedelta
from typing import Iterable, List, Optional

from fastapi import HTTPException
from sqlalchemy import and_, func, insert, or_, select
from sqlalchemy.exc import IntegrityError

from app.models import ShortAddress, ShortAttachment, ShortDomain, ShortEmail
from app.schemas.short import MAX_DOMAINS_PER_REQUEST, MAX_INVALID_ECHO
from app.short import categories, queue
from app.short.common import (
    STATUS_DISABLED,
    STATUS_MX_FAILED,
    STATUS_PENDING,
    STATUS_READY,
    takes_per_minute,
)
from app.utils import escape_like, valid_domain_syntax

logger = logging.getLogger(__name__)

# Cap on the pool size, so a leaked token cannot insert domains forever.
# The module is built for a pool of this size (1.6.29): the MX check works
# through it in slices, and everything else is an index look-up.
MAX_TOTAL_DOMAINS = 500000
# IN (...) lists are sent in slices: SQLite's variable limit is small.
_CHUNK = 500

_SPLIT = re.compile(r'[\s,;]+')

# Top-level endings that are reserved for uses other than names on the public
# internet, or were never delegated: mDNS and infrastructure names, and names
# of private networks. (Those of RFC 6761 - test, example, invalid - are left
# alone: they are what test suites are written with.)
NOT_PUBLIC_ENDINGS = frozenset((
    'local', 'localhost', 'localdomain', 'internal', 'intranet', 'lan', 'home', 'corp',
    'svc', 'cluster', 'onion', 'arpa',
))


def normalize_domain(raw: str) -> Optional[str]:
    """Canonical form of a domain name, or None when it cannot be one.

    Exact names only: no wildcards (the module never serves a pattern), no
    single labels and no IP addresses.
    """
    domain = (raw or '').strip().lower().rstrip('.')
    if not valid_domain_syntax(domain):
        return None
    labels = domain.split('.')
    if (
        len(labels) < 2
        or len(labels[-1]) < 2
        or labels[-1].isdigit()
        # An ending that names no host on the public internet: the pool is
        # made of names other servers resolve, and one of these is resolved
        # only inside a network.
        or labels[-1] in NOT_PUBLIC_ENDINGS
    ):
        return None
    return domain


def _existing(db, names: List[str]) -> set:
    found = set()
    for start in range(0, len(names), _CHUNK):
        chunk = names[start:start + _CHUNK]
        found.update(
            row[0] for row in db.query(ShortDomain.domain).filter(ShortDomain.domain.in_(chunk)).all()
        )
    return found


def add_domains(db, entries: Iterable[str]) -> dict:
    """Add domains to the pool. Existing names are skipped and counted.

    New domains are not ready yet: they wait for their first MX check, which
    the background worker starts within seconds.

    Each domain is stored with the category and suffix it is filed under, the
    same ones the lists and the stats read.
    """
    cats = categories.categories()
    categories.ensure_filed(db, cats)
    seen, candidates, invalid = set(), [], []
    duplicates = 0
    # The request limit is on names, not on list items: an item may hold a
    # pasted line of any length, which would put the whole limit in one entry.
    names = 0
    for entry in entries:
        # An entry may itself be a pasted line holding several names.
        for name in _SPLIT.split(str(entry or '')):
            if not name:
                continue
            names += 1
            if names > MAX_DOMAINS_PER_REQUEST:
                raise HTTPException(
                    status_code=422,
                    detail=f'{MAX_DOMAINS_PER_REQUEST} domain names at most in one request; '
                           'send the rest in another',
                )
            domain = normalize_domain(name)
            if domain is None:
                invalid.append({'domain': name[:253], 'reason': 'not a valid domain name'})
            elif domain in seen:
                duplicates += 1
            else:
                seen.add(domain)
                candidates.append(domain)

    pending, added, limited = candidates, [], 0
    for _ in range(3):
        existing = _existing(db, pending)
        pending = [domain for domain in pending if domain not in existing]
        duplicates += len(existing)
        if not pending:
            break
        total = db.query(func.count(ShortDomain.id)).scalar() or 0
        room = max(0, MAX_TOTAL_DOMAINS - total)
        limited = max(0, len(pending) - room)
        pending = pending[:room]
        if not pending:
            break
        now = datetime.utcnow()
        try:
            db.execute(
                insert(ShortDomain),
                [
                    # last_taken_at starts the least-recently-taken order.
                    {
                        'domain': domain, 'created_at': now, 'last_taken_at': now, 'next_check_at': now,
                        'category': categories.filing_of(domain, cats)[0],
                        'suffix': categories.filing_of(domain, cats)[1],
                    }
                    for domain in pending
                ],
            )
            db.commit()
            added = pending
            break
        except IntegrityError:
            # Another request inserted one of these names first: go around
            # again, the lookup now sees them as existing.
            db.rollback()
    else:
        db.rollback()
        raise HTTPException(status_code=503, detail='Could not add the domains, please retry')

    if added:
        logger.info('Short-domain pool: %d domain(s) added', len(added))
    queue.forget_refusal()
    return {
        'added': len(added),
        'duplicates': duplicates,
        'limited': limited,
        'invalid': invalid[:MAX_INVALID_ECHO],
        'invalid_count': len(invalid),
    }


def to_result(row: ShortDomain, cats: Optional[List[dict]] = None) -> dict:
    minute = queue.current_minute()
    return {
        'id': row.id,
        'domain': row.domain,
        # Filed under the list in effect before the list was read.
        'category': row.category or None,
        'enabled': bool(row.enabled),
        'auto_disabled': bool(row.auto_disabled),
        'mx_ok': bool(row.mx_ok),
        'status': row.status(),
        'mx_records': row.mx_records or '',
        'check_error': row.check_error or '',
        'checked_at': row.checked_at,
        'next_check_at': row.next_check_at,
        # How many checks in a row found no MX record (or no such domain),
        # and when that made the check disable the domain for good.
        'gone_streak': row.gone_streak or 0,
        'retired_at': row.retired_at,
        'take_count': row.take_count if row.take_minute == minute else 0,
        'taken_total': row.taken_total or 0,
        'created_at': row.created_at,
    }


def _status_filters(status: Optional[str]) -> list:
    """The rows of one status, as ``ShortDomain.status()`` works it out."""
    on = ShortDomain.enabled.is_(True)
    by_check = ShortDomain.auto_disabled.is_(True)
    unchecked = ShortDomain.checked_at.is_(None)
    answered = ShortDomain.checked_at.isnot(None)
    if status == STATUS_READY:
        return [on, ShortDomain.mx_ok.is_(True)]
    if status == STATUS_PENDING:
        return [on, ShortDomain.mx_ok.is_(False), unchecked]
    if status == STATUS_MX_FAILED:
        # Switched off by the check, or still switched on with a failed check
        # behind it (how it looked before the check worked the switch).
        return [or_(by_check, and_(on, ShortDomain.mx_ok.is_(False), answered))]
    if status == STATUS_DISABLED:
        # Switched off by the operator - or for good by the check, which from
        # then on is the same thing (retired_at tells the two apart).
        return [ShortDomain.enabled.is_(False), by_check.is_(False)]
    return []


def _list_filters(status, search, category, uncategorized, exact, suffix, retired, cats) -> list:
    """What the list (and the ids of it) select: the status, the search text,
    the filing and whether the check disabled the domain for good."""
    filters = _status_filters(status)
    if retired is not None:
        filters.append(
            ShortDomain.retired_at.isnot(None) if retired else ShortDomain.retired_at.is_(None)
        )
    if search:
        # Names are stored in lower case, so the term is lowered and matched
        # with LIKE, which is about twice as fast as ILIKE on a large pool.
        term = search.strip().lower()
        filters.append(
            ShortDomain.domain == term if exact
            else ShortDomain.domain.like(f'%{escape_like(term)}%', escape='\\')
        )
    filters += categories.filters(category, uncategorized, suffix, cats)
    return filters


def list_domains(
    db, page: int = 1, per_page: int = 20, search: Optional[str] = None, status: Optional[str] = None,
    category: Optional[str] = None, uncategorized: bool = False, exact: bool = False,
    suffix: Optional[str] = None, retired: Optional[bool] = None,
) -> dict:
    """One page of the pool; the count and the rows come from the database, so
    the pool is never loaded as a whole, however large.

    ``exact`` narrows ``search`` to the one domain of that name; ``category``
    to the domains the module files under that name, ``uncategorized`` to
    those in no category, ``suffix`` to those whose name ends with it;
    ``retired`` to the domains the check disabled for good, or to the others.
    """
    cats = categories.categories()
    categories.ensure_filed(db, cats)
    filters = _list_filters(status, search, category, uncategorized, exact, suffix, retired, cats)
    total = db.query(func.count(ShortDomain.id)).select_from(ShortDomain).filter(*filters).scalar() or 0
    rows = (
        db.query(ShortDomain)
        .filter(*filters)
        .order_by(ShortDomain.domain.asc())
        .offset((page - 1) * per_page)
        .limit(per_page)
        .all()
    )
    return {
        'items': [to_result(row, cats) for row in rows],
        'total': total,
        'page': page,
        'per_page': per_page,
        'has_next': page * per_page < total,
    }


# The ids of one selection: the whole pool (at most MAX_TOTAL_DOMAINS, which
# is what one filter can select), so that "every domain that matches" is
# always one answer. The bound keeps the answer from being made arbitrarily
# large by hand.
MAX_IDS = MAX_TOTAL_DOMAINS


def list_domain_ids(
    db, search: Optional[str] = None, status: Optional[str] = None,
    category: Optional[str] = None, uncategorized: bool = False, exact: bool = False,
    suffix: Optional[str] = None, retired: Optional[bool] = None,
) -> dict:
    """The ids of every domain the list's filters select, and how many there
    are: for a selection that spans pages, whose batch actions take ids.

    At most MAX_IDS ids come back (the whole pool), in the order of the
    list; ``total`` says how many the filters select.
    """
    cats = categories.categories()
    categories.ensure_filed(db, cats)
    filters = _list_filters(status, search, category, uncategorized, exact, suffix, retired, cats)
    total = db.query(func.count(ShortDomain.id)).select_from(ShortDomain).filter(*filters).scalar() or 0
    ids = [
        row[0] for row in db.query(ShortDomain.id).filter(*filters)
        .order_by(ShortDomain.domain.asc(), ShortDomain.id.asc()).limit(MAX_IDS).all()
    ]
    return {'ids': ids, 'total': total}


def get_domain(db, domain_id: int) -> ShortDomain:
    row = db.query(ShortDomain).filter(ShortDomain.id == domain_id).first()
    if row is None:
        raise HTTPException(status_code=404, detail='Domain not found')
    return row


def get_domain_by_name(db, domain: str) -> ShortDomain:
    name = normalize_domain(domain)
    row = db.query(ShortDomain).filter(ShortDomain.domain == name).first() if name else None
    if row is None:
        raise HTTPException(status_code=404, detail='Domain not found')
    return row


def set_enabled(db, domain_id: int, enabled: bool) -> ShortDomain:
    """The operator's switch. Switching a domain on sends it back through the
    MX check first: a switched-off domain is not checked, so its MX may have
    changed while it was off."""
    row = get_domain(db, domain_id)
    set_many_enabled(db, [row.id], enabled)
    db.refresh(row)
    return row


def set_many_enabled(db, domain_ids: List[int], enabled: bool) -> int:
    """The operator's decision is final: the mark of the automatic check goes
    with it, so a domain switched off here stays off until it is switched on
    here again. One switched on here starts over: neither a count of checks
    that found it gone nor the time the check disabled it for good means
    anything once the operator has decided."""
    values = {'enabled': enabled, 'auto_disabled': False}
    if enabled:
        values.update(
            mx_ok=False, checked_at=None, check_error='', next_check_at=datetime.utcnow(),
            gone_streak=0, retired_at=None,
        )
    count = (
        db.query(ShortDomain)
        .filter(ShortDomain.id.in_(domain_ids))
        .update(values, synchronize_session=False)
    )
    db.commit()
    queue.forget_refusal()
    return count


def schedule_check(db, domain_ids: Optional[List[int]] = None) -> int:
    """Ask the background worker to re-check domains now: every domain the
    check looks after when no id is given. One the operator switched off is
    never checked."""
    query = db.query(ShortDomain).filter(
        or_(ShortDomain.enabled.is_(True), ShortDomain.auto_disabled.is_(True)))
    if domain_ids:
        query = query.filter(ShortDomain.id.in_(domain_ids))
    count = query.update({'next_check_at': datetime.utcnow()}, synchronize_session=False)
    db.commit()
    return count


def delete_mailboxes(db, address_ids) -> int:
    """Delete the mailboxes selected by `address_ids` (a list or a subquery)
    together with their mail. Returns how many mailboxes went."""
    return delete_mailboxes_counted(db, address_ids)[0]


def delete_mailboxes_counted(db, address_ids) -> tuple:
    """The same, returning (mailboxes, mails) for the daily statistics."""
    email_ids = select_email_ids(address_ids)
    db.query(ShortAttachment).filter(
        ShortAttachment.email_id.in_(email_ids)
    ).delete(synchronize_session=False)
    mails = db.query(ShortEmail).filter(
        ShortEmail.id.in_(email_ids)
    ).delete(synchronize_session=False)
    mailboxes = db.query(ShortAddress).filter(ShortAddress.id.in_(address_ids)).delete(synchronize_session=False)
    return mailboxes, mails


def select_email_ids(address_ids):
    return select(ShortEmail.id).where(ShortEmail.address_id.in_(address_ids))


def delete_domains(db, domain_ids: List[int]) -> tuple:
    """Remove domains and everything created on them. Returns (domains, mailboxes)."""
    domain_ids = [
        row[0] for row in db.query(ShortDomain.id).filter(ShortDomain.id.in_(domain_ids)).all()
    ]
    if not domain_ids:
        return 0, 0

    address_ids = select(ShortAddress.id).where(ShortAddress.domain_id.in_(domain_ids))
    mailboxes = db.query(func.count()).select_from(address_ids.subquery()).scalar() or 0
    delete_mailboxes(db, address_ids)
    domains = db.query(ShortDomain).filter(ShortDomain.id.in_(domain_ids)).delete(synchronize_session=False)
    db.commit()
    queue.forget_refusal()
    return domains, mailboxes


def stats(db) -> dict:
    """Totals for the module's page. Counted on request, in one pass over the
    domains: the four states are counted together, one scan however many
    there are; the mailbox tables have an index for the range."""
    minute = queue.current_minute()
    limit = takes_per_minute()
    on = ShortDomain.enabled.is_(True)
    ok = ShortDomain.mx_ok.is_(True)
    by_check = ShortDomain.auto_disabled.is_(True)
    unchecked = ShortDomain.checked_at.is_(None)
    answered = ShortDomain.checked_at.isnot(None)

    # Switched off by the check, or still switched on with a failed check
    # behind it: both mean "the MX does not point here".
    failed_rows = or_(by_check, and_(on, ShortDomain.mx_ok.is_(False), answered))
    # What the operator switched off, and what the check switched off for good
    # (retired_at): from then on the same thing.
    disabled_rows = (ShortDomain.enabled.is_(False), by_check.is_(False))
    retired = ShortDomain.retired_at.isnot(None)
    ready, pending, failed, disabled, disabled_by_check = db.execute(select(
        func.count().filter(on, ok),
        func.count().filter(on, ShortDomain.mx_ok.is_(False), unchecked),
        func.count().filter(failed_rows),
        func.count().filter(*disabled_rows),
        func.count().filter(*disabled_rows, retired),
    )).one()

    now = datetime.utcnow()
    return {
        'domains_total': ready + pending + failed + disabled,
        'domains_ready': ready,
        'domains_pending': pending,
        'domains_mx_failed': failed,
        'domains_disabled': disabled,
        # Of the disabled ones: those the check switched off for good.
        'domains_retired': disabled_by_check,
        'takes_limit': limit,
        'takes_capacity': ready * limit,
        'takes_used': db.query(func.coalesce(func.sum(ShortDomain.take_count), 0))
        .select_from(ShortDomain)
        .filter(on, ok, ShortDomain.take_minute == minute)
        .scalar() or 0,
        'mailboxes_active': db.query(func.count(ShortAddress.id))
        .filter(ShortAddress.expires_at > now)
        .scalar() or 0,
        'emails_last_hour': db.query(func.count(ShortEmail.id))
        .filter(ShortEmail.received_at > now - timedelta(hours=1))
        .scalar() or 0,
        # 'categories' and 'uncategorized': the pool by category.
        **categories.stats(db),
    }
