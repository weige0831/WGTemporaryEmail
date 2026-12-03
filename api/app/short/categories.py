"""Categories of the domain pool.

A category has a name and a list of keywords. A domain belongs to the first
category one of whose keywords its name contains, and to none when no keyword
matches; nothing is stored per domain. The list is the ``categories`` key of
the ``shortmail`` section of config.yaml, so an edit applies at once and the
module needs no migration for it.
"""

import logging
import re
from typing import List, Optional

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
MAX_KEYWORDS = 100
MAX_KEYWORD_LENGTH = 63

# A keyword is looked for inside domain names, so it is written like a piece
# of one: letters, digits, dots and hyphens, with at least one letter or digit.
_KEYWORD_RE = re.compile(r'^(?=.*[a-z0-9])[a-z0-9.-]+$')

# A malformed setting is reported once, not on every request that reads it.
_warned = {'malformed': False}


def validate_categories(value) -> List[dict]:
    """``shortmail.categories`` as it is stored: ``[{'name', 'keywords'}]``.

    Raises ValueError (the message is shown in the panel) for anything that is
    not such a list. Keywords are lowercased and de-duplicated on the way.
    """
    where = 'shortmail.categories'
    if not isinstance(value, list):
        raise ValueError(f'{where} 必须是列表')
    if len(value) > MAX_CATEGORIES:
        raise ValueError(f'{where} 最多 {MAX_CATEGORIES} 个分类')

    names, out = set(), []
    for item in value:
        if not isinstance(item, dict) or set(item) != {'name', 'keywords'}:
            raise ValueError(f'{where} 的每一项必须只包含 name 和 keywords')
        name, keywords = item['name'], item['keywords']
        if (
            not isinstance(name, str) or not 1 <= len(name.strip()) <= MAX_NAME_LENGTH
            or len(name.split()) != 1 or not name.strip().isprintable()
        ):
            raise ValueError(f'分类名必须是 1-{MAX_NAME_LENGTH} 个字符、不含空白的字符串')
        name = name.strip()
        if name in names:
            raise ValueError(f'分类名重复：{name}')
        names.add(name)

        if not isinstance(keywords, list) or not 1 <= len(keywords) <= MAX_KEYWORDS:
            raise ValueError(f'分类 {name} 必须有 1-{MAX_KEYWORDS} 个关键词')
        seen, cleaned = set(), []
        for keyword in keywords:
            keyword = keyword.strip().lower() if isinstance(keyword, str) else ''
            if len(keyword) > MAX_KEYWORD_LENGTH or not _KEYWORD_RE.match(keyword):
                raise ValueError(f'分类 {name} 的关键词只能是字母、数字、点和连字符（如 ipv64.net）')
            if keyword not in seen:
                seen.add(keyword)
                cleaned.append(keyword)
        out.append({'name': name, 'keywords': cleaned})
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


def category_of(domain: str, cats: Optional[List[dict]] = None) -> Optional[str]:
    """The name of the first category a keyword of which the domain contains,
    or None for a domain in no category."""
    name = (domain or '').lower()
    for category in (categories() if cats is None else cats):
        if any(keyword in name for keyword in category['keywords']):
            return category['name']
    return None


# --- The same in SQL, so the pool is filtered and counted in the database ---

def _contains(keyword: str):
    return ShortDomain.domain.ilike(f'%{escape_like(keyword)}%', escape='\\')


def _any(conditions: List) -> object:
    conditions = list(conditions)
    return conditions[0] if len(conditions) == 1 else or_(*conditions)


def _keywords_of(category: dict) -> object:
    return _any([_contains(keyword) for keyword in category['keywords']])


def category_condition(name: str, cats: Optional[List[dict]] = None):
    """Domains of one category, or None when there is no category of that name.

    The same rule as category_of(): the first category a keyword of which the
    name contains wins, so a keyword of an earlier category keeps a domain out
    of this one however well it matches.
    """
    cats = categories() if cats is None else cats
    for index, category in enumerate(cats):
        if category['name'] == name:
            condition = _keywords_of(category)
            earlier = [_keywords_of(before) for before in cats[:index]]
            return and_(condition, not_(_any(earlier))) if earlier else condition
    return None


def uncategorized_condition(cats: Optional[List[dict]] = None) -> object:
    """Domains that belong to no category."""
    cats = categories() if cats is None else cats
    conditions = [_keywords_of(category) for category in cats]
    return not_(_any(conditions)) if conditions else true()


def filters(category: Optional[str], uncategorized: bool, cats: Optional[List[dict]] = None) -> list:
    """The list filter of a request: the rows of one category, or of none.

    422 for a name that is not a category, and for asking for both at once.
    """
    if category is not None and uncategorized:
        raise HTTPException(status_code=422, detail='Give either category or uncategorized, not both')
    if category is not None:
        condition = category_condition(category, cats)
        if condition is None:
            raise HTTPException(status_code=422, detail='Unknown category: ' + category[:MAX_NAME_LENGTH])
        return [condition]
    if uncategorized:
        return [uncategorized_condition(cats)]
    return []


def _amount(*condition) -> object:
    """The number of rows that satisfy every condition, 0 when there are none."""
    return func.coalesce(func.sum(case((and_(*condition), 1), else_=0)), 0)


def _category_select(category: dict, cats: List[dict]) -> Select:
    """One row: the category's domains, those of them that are ready, then for
    each keyword the domains of the category that contain it."""
    member = category_condition(category['name'], cats)
    ready = (ShortDomain.enabled.is_(True), ShortDomain.mx_ok.is_(True))
    return select(
        _amount(member), _amount(member, *ready),
        *[_amount(member, _contains(keyword)) for keyword in category['keywords']],
    ).select_from(ShortDomain)


def stats(db, cats: Optional[List[dict]] = None) -> dict:
    """How many domains each category and each of its keywords has, and how
    many domains are in no category: one aggregation per category."""
    cats = categories() if cats is None else cats
    out = []
    for category in cats:
        keywords = category['keywords']
        values = [int(value or 0) for value in db.execute(_category_select(category, cats)).one()]
        out.append({
            'name': category['name'],
            'keywords': list(keywords),
            'total': values[0],
            'ready': values[1],
            # Counted inside the category: a domain that an earlier category
            # already claimed is not listed under this one's keyword.
            'keyword_counts': [
                {'keyword': keyword, 'total': count} for keyword, count in zip(keywords, values[2:])
            ],
        })
    outside = (
        db.execute(select(_amount(uncategorized_condition(cats))).select_from(ShortDomain)).one()
        if cats else db.execute(select(func.count(ShortDomain.id))).one()
    )
    return {'categories': out, 'uncategorized': int(outside[0] or 0)}
