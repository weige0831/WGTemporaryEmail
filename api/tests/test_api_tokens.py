"""Scoped API tokens and private domains.

The single integration key remains supported, but projects should be able to
get their own token with only the permissions they need. Private domains are
hidden from the public picker and require such a token for every new mailbox.
"""

import io
import os
import uuid

import pytest
import yaml

from app.config import settings


@pytest.fixture
def config_file():
    """A writable config.yaml at settings.CONFIG_PATH for admin toggles."""
    path = settings.CONFIG_PATH
    directory = os.path.dirname(path)
    if directory:
        os.makedirs(directory, exist_ok=True)
    original = None
    if os.path.exists(path):
        original = io.open(path, encoding="utf-8").read()
    data = {
        "domains": ["tempmail.example.com"],
        "private_domains": [],
        "admin": {"token": settings.ADMIN_TOKEN},
        "integration": {"api_key": settings.INTEGRATION_API_KEY},
        "server": {"hostname": "mx.tempmail.example.com", "docs_enabled": True},
        "database": {"url": "sqlite:///:memory:"},
        "tempmail": {"address_lifetime_hours": 24, "permanent_email_retention_days": 30},
        "setup": {"initialized": True},
    }
    with io.open(path, "w", encoding="utf-8", newline="\n") as f:
        yaml.safe_dump(data, f, sort_keys=False)
    yield path
    if original is None:
        if os.path.exists(path):
            os.remove(path)
    else:
        with io.open(path, "w", encoding="utf-8", newline="\n") as f:
            f.write(original)


def _admin_headers():
    return {"Authorization": f"Bearer {settings.ADMIN_TOKEN}"}


def _create_token(client, name="project", scopes=("permanent.create",)):
    res = client.post(
        "/api/v1/admin/tokens",
        json={"name": name, "scopes": list(scopes)},
        headers=_admin_headers(),
    )
    assert res.status_code == 201, res.text
    return res.json()


def _unique(prefix="u"):
    return f"{prefix}{uuid.uuid4().hex[:8]}"


class TestTokenManagement:
    def test_create_list_update_delete(self, client, db_session):
        created = _create_token(client, "project-a", ("permanent.create",))
        assert created["token"].startswith("tms_")
        assert created["prefix"] == created["token"][:12]
        assert created["scopes"] == ["permanent.create"]
        assert created["enabled"] is True

        listing = client.get("/api/v1/admin/tokens", headers=_admin_headers())
        assert listing.status_code == 200
        body = listing.json()
        assert body["legacy_configured"] is True
        row = next(t for t in body["tokens"] if t["id"] == created["id"])
        assert row["name"] == "project-a"
        assert "token" not in row
        assert "token_hash" not in row

        patched = client.patch(
            f"/api/v1/admin/tokens/{created['id']}",
            json={"enabled": False, "name": "project-b"},
            headers=_admin_headers(),
        )
        assert patched.status_code == 200, patched.text
        assert patched.json()["enabled"] is False
        assert patched.json()["name"] == "project-b"

        deleted = client.delete(
            f"/api/v1/admin/tokens/{created['id']}", headers=_admin_headers()
        )
        assert deleted.status_code == 204
        assert client.get("/api/v1/admin/tokens", headers=_admin_headers()).json()["tokens"] == []

    def test_unknown_scope_is_rejected(self, client, db_session):
        res = client.post(
            "/api/v1/admin/tokens",
            json={"name": "bad", "scopes": ["admin.everything"]},
            headers=_admin_headers(),
        )
        assert res.status_code == 400

    def test_empty_scope_is_rejected(self, client, db_session):
        res = client.post(
            "/api/v1/admin/tokens",
            json={"name": "bad", "scopes": []},
            headers=_admin_headers(),
        )
        assert res.status_code == 400

    def test_tokens_require_admin(self, client, db_session):
        assert client.get("/api/v1/admin/tokens").status_code == 401


class TestScopedCreation:
    def test_permanent_token_only_creates_permanent(self, client, db_session):
        token = _create_token(client, "perm-only", ("permanent.create",))["token"]

        ok = client.post(
            "/api/v1/api/addresses",
            json={"username": _unique("p"), "domain": "tempmail.example.com"},
            headers={"X-API-Key": token},
        )
        assert ok.status_code == 200, ok.text
        assert ok.json()["address_type"] == "permanent"

        denied = client.post(
            "/api/v1/addresses",
            json={"username": _unique("t"), "domain": "tempmail.example.com"},
            headers={"X-API-Key": token},
        )
        assert denied.status_code == 403

        denied_api = client.post(
            "/api/v1/api/temp-addresses",
            json={"username": _unique("t"), "domain": "tempmail.example.com"},
            headers={"X-API-Key": token},
        )
        assert denied_api.status_code == 403

    def test_temp_token_only_creates_temp(self, client, db_session):
        token = _create_token(client, "temp-only", ("temp.create",))["token"]

        ok = client.post(
            "/api/v1/api/temp-addresses",
            json={"username": _unique("t"), "domain": "tempmail.example.com"},
            headers={"X-API-Key": token},
        )
        assert ok.status_code == 200, ok.text
        assert ok.json()["expires_at"] is not None  # temporary address

        ok_public = client.post(
            "/api/v1/addresses",
            json={"username": _unique("t"), "domain": "tempmail.example.com"},
            headers={"X-API-Key": token},
        )
        assert ok_public.status_code == 200, ok_public.text

        denied = client.post(
            "/api/v1/api/addresses",
            json={"username": _unique("p"), "domain": "tempmail.example.com"},
            headers={"X-API-Key": token},
        )
        assert denied.status_code == 403

    def test_temp_api_key_is_optional_on_public_domains(self, client, db_session):
        # Temporary creation on a public domain must work without a key, on
        # both the public route and the "/api/" convenience route.
        res = client.post(
            "/api/v1/api/temp-addresses",
            json={"username": _unique("t"), "domain": "tempmail.example.com"},
        )
        assert res.status_code == 200, res.text

        # Permanent creation through the integration route stays token-only.
        res = client.post(
            "/api/v1/api/addresses",
            json={"username": _unique("p"), "domain": "tempmail.example.com"},
        )
        assert res.status_code == 401

    def test_legacy_key_keeps_both_scopes(self, client, db_session):
        headers = {"X-API-Key": settings.INTEGRATION_API_KEY}
        temp = client.post(
            "/api/v1/api/temp-addresses",
            json={"username": _unique("t"), "domain": "tempmail.example.com"},
            headers=headers,
        )
        assert temp.status_code == 200, temp.text
        perm = client.post(
            "/api/v1/api/addresses",
            json={"username": _unique("p"), "domain": "tempmail.example.com"},
            headers=headers,
        )
        assert perm.status_code == 200, perm.text

    def test_disabled_and_deleted_tokens_stop_working(self, client, db_session):
        created = _create_token(client, "short-lived", ("permanent.create",))
        token = created["token"]

        client.patch(
            f"/api/v1/admin/tokens/{created['id']}",
            json={"enabled": False},
            headers=_admin_headers(),
        )
        disabled = client.post(
            "/api/v1/api/addresses",
            json={"username": _unique("p"), "domain": "tempmail.example.com"},
            headers={"X-API-Key": token},
        )
        assert disabled.status_code == 401

        client.delete(f"/api/v1/admin/tokens/{created['id']}", headers=_admin_headers())
        deleted = client.post(
            "/api/v1/api/addresses",
            json={"username": _unique("p"), "domain": "tempmail.example.com"},
            headers={"X-API-Key": token},
        )
        assert deleted.status_code == 401

    def test_last_used_is_recorded(self, client, db_session):
        created = _create_token(client, "tracked", ("temp.create",))
        client.post(
            "/api/v1/api/temp-addresses",
            json={"username": _unique("t"), "domain": "tempmail.example.com"},
            headers={"X-API-Key": created["token"]},
        )
        listing = client.get("/api/v1/admin/tokens", headers=_admin_headers()).json()
        row = next(t for t in listing["tokens"] if t["id"] == created["id"])
        assert row["last_used_at"] is not None


class TestPrivateDomains:
    def test_private_domain_is_hidden_and_requires_a_token(self, client, db_session, monkeypatch):
        domain = "tempmail.example.com"
        monkeypatch.setattr(settings, "PRIVATE_DOMAINS", [domain])

        assert domain not in client.get("/api/v1/domains").json()["domains"]

        anon_temp = client.post(
            "/api/v1/addresses",
            json={"username": _unique("t"), "domain": domain},
        )
        # Asked for without a token, a private name gets the answer of a name
        # that is not configured at all: three answers told which names exist.
        assert anon_temp.status_code == 400
        assert 'not available' in anon_temp.json()['detail']

        anon_perm = client.post(
            "/api/v1/permanent-addresses",
            json={"username": _unique("p"), "domain": domain},
        )
        assert anon_perm.status_code == 400

        anon_temp_api = client.post(
            "/api/v1/api/temp-addresses",
            json={"username": _unique("t"), "domain": domain},
        )
        assert anon_temp_api.status_code == 400

        temp_token = _create_token(client, "private-temp", ("temp.create",))["token"]
        with_token = client.post(
            "/api/v1/addresses",
            json={"username": _unique("t"), "domain": domain},
            headers={"X-API-Key": temp_token},
        )
        assert with_token.status_code == 200, with_token.text

        perm_token = _create_token(client, "private-perm", ("permanent.create",))["token"]
        with_perm = client.post(
            "/api/v1/permanent-addresses",
            json={"username": _unique("p"), "domain": domain},
            headers={"X-API-Key": perm_token},
        )
        assert with_perm.status_code == 200, with_perm.text

        wrong_scope = client.post(
            "/api/v1/permanent-addresses",
            json={"username": _unique("p"), "domain": domain},
            headers={"X-API-Key": temp_token},
        )
        assert wrong_scope.status_code == 403

    def test_private_wildcard_requires_a_token(self, client, db_session, monkeypatch):
        monkeypatch.setattr(settings, "DOMAINS", ["*.private.example"])
        monkeypatch.setattr(settings, "PRIVATE_DOMAINS", ["*.private.example"])

        assert client.get("/api/v1/domains").json()["domains"] == []

        domain = f"team.{uuid.uuid4().hex[:6]}.private.example"
        anon = client.post(
            "/api/v1/addresses",
            json={"username": _unique("t"), "domain": domain},
        )
        assert anon.status_code == 400
        # Not a word about the wildcard behind it: one guess under a private
        # wildcard used to tell what that wildcard is.
        assert '*.private.example' not in anon.json()['detail']

        token = _create_token(client, "private-wildcard", ("temp.create",))["token"]
        ok = client.post(
            "/api/v1/addresses",
            json={"username": _unique("t"), "domain": domain},
            headers={"X-API-Key": token},
        )
        assert ok.status_code == 200, ok.text
        assert ok.json()["email"].endswith(f"@{domain}")

    def test_private_domain_without_explicit_domain_uses_token(self, client, db_session, monkeypatch):
        domain = "tempmail.example.com"
        monkeypatch.setattr(settings, "PRIVATE_DOMAINS", [domain])
        token = _create_token(client, "private-default", ("temp.create",))["token"]

        res = client.post(
            "/api/v1/api/temp-addresses",
            json={},
            headers={"X-API-Key": token},
        )
        assert res.status_code == 200, res.text
        assert res.json()["email"].endswith(f"@{domain}")

    def test_private_flag_round_trips_through_admin(self, client, config_file, monkeypatch):
        res = client.patch(
            "/api/v1/admin/domains/tempmail.example.com",
            json={"private": True},
            headers=_admin_headers(),
        )
        assert res.status_code == 200, res.text
        assert res.json()["private"] is True
        assert res.json()["private_domains"] == ["tempmail.example.com"]

        saved = yaml.safe_load(io.open(config_file, encoding="utf-8"))
        assert saved["private_domains"] == ["tempmail.example.com"]

        # reload_settings() is a no-op under TESTING, so mirror the value the
        # production process would have picked up from the file.
        monkeypatch.setattr(settings, "PRIVATE_DOMAINS", ["tempmail.example.com"])
        listing = client.get("/api/v1/admin/domains", headers=_admin_headers()).json()
        row = next(d for d in listing["domains"] if d["domain"] == "tempmail.example.com")
        assert row["private"] is True

        res = client.patch(
            "/api/v1/admin/domains/tempmail.example.com",
            json={"private": False},
            headers=_admin_headers(),
        )
        assert res.status_code == 200, res.text
        assert res.json()["private"] is False
        saved = yaml.safe_load(io.open(config_file, encoding="utf-8"))
        assert saved["private_domains"] == []

    def test_private_and_disabled_are_independent(self, client, config_file):
        res = client.patch(
            "/api/v1/admin/domains/tempmail.example.com",
            json={"private": True, "enabled": False},
            headers=_admin_headers(),
        )
        assert res.status_code == 200, res.text
        assert res.json()["private"] is True
        assert res.json()["enabled"] is False

        saved = yaml.safe_load(io.open(config_file, encoding="utf-8"))
        assert saved["private_domains"] == ["tempmail.example.com"]
        assert saved["disabled_domains"] == ["tempmail.example.com"]

    def test_empty_state_patch_is_rejected(self, client, config_file):
        res = client.patch(
            "/api/v1/admin/domains/tempmail.example.com",
            json={},
            headers=_admin_headers(),
        )
        assert res.status_code == 422


class TestGlobalKeyIsFullAccess:
    """The old integration key is the global key: full admin access, unlike
    project tokens which can only create mailboxes."""

    def test_global_key_works_as_x_api_key(self, client, db_session):
        res = client.get(
            "/api/v1/admin/domains",
            headers={"X-API-Key": settings.INTEGRATION_API_KEY},
        )
        assert res.status_code == 200, res.text

    def test_global_key_works_as_bearer(self, client, db_session):
        res = client.get(
            "/api/v1/admin/domains",
            headers={"Authorization": f"Bearer {settings.INTEGRATION_API_KEY}"},
        )
        assert res.status_code == 200, res.text

    def test_global_key_can_change_settings(self, client, config_file):
        res = client.patch(
            "/api/v1/admin/domains/tempmail.example.com",
            json={"private": True},
            headers={"X-API-Key": settings.INTEGRATION_API_KEY},
        )
        assert res.status_code == 200, res.text
        assert res.json()["private"] is True

    def test_project_token_cannot_access_admin_api(self, client, db_session):
        created = _create_token(client, "creation-only", ("permanent.create", "temp.create"))
        token = created["token"]
        for headers in (
            {"X-API-Key": token},
            {"Authorization": f"Bearer {token}"},
        ):
            res = client.get("/api/v1/admin/domains", headers=headers)
            assert res.status_code == 401, (headers, res.status_code)

    def test_admin_token_is_not_accepted_as_x_api_key(self, client, db_session):
        res = client.get(
            "/api/v1/admin/domains",
            headers={"X-API-Key": settings.ADMIN_TOKEN},
        )
        assert res.status_code == 401
