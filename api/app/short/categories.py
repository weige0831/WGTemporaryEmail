"""Categories of the domain pool.

A category has a name and a list of domain suffixes. A domain whose name ends
with one of them, on a dot boundary (or is the suffix itself), belongs to the
first such category, and to none when no suffix matches. Matching the ending
only keeps a name that happens to contain the letters of a suffix elsewhere
(``status.circle`` for ``us.ci``) out.

Where a domain belongs is stored with it (``category`` and ``suffix`` of
short_domains, migration 011), filed by the rule written here once. Counting
the pool by category, filtering the list by it and picking a domain of one
category for a mailbox are then index look-ups, which cost about as much with
half a million domains as with five hundred; matching every name on each
request took about a second at that size. A domain whose name ends with
several suffixes is filed under the first of them, in the order of the list,
and that is the suffix it is counted, listed and offered under.

The list itself is the ``categories`` key of the ``shortmail`` section of
config.yaml and is not stored with the pool. Each process remembers the list
it filed by, and files the pool again - only the domains that moved - in the
first request that finds another list in effect; the worker that leads files
it once more now and then, so nothing stays filed under a list that is gone.
"""

import logging
import re
import threading
import time
from typing import List, Optional, Tuple

from fastapi import HTTPException
from sqlalchemy import func, or_, select, text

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


def _place(name: str, cats: List[dict]) -> Tuple[Optional[int], Optional[str]]:
    """Where a name (in lower case) belongs: the index of the first category
    one of whose suffixes it ends with, and that suffix; ``(None, None)`` for
    a name in no category. The rule is written here once."""
    for index, category in enumerate(cats):
        for suffix in category['suffixes']:
            if matches_suffix(name, suffix):
                return index, suffix
    return None, None


def category_of(domain: str, cats: Optional[List[dict]] = None) -> Optional[str]:
    """The name of the first category a suffix of which the domain ends with,
    or None for a domain in no category."""
    cats = categories() if cats is None else cats
    index, _ = _place((domain or '').lower(), cats)
    return cats[index]['name'] if index is not None else None


# --- Where the domains are filed ---

# The list the domains were filed by, as far as this process knows. None until
# this process has made sure: it cannot know what another process did.
_filing_lock = threading.Lock()
_filed = {'key': None}
# One filing at a time per process: without this, the first requests of
# several threads would each read and compare the whole pool side by side.
_filing_single = threading.Lock()

# Domains that moved are written this many rows per statement on PostgreSQL.
_STATEMENT_ROWS = 1000

# The rows go in as arrays, one parameter per column, which PostgreSQL parses
# and plans much faster than a VALUES list (as for the verdicts of the MX
# check). A space before each cast: SQLAlchemy does not recognise a bind
# parameter that is immediately followed by "::".
_FILING_UPDATE = text("""
    UPDATE short_domains AS d
       SET category = f.category,
           suffix = f.suffix
      FROM unnest(:ids ::integer[], :categories ::text[], :suffixes ::text[])
            AS f(id, category, suffix)
     WHERE d.id = f.id
""")


def _key(cats: List[dict]) -> list:
    return [(category['name'], tuple(category['suffixes'])) for category in cats]


def filing_of(domain: str, cats: Optional[List[dict]] = None) -> Tuple[str, str]:
    """The (category, suffix) a domain name is filed under; ``('', '')`` for a
    name in no category."""
    cats = categories() if cats is None else cats
    index, suffix = _place((domain or '').lower(), cats)
    return (cats[index]['name'], suffix) if index is not None else ('', '')


def forget_filed() -> None:
    """Forget what the pool was filed by: the next use files it again."""
    with _filing_lock:
        _filed['key'] = None


def _store_filing(db, rows: list) -> None:
    """Write where the domains belong, inside the open transaction."""
    if not rows:
        return
    if db.get_bind().dialect.name != 'postgresql':
        # SQLite (tests): row by row, still one transaction.
        db.bulk_update_mappings(ShortDomain, rows)
        return
    for start in range(0, len(rows), _STATEMENT_ROWS):
        chunk = rows[start:start + _STATEMENT_ROWS]
        db.execute(_FILING_UPDATE, {
            'ids': [row['id'] for row in chunk],
            'categories': [row['category'] for row in chunk],
            'suffixes': [row['suffix'] for row in chunk],
        })


def file(db, cats: Optional[List[dict]] = None) -> int:
    """File every domain of the pool under ``cats``. Returns how many moved.

    Reads the names once and compares with what is stored; only the domains
    whose place differs are written, which are none unless the list changed
    or domains were added since. A pass over half a million names takes about
    a second, so this runs for a new list, not for every request.
    """
    cats = categories() if cats is None else cats
    rows = []
    for id_, name, category, suffix in db.execute(
        select(ShortDomain.id, ShortDomain.domain, ShortDomain.category, ShortDomain.suffix)
    ):
        want = filing_of(name, cats)
        if (category or '') != want[0] or (suffix or '') != want[1]:
            rows.append({'id': id_, 'category': want[0], 'suffix': want[1]})
    _store_filing(db, rows)
    db.commit()
    with _filing_lock:
        _filed['key'] = _key(cats)
    if rows:
        logger.info('Short-domain pool: %d domain(s) filed under the category list', len(rows))
    return len(rows)


def ensure_filed(db, cats: Optional[List[dict]] = None) -> None:
    """File the pool when it was last filed under another list than this one."""
    cats = categories() if cats is None else cats
    key = _key(cats)
    with _filing_lock:
        filed_by = _filed['key']
    if filed_by == key:
        return
    with _filing_single:
        with _filing_lock:
            filed_by = _filed['key']
        if filed_by != key:
            file(db, cats)


# --- The same in SQL, so the pool is filtered and picked in the database ---

def _ends_with(suffix: str):
    # No wildcard at the end: the name has to end with the suffix. LIKE, not
    # ILIKE: names are stored in lower case (normalize_domain) and suffixes
    # are too.
    return or_(
        ShortDomain.domain == suffix,
        ShortDomain.domain.like(f'%.{escape_like(suffix)}', escape='\\'),
    )


def category_condition(name: str, cats: Optional[List[dict]] = None):
    """Domains of one category, or None when there is no category of that name.

    The rule (the first category a suffix of which the name ends with wins)
    was applied when the domains were filed, so this is a comparison with the
    stored name of the category.
    """
    cats = categories() if cats is None else cats
    if not any(category['name'] == name for category in cats):
        return None
    return ShortDomain.category == name


def uncategorized_condition(cats: Optional[List[dict]] = None) -> object:
    """Domains that belong to no category."""
    return ShortDomain.category == ''


def suffix_condition(suffix: str, cats: Optional[List[dict]] = None) -> object:
    """Domains whose name ends with the suffix (already normalized).

    A suffix of the list is stored with its domains, so that is one index
    look-up. Any other ending is matched on the name, which reads the pool:
    with no category claiming the suffix, a request for it is a rare thing.
    """
    cats = categories() if cats is None else cats
    if any(suffix in category['suffixes'] for category in cats):
        return ShortDomain.suffix == suffix
    return _ends_with(suffix)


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
        rows.append(suffix_condition(name, cats))
    return rows


def creation_filter(
    category: Optional[str], suffix: Optional[str], uncategorized: bool = False,
    cats: Optional[List[dict]] = None,
) -> Tuple[list, str, dict]:
    """What a creation request asks the queue to pick from: a list of SQL
    conditions, a key that tells one such request from another, and the scope
    (``{'category': name}``, ``{'suffix': name}`` or ``{'uncategorized': True}``)
    that a refusal names.

    One of ``category`` (the domains of that category), ``suffix`` and
    ``uncategorized`` (the domains in no category: with no category
    configured, the whole pool), each narrowed to what is ready by the
    queue. 422 for more than one of them at once, a category that does not
    exist and a suffix that cannot be one.

    A suffix of the category list is stored with its domains, so the pick is
    one index look-up. Anything else is taken for a whole domain name, which
    is one index look-up too, the names being unique. Matching any other
    ending on every name of the pool would be a scan of the pool per request,
    for whoever asks - and a request costs nothing to repeat with a different
    ending each time.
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
        cats = categories() if cats is None else cats
        listed = any(name in item['suffixes'] for item in cats)
        condition = ShortDomain.suffix == name if listed else ShortDomain.domain == name
        scope = {'suffix': name} if listed else {'suffix': name, 'listed': False}
        return [condition], 'suffix:' + name, scope
    return [], '', {}


def stats(db, cats: Optional[List[dict]] = None) -> dict:
    """How many domains each category and each of its suffixes has, and how
    many domains are in no category.

    One aggregate over the stored filing: the database reads the groups from
    the index (``idx_short_domains_filing``) instead of matching every name.
    """
    cats = categories() if cats is None else cats
    ensure_filed(db, cats)
    out, counted = [], []
    for category in cats:
        out.append({
            'name': category['name'],
            'suffixes': list(category['suffixes']),
            'total': 0,
            'ready': 0,
            # Counted inside the category: a domain that an earlier category
            # already claimed is not listed under this one's suffix.
            'suffix_counts': [{'suffix': suffix, 'total': 0} for suffix in category['suffixes']],
        })
        counted.append(dict.fromkeys(category['suffixes'], 0))
    by_name = {item['name']: (item, per_suffix) for item, per_suffix in zip(out, counted)}
    outside = 0
    usable = (ShortDomain.enabled.is_(True), ShortDomain.mx_ok.is_(True))
    grouped = (func.count(), func.count().filter(*usable))
    for category, suffix, total, ready in db.execute(
        select(ShortDomain.category, ShortDomain.suffix, *grouped)
        .group_by(ShortDomain.category, ShortDomain.suffix)
    ):
        found = by_name.get(category)
        if found is None:
            outside += total
            continue
        item, per_suffix = found
        item['total'] += total
        item['ready'] += ready
        if suffix in per_suffix:
            per_suffix[suffix] += total
    for item, per_suffix in zip(out, counted):
        for entry in item['suffix_counts']:
            entry['total'] = per_suffix[entry['suffix']]
    return {'categories': out, 'uncategorized': outside}


# --- What the public page offers ---

# How long the answer for the public page is reused. Every visitor's page load
# asks for it; the answer changes only when a domain becomes ready or is
# switched off.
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
    """
    cats = categories()
    key = _key(cats)
    with _offered_lock:
        state = dict(_offered)
    if state['key'] == key and time.monotonic() - state['at'] < OFFERED_CACHE_SECONDS:
        return state['value']

    ensure_filed(db, cats)
    ready = (ShortDomain.enabled.is_(True), ShortDomain.mx_ok.is_(True))
    # The groups that have a ready domain, read from the index of the ready
    # domains alone.
    have = {
        (category, suffix) for category, suffix in db.execute(
            select(ShortDomain.category, ShortDomain.suffix).where(*ready)
            .group_by(ShortDomain.category, ShortDomain.suffix)
        )
    }
    value = {'categories': [], 'uncategorized': bool(cats) and ('', '') in have}
    for category in cats:
        suffixes = [suffix for suffix in category['suffixes'] if (category['name'], suffix) in have]
        if suffixes:
            value['categories'].append({'name': category['name'], 'suffixes': suffixes})
    with _offered_lock:
        _offered.update(key=key, at=time.monotonic(), value=value)
    return value
