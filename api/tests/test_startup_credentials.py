"""Startup credential policy: example placeholders must never be trusted.

The FastAPI startup event is skipped under TESTING, so the policy is a plain
function that can be exercised with a small settings-like object.
"""

import types

import pytest

from app.main import _enforce_credential_policy


def _settings(**overrides):
    values = {
        "DATABASE_URL": "postgresql://tempmail:real-password@postgres:5432/tempmail",
        "ADMIN_TOKEN": "a" * 32,
        "INTEGRATION_API_KEY": "b" * 32,
        "SETUP_INITIALIZED": True,
    }
    values.update(overrides)
    return types.SimpleNamespace(**values)


def test_real_credentials_are_untouched():
    cfg = _settings()
    _enforce_credential_policy(cfg)
    assert cfg.ADMIN_TOKEN == "a" * 32
    assert cfg.INTEGRATION_API_KEY == "b" * 32


def test_placeholder_database_password_is_fatal():
    cfg = _settings(DATABASE_URL="postgresql://tempmail:CHANGE_THIS_PASSWORD@postgres/db")
    with pytest.raises(Exception, match="Database password"):
        _enforce_credential_policy(cfg)


def test_placeholder_admin_token_is_fatal_once_initialized():
    cfg = _settings(ADMIN_TOKEN="CHANGE_THIS_ADMIN_TOKEN")
    with pytest.raises(Exception, match="admin.token"):
        _enforce_credential_policy(cfg)


def test_placeholder_admin_token_is_disabled_before_setup():
    cfg = _settings(ADMIN_TOKEN="CHANGE_THIS_ADMIN_TOKEN", SETUP_INITIALIZED=False)
    _enforce_credential_policy(cfg)
    assert cfg.ADMIN_TOKEN == ""


def test_placeholder_integration_key_is_disabled():
    cfg = _settings(INTEGRATION_API_KEY="CHANGE_THIS_INTEGRATION_API_KEY")
    _enforce_credential_policy(cfg)
    assert cfg.INTEGRATION_API_KEY == ""
