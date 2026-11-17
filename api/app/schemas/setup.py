"""Pydantic schemas for the first-run setup wizard"""

import re
from typing import List, Optional

from pydantic import BaseModel, field_validator

_DOMAIN_RE = re.compile(
    r'^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$'
)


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
        return [_normalize_domain_entry(d) for d in v]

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
        return v


class SetupCompleteResponse(BaseModel):
    initialized: bool
    admin_token: str
    domains: List[str]
    hostname: str
