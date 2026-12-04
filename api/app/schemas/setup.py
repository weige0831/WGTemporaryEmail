"""Pydantic schemas for the first-run setup wizard"""

import re
from typing import List, Optional

from pydantic import BaseModel, field_validator

from app.config import is_placeholder

_DOMAIN_RE = re.compile(
    r'^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$'
)

# What the admin token may consist of: printable ASCII without the space, the
# quotes and the backslash, the characters an HTTP header carries unchanged.
# The token is sent in the Authorization header, and a browser refuses
# anything outside Latin-1, so another character would store a token that can
# never be presented. Shared with the config patch validation.
ADMIN_TOKEN_RE = re.compile(r'^[\x21\x23-\x5b\x5d-\x7e]{16,128}$')
ADMIN_TOKEN_RULE = '只能是 16-128 个可见 ASCII 字符（不含空格、引号和反斜杠）'


def _normalize_domain_entry(value: str) -> str:
    """Accept "example.com" and the wildcard form "*.example.com".

    A wildcard entry means any sub-domain is accepted at creation time.
    """
    value = (value or '').strip().lower()
    body = value[2:] if value.startswith('*.') else value
    if not body or not _DOMAIN_RE.match(body):
        raise ValueError(f'域名格式无效: {value}')
    return ('*.' + body) if value.startswith('*.') else body


class SetupStatus(BaseModel):
    initialized: bool
    web_hostname: str = ""
    # True while the wizard still requires the one-time setup key printed by
    # the server (api container log / setup.sh output).
    setup_key_required: bool = False
    # Retention applied to permanent mailboxes, so the UI can show the
    # operator's real value instead of a hardcoded default.
    permanent_email_retention_days: int = 30


class SetupCompleteRequest(BaseModel):
    """Request body for completing the first-run setup wizard."""
    domains: List[str]
    hostname: str
    setup_key: Optional[str] = None
    web_hostname: Optional[str] = None
    admin_token: Optional[str] = None
    address_lifetime_hours: Optional[int] = None
    max_storage_mb: Optional[int] = None
    allow_custom_usernames: Optional[bool] = None

    @field_validator('domains')
    @classmethod
    def validate_domains(cls, v: List[str]) -> List[str]:
        if not v:
            raise ValueError('至少需要配置一个域名')
        if len(v) > 100:
            raise ValueError('域名数量不能超过 100 个')
        normalized = [_normalize_domain_entry(d) for d in v]
        if any(len(d) > 253 for d in normalized):
            raise ValueError('域名长度不能超过 253 个字符')
        return normalized

    @field_validator('hostname')
    @classmethod
    def validate_hostname(cls, v: str) -> str:
        v = v.strip().lower()
        if not _DOMAIN_RE.match(v):
            raise ValueError('邮件服务器主机名格式无效')
        return v

    @field_validator('web_hostname')
    @classmethod
    def validate_web_hostname(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return v
        v = v.strip().lower()
        if v and not _DOMAIN_RE.match(v):
            raise ValueError('面板访问域名格式无效')
        return v or None

    @field_validator('admin_token')
    @classmethod
    def validate_admin_token(cls, v: Optional[str]) -> Optional[str]:
        if v is not None:
            v = v.strip()
            if len(v) < 16:
                raise ValueError('管理令牌至少 16 个字符')
            if len(v) > 128:
                raise ValueError('管理令牌不能超过 128 个字符')
            if not ADMIN_TOKEN_RE.match(v):
                raise ValueError('管理令牌' + ADMIN_TOKEN_RULE)
            if is_placeholder(v):
                raise ValueError('管理令牌不能使用示例占位符')
        return v


class SetupCompleteResponse(BaseModel):
    initialized: bool
    admin_token: str
    domains: List[str]
    hostname: str
