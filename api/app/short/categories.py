"""Categories of the domain pool.

A category has a name and a list of domain suffixes. A domain whose name ends
with one of them, on a dot boundary (or is the suffix itself), belongs to the
first such category, and to none when no suffix matches; nothing is stored per
domain. Matching the ending only keeps a name that happens to contain the
letters of a suffix elsewhere (``status.circle`` for ``us.ci``) out.

The list is the ``categories`` key of the ``shortmail`` section of config.yaml,
so an edit applies at once and the module needs no migration for it.
"""

import logging
import re
import threading
import time
from typing import List, Optional, Tuple

from fastapi import HTTPException
from sqlalchemy import and_, case, func, not_, or_, select, true
from sqlalchemy.sql import Select

from app.config import DEFAULT_SHORT_CATEGORIES, settings
from app.models import ShortDomain
from app.utils import escape_like

logger = logging.getLogger(__name__)

# Bounds of one category list.
MAX_CATEGORIES = 50
MAX_NAME_LENGTH = 40
MAX_SUFFIXES = 100
MAX_SUFFIX_LENGTH = 63

# A suffix is the ending of domain names, so it is written like one: letters,
# digits, dots and hyphens, with at least one letter or digit.
_SUFFIX_RE = re.compile(r'^(?=.*[a-z0-9])[a-z0-9.-]+$')

# A malformed setting is reported once, not on every request that reads it.
_warned = {'malformed': False}


def normalize_suffix(value) -> Optional[str]:
    """A suffix as it is compared: trimmed and lowercased, or None when it
    cannot be the ending of a domain name."""
    suffix = value.strip().lower() if isinstance(value, str) else ''
    if 1 <= len(suffix) <= MAX_SUFFIX_LENGTH and _SUFFIX_RE.match(suffix):
        return suffix
    return None


def validate_categories(value) -> List[dict]:
    """``shortmail.categories`` as it is stored: ``[{'name', 'suffixes'}]``.

    Raises ValueError (the message is shown in the panel) for anything that is
    not such a list. Suffixes are lowercased and de-duplicated on the way. The
    suffixes may also arrive as ``keywords``, the name the list had in 1.6.20.
    """
    where = 'shortmail.categories'
    if not isinstance(value, list):
        raise ValueError(f'{where} 必须是列表')
    if len(value) > MAX_CATEGORIES:
        raise ValueError(f'{where} 最多 {MAX_CATEGORIES} 个分类')

    names, out = set(), []
    for item in value:
        if not isinstance(item, dict):
            raise ValueError(f'{where} 的每一项必须只包含 name 和 suffixes')
        field = 'suffixes' if 'suffixes' in item else 'keywords'
        if set(item) != {'name', field}:
            raise ValueError(f'{where} 的每一项必须只包含 name 和 suffixes')
        name, suffixes = item['name'], item[field]
        if (
            not isinstance(name, str) or not 1 <= len(name.strip()) <= MAX_NAME_LENGTH
            or len(name.split()) != 1 or not name.strip().isprintable()
        ):
            raise ValueError(f'分类名必须是 1-{MAX_NAME_LENGTH} 个字符、不含空白的字符串')
        name = name.strip()
        if name in names:
            raise ValueError(f'分类名重复：{name}')
        names.add(name)

        if not isinstance(suffixes, list) or not 1 <= len(suffixes) <= MAX_SUFFIXES:
            raise ValueError(f'分类 {name} 必须有 1-{MAX_SUFFIXES} 个域名后缀')
        seen, cleaned = set(), []
        for entry in suffixes:
            suffix = normalize_suffix(entry)
            if suffix is None:
                raise ValueError(f'分类 {name} 的域名后缀只能是字母、数字、点和连字符（如 ipv64.net），最长 {MAX_SUFFIX_LENGTH} 个字符')
            if suffix not in seen:
                seen.add(suffix)
                cleaned.append(suffix)
        out.append({'name': name, 'suffixes': cleaned})
    return out


def categories() -> List[dict]:
    """The categories in effect, read on each call because the settings are
    reloaded after an admin save.

    The default list when the setting is missing or malformed (a hand-edited
    file): the pool stays classifiable either way.
    """
    value = getattr(settings, 'SHORT_CATEGORIES', None)
    try:
        return validate_categories(value)
    except ValueError:
        if value and not _warned['malformed']:
            _warned['malformed'] = True
            logger.warning(
                'shortmail.categories is malformed; the default categories are used until it is fixed'
            )
        return validate_categories(DEFAULT_SHORT_CATEGORIES)


def matches_suffix(domain: str, suffix: str) -> bool:
    """Whether the domain name ends with the suffix on a dot boundary."""
    return domain == suffix or domain.endswith('.' + suffix)


def category_of(domain: str, cats: Optional[List[dict]] = None) -> Optional[str]:
    """The name of the first category a suffix of which the domain ends with,
    or None for a domain in no category."""
    name = (domain or '').lower()
    for category in (categories() if cats is None else cats):
        if any(matches_suffix(name, suffix) for suffix in category['suffixes']):
            return category['name']
    return None


# --- The same in SQL, so the pool is filtered, counted and picked in the database ---

def _ends_with(suffix: str):
    # No wildcard at the end: the name has to end with the suffix.
    return or_(
        ShortDomain.domain == suffix,
        ShortDomain.domain.ilike(f'%.{escape_like(suffix)}', escape='\\'),
    )


def _any(conditions: List) -> object:
    conditions = list(conditions)
    return conditions[0] if len(conditions) == 1 else or_(*conditions)


def _suffixes_of(category: dict) -> object:
    return _any([_ends_with(suffix) for suffix in category['suffixes']])


def suffix_condition(suffix: str) -> object:
    """Domains whose name ends with the suffix (already normalized)."""
    return _ends_with(suffix)


def category_condition(name: str, cats: Optional[List[dict]] = None):
    """Domains of one category, or None when there is no category of that name.

    The same rule as category_of(): the first category a suffix of which the
    name ends with wins, so a suffix of an earlier category keeps a domain out
    of this one however well it matches.
    """
    cats = categories() if cats is None else cats
    for index, category in enumerate(cats):
        if category['name'] == name:
            condition = _suffixes_of(category)
            earlier = [_suffixes_of(before) for before in cats[:index]]
            return and_(condition, not_(_any(earlier))) if earlier else condition
    return None


def uncategorized_condition(cats: Optional[List[dict]] = None) -> object:
    """Domains that belong to no category."""
    cats = categories() if cats is None else cats
    conditions = [_suffixes_of(category) for category in cats]
    return not_(_any(conditions)) if conditions else true()


def filters(
    category: Optional[str], uncategorized: bool, suffix: Optional[str] = None,
    cats: Optional[List[dict]] = None,
) -> list:
    """The list filter of a request: the rows of one category, those in none,
    and those whose name ends with the given suffix (they combine).

    422 for a name that is not a category, a suffix that cannot be one, and
    for asking for a category and for none at once.
    """
    if category is not None and uncategorized:
        raise HTTPException(status_code=422, detail='Give either category or uncategorized, not both')
    rows: list = []
    if category is not None:
        condition = category_condition(category, cats)
        if condition is None:
            raise HTTPException(status_code=422, detail='Unknown category: ' + category[:MAX_NAME_LENGTH])
        rows.append(condition)
    if uncategorized:
        rows.append(uncategorized_condition(cats))
    if suffix is not None:
        name = normalize_suffix(suffix)
        if name is None:
            raise HTTPException(
                status_code=422,
                detail='suffix must be the ending of a domain name: letters, digits, dots and hyphens '
                       f'only, up to {MAX_SUFFIX_LENGTH} characters',
            )
        rows.append(suffix_condition(name))
    return rows


def creation_filter(
    category: Optional[str], suffix: Optional[str], uncategorized: bool = False,
    cats: Optional[List[dict]] = None,
) -> Tuple[list, str, dict]:
    """What a creation request asks the queue to pick from: a list of SQL
    conditions, a key that tells one such request from another, and the scope
    (``{'category': name}``, ``{'suffix': name}`` or ``{'uncategorized': True}``)
    that a refusal names.

    One of ``category`` (the domains of that category), ``suffix`` (the
    domains whose name ends with it) and ``uncategorized`` (the domains in no
    category: with no category configured, the whole pool), each narrowed to
    what is ready by the queue. 422 for more than one of them at once, a
    category that does not exist and a suffix that cannot be one.
    """
    category = category.strip() if isinstance(category, str) and category.strip() else None
    suffix = suffix.strip() if isinstance(suffix, str) and suffix.strip() else None
    if category is not None and suffix is not None:
        raise HTTPException(status_code=422, detail='Give either category or suffix, not both')
    if uncategorized and (category is not None or suffix is not None):
        raise HTTPException(
            status_code=422, detail='uncategorized is for the domains in no category: give it alone',
        )
    if uncategorized:
        cats = categories() if cats is None else cats
        return [uncategorized_condition(cats)], 'uncategorized', {'uncategorized': True}
    if category is not None:
        cats = categories() if cats is None else cats
        condition = category_condition(category, cats)
        if condition is None:
            names = ', '.join(item['name'] for item in cats) or 'none are configured'
            raise HTTPException(
                status_code=422,
                detail=f'Unknown category: {category[:MAX_NAME_LENGTH]}. Categories: {names}',
            )
        return [condition], 'category:' + category, {'category': category}
    if suffix is not None:
        name = normalize_suffix(suffix)
        if name is None:
            raise HTTPException(
                status_code=422,
                detail='suffix must be the ending of a domain name: letters, digits, dots and hyphens '
                       f'only, up to {MAX_SUFFIX_LENGTH} characters',
            )
        return [suffix_condition(name)], 'suffix:' + name, {'suffix': name}
    return [], '', {}


def _amount(*condition) -> object:
    """The number of rows that satisfy every condition, 0 when there are none."""
    return func.coalesce(func.sum(case((and_(*condition), 1), else_=0)), 0)


def _category_select(category: dict, cats: List[dict]) -> Select:
    """One row: the category's domains, those of them that are ready, then for
    each suffix the domains of the category that end with it."""
    member = category_condition(category['name'], cats)
    ready = (ShortDomain.enabled.is_(True), ShortDomain.mx_ok.is_(True))
    return select(
        _amount(member), _amount(member, *ready),
        *[_amount(member, _ends_with(suffix)) for suffix in category['suffixes']],
    ).select_from(ShortDomain)


def stats(db, cats: Optional[List[dict]] = None) -> dict:
    """How many domains each category and each of its suffixes has, and how
    many domains are in no category: one aggregation per category."""
    cats = categories() if cats is None else cats
    out = []
    for category in cats:
        suffixes = category['suffixes']
        values = [int(value or 0) for value in db.execute(_category_select(category, cats)).one()]
        out.append({
            'name': category['name'],
            'suffixes': list(suffixes),
            'total': values[0],
            'ready': values[1],
            # Counted inside the category: a domain that an earlier category
            # already claimed is not listed under this one's suffix.
            'suffix_counts': [
                {'suffix': suffix, 'total': count} for suffix, count in zip(suffixes, values[2:])
            ],
        })
    outside = (
        db.execute(select(_amount(uncategorized_condition(cats))).select_from(ShortDomain)).one()
        if cats else db.execute(select(func.count(ShortDomain.id))).one()
    )
    return {'categories': out, 'uncategorized': int(outside[0] or 0)}


# --- What the public page offers ---

# How long the answer for the public page is reused. Every visitor's page load
# asks for it, and counting means a pass over the pool.
OFFERED_CACHE_SECONDS = 10.0

_offered_lock = threading.Lock()
_offered = {'key': None, 'at': 0.0, 'value': {'categories': [], 'uncategorized': False}}


def forget_offered() -> None:
    """Drop the cached answer of the public page."""
    with _offered_lock:
        _offered['key'] = None


def offered(db) -> dict:
    """What a visitor may ask a mailbox on: ``{'categories': [...],
    'uncategorized': bool}``, the categories each with the suffixes that have
    a ready domain (``[{'name', 'suffixes'}]``, without the counts), and
    whether a ready domain is in no category.

    Only what can be used now is listed, so the page never offers a category,
    a suffix or the domains in no category that creation would have to
    refuse. With no category configured every domain is in none, which is the
    whole pool: that is not a choice of its own, so it is not offered.

    One aggregation, however many categories there are: every count is a pass
    over the pool.
    """
    cats = categories()
    key = [(item['name'], tuple(item['suffixes'])) for item in cats]
    with _offered_lock:
        state = dict(_offered)
    if state['key'] == key and time.monotonic() - state['at'] < OFFERED_CACHE_SECONDS:
        return state['value']

    ready = (ShortDomain.enabled.is_(True), ShortDomain.mx_ok.is_(True))
    columns, where = [], []
    for category in cats:
        member = category_condition(category['name'], cats)
        # The ready domains of the category, then for each suffix the ready
        # domains of the category that end with it.
        where.append((category, len(columns)))
        columns.append(_amount(member, *ready))
        columns += [_amount(member, _ends_with(suffix), *ready) for suffix in category['suffixes']]
    if cats:
        columns.append(_amount(uncategorized_condition(cats), *ready))
    # With no category there is nothing to count.
    counted = (
        [int(amount or 0) for amount in db.execute(select(*columns).select_from(ShortDomain)).one()]
        if columns else []
    )
    value = {'categories': [], 'uncategorized': bool(cats) and counted[-1] > 0}
    for category, start in where:
        if counted[start]:
            ending = counted[start + 1:start + 1 + len(category['suffixes'])]
            value['categories'].append({
                'name': category['name'],
                'suffixes': [s for s, n in zip(category['suffixes'], ending) if n],
            })
    with _offered_lock:
        _offered.update(key=key, at=time.monotonic(), value=value)
    return value
