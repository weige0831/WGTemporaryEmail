"""Security audit of 1.10.1: what was changed, and what must not come back.

Credentials written by hand, a config.yaml that cannot be read, a search with
a control character in it, a domain too long for an address, names of private
networks in the pool, and who changed the pool through the token API.
"""

import logging
import uuid
from types import SimpleNamespace

import pytest
import yaml
from fastapi import HTTPException

from app import runtime_config
from app.config import MIN_CREDENTIAL_LENGTH, enforce_credential_policy, settings
from app.models import Address
from app.routers import addresses
from app.short import domains as pool
from app.utils import MAX_SEARCH_LENGTH, escape_like, search_text

ADMIN = {"Authorization": "Bearer {}".format(settings.ADMIN_TOKEN)}


def _create_token(client, name, scopes):
    res = client.post("/api/v1/admin/tokens", json={"name": name, "scopes": list(scopes)}, headers=ADMIN)
    assert res.status_code == 201, res.text
    return res.json()["token"]


# ---------------------------------------------------------------------------
# Credentials written by hand in config.yaml
# ---------------------------------------------------------------------------

class TestCredentialsWrittenByHand:
    def test_a_short_token_or_key_is_switched_off(self, caplog):
        # One character under the ruled length, each.
        short_token, short_key = "T" * (MIN_CREDENTIAL_LENGTH - 1), "k" * (MIN_CREDENTIAL_LENGTH - 1)
        cfg = SimpleNamespace(
            ADMIN_TOKEN=short_token, INTEGRATION_API_KEY=short_key,
            SETUP_INITIALIZED=True, DATABASE_URL="sqlite:///:memory:",
        )
        with caplog.at_level(logging.ERROR):
            enforce_credential_policy(cfg)
        assert cfg.ADMIN_TOKEN == "" and cfg.INTEGRATION_API_KEY == ""
        # Said in the log, and neither of them written out.
        assert "admin.token is shorter than" in caplog.text
        assert "integration.api_key is shorter than" in caplog.text
        assert short_token not in caplog.text and short_key not in caplog.text

    def test_one_of_the_ruled_length_stays(self):
        token, key = "T" * MIN_CREDENTIAL_LENGTH, "k" * MIN_CREDENTIAL_LENGTH
        cfg = SimpleNamespace(
            ADMIN_TOKEN=token, INTEGRATION_API_KEY=key, SETUP_INITIALIZED=True, DATABASE_URL="sqlite:///:memory:",
        )
        enforce_credential_policy(cfg)
        assert cfg.ADMIN_TOKEN == token and cfg.INTEGRATION_API_KEY == key

    def test_nothing_is_set_before_the_setup_ran(self):
        cfg = SimpleNamespace(ADMIN_TOKEN="", INTEGRATION_API_KEY="", SETUP_INITIALIZED=False, DATABASE_URL="x" * 20)
        enforce_credential_policy(cfg)
        assert cfg.ADMIN_TOKEN == "" and cfg.INTEGRATION_API_KEY == ""


# ---------------------------------------------------------------------------
# A config.yaml that cannot be read
# ---------------------------------------------------------------------------

FULL = {"server": {"hostname": "mail.example.com"}, "admin": {"token": "x" * 32}, "database": {"url": "sqlite:///:memory:"}}


@pytest.fixture
def config_file(tmp_path, monkeypatch):
    path = tmp_path / "config.yaml"
    monkeypatch.setattr(settings, "CONFIG_PATH", str(path))
    runtime_config._LAST_GOOD.clear()
    yield path
    runtime_config._LAST_GOOD.clear()


class TestConfigFileThatCannotBeRead:
    def test_a_read_falls_back_to_what_the_process_read_before(self, config_file):
        config_file.write_text(yaml.safe_dump(FULL), encoding="utf-8")
        assert runtime_config.read_config() == FULL
        config_file.write_text("server: [unclosed", encoding="utf-8")
        assert runtime_config.read_config() == FULL

    def test_nothing_is_written_on_top_of_it_when_nothing_is_known(self, config_file, client, db_session):
        config_file.write_text("server: [unclosed", encoding="utf-8")
        assert runtime_config.read_config() == {}
        refused = client.put("/api/v1/admin/config", json={"maintenance": {"enabled": True}}, headers=ADMIN)
        assert refused.status_code == 503, refused.text
        # The file is left as it was, for the operator to repair.
        assert config_file.read_text(encoding="utf-8") == "server: [unclosed"

    def test_a_change_is_written_on_top_of_the_last_good_copy(self, config_file, client, db_session):
        config_file.write_text(yaml.safe_dump(FULL, sort_keys=False), encoding="utf-8")
        runtime_config.read_config()
        config_file.write_text("admin: {token: ", encoding="utf-8")
        saved = client.put("/api/v1/admin/config", json={"maintenance": {"enabled": True}}, headers=ADMIN)
        assert saved.status_code == 200, saved.text
        # Domains, admin token and database are still in the file.
        assert yaml.safe_load(config_file.read_text(encoding="utf-8")) == dict(FULL, maintenance={"enabled": True})

    def test_a_file_that_is_empty_is_not_one_that_cannot_be_read(self, config_file):
        config_file.write_text("", encoding="utf-8")
        assert runtime_config._file_is_broken() is False
        config_file.write_text("a: 1\nb: 2\n", encoding="utf-8")
        assert runtime_config._file_is_broken() is False
        config_file.write_text("- a\n- b\n", encoding="utf-8")
        assert runtime_config._file_is_broken() is True


# ---------------------------------------------------------------------------
# Searches and addresses
# ---------------------------------------------------------------------------

class TestSearchAndAddressBounds:
    def test_a_control_character_in_a_search_is_dropped(self):
        assert search_text("a\x00b\x1fc\x7fd") == "abcd"
        assert escape_like("a%b_\x00") == "a\\%b\\_"

    def test_a_search_is_cut_to_a_length(self):
        assert len(search_text("x" * (MAX_SEARCH_LENGTH + 50))) == MAX_SEARCH_LENGTH

    def test_the_mailbox_list_answers_a_search_with_a_nul_in_it(self, client, db_session):
        token = client.post("/api/v1/addresses").json()["token"]
        for path in ("/api/v1/{}/emails?search=%00abc", "/api/v1/{}/emails?search=ab%00"):
            assert client.get(path.format(token)).status_code == 200

    def test_the_admin_lists_answer_it_too(self, client, db_session):
        for path in ("/api/v1/admin/addresses?search=%00", "/api/v1/admin/emails?search=%00",
                     "/api/v1/admin/short/domains?search=%00", "/api/v1/admin/short/domains?search=%00&exact=true"):
            assert client.get(path, headers=ADMIN).status_code == 200

    def test_a_domain_too_long_for_an_address_is_refused_before_anything_is_stored(self, client, db_session, monkeypatch):
        monkeypatch.setattr(settings, "DOMAINS", ["*.example.com"])
        domain = ".".join(["a" * 60] * 4) + ".example.com"
        for path in ("/api/v1/addresses", "/api/v1/permanent-addresses", "/api/v1/api/temp-addresses"):
            res = client.post(path, json={"username": "someone", "domain": domain})
            assert res.status_code == 400, (path, res.text)
            assert "not a valid domain name" in res.json()["detail"]
        assert db_session.query(Address).count() == 0

    def test_an_address_on_a_name_email_validator_does_not_deliver_is_answered(self, client, db_session, monkeypatch):
        monkeypatch.setattr(settings, "DOMAINS", ["box.localhost"])
        res = client.post("/api/v1/addresses", json={"username": "somebody", "domain": "box.localhost"})
        assert res.status_code == 200, res.text
        assert res.json()["email"] == "somebody@box.localhost"

    def test_the_longest_name_and_domain_that_fit_are_taken(self, client, db_session, monkeypatch):
        monkeypatch.setattr(settings, "MAX_USERNAME_LENGTH", 1000)
        monkeypatch.setattr(settings, "DOMAINS", ["*.example.com"])
        # 189 + 1 + 64 = 254: the most an address may be long.
        domain = ".".join(["b" * 58, "b" * 58, "b" * 59]) + ".example.com"
        assert len(domain) == 189
        res = client.post("/api/v1/addresses", json={"username": "u" * 64, "domain": domain})
        assert res.status_code == 200, res.text
        assert len(res.json()["email"]) == 254
        # A name over 64 is refused whatever the setting says.
        too_long = client.post("/api/v1/addresses", json={"username": "u" * 65, "domain": domain})
        assert too_long.status_code == 422


# ---------------------------------------------------------------------------
# The alias route and the creation budget
# ---------------------------------------------------------------------------

class TestAliasRouteBudget:
    @pytest.fixture
    def asked(self, monkeypatch):
        seen = []

        def limit(request):
            seen.append(request.url.path)
            raise HTTPException(status_code=429, detail="Too many requests")

        monkeypatch.setattr(addresses, "create_address_rate_limit", limit)
        return seen

    def test_anonymous_creation_is_counted(self, client, db_session, asked):
        assert client.post("/api/v1/api/temp-addresses", json={}).status_code == 429
        assert asked == ["/api/v1/api/temp-addresses"]

    def test_a_token_is_not_held_to_it(self, client, db_session, asked):
        token = _create_token(client, "alias-%s" % uuid.uuid4().hex[:6], ("temp.create",))
        res = client.post("/api/v1/api/temp-addresses", json={}, headers={"X-API-Key": token})
        assert res.status_code == 200, res.text
        assert asked == []


# ---------------------------------------------------------------------------
# The pool
# ---------------------------------------------------------------------------

class TestPoolThroughTheTokenApi:
    def test_names_resolved_only_inside_a_network_are_not_taken(self):
        for name in ("redis.local", "metadata.google.internal", "kubernetes.default.svc.cluster.local",
                     "localhost.localdomain", "x.onion", "x.arpa", "printer.home", "single", "1.2.3.4"):
            assert pool.normalize_domain(name) is None, name
        for name in ("a.test", "a.example.com", "mail.example", "x.invalid", "sub.ipv64.net", "a.corp.example.com"):
            assert pool.normalize_domain(name) == name, name

    def test_one_is_refused_as_invalid_when_added(self, client, db_session):
        headers = {"X-API-Key": _create_token(client, "pool-%s" % uuid.uuid4().hex[:6], ("short.domains.manage",))}
        res = client.post("/api/v1/short/domains", json={"domains": ["a.test", "redis.local"]}, headers=headers)
        assert res.status_code == 200, res.text
        assert res.json()["added"] == 1 and res.json()["invalid_count"] == 1

    def test_every_change_names_its_token_in_the_log(self, client, db_session, caplog):
        token = _create_token(client, "pool-tools", ("short.domains.manage",))
        headers = {"X-API-Key": token}
        with caplog.at_level(logging.INFO, logger="app.short.router"):
            added = client.post("/api/v1/short/domains", json={"domains": ["a.test", "redis.local"]}, headers=headers)
            assert added.json()["added"] == 1
            off = client.patch("/api/v1/short/domains/a.test", json={"enabled": False}, headers=headers)
            assert off.status_code == 200
            assert client.post("/api/v1/short/domains/check", headers=headers).status_code == 200
            removed = client.delete("/api/v1/short/domains/a.test", headers=headers)
            assert removed.json()["removed"] is True
        lines = [line for line in caplog.text.splitlines() if "Short-domain API" in line]
        joined = "\n".join(lines)
        assert len(lines) == 4, joined
        for part in ('token "pool-tools"', "added 1 domain(s), 1 refused as invalid", "switched domain",
                     "off", "scheduled a check of", "removed domain", "with 0 mailbox(es)"):
            assert part in joined, part
        # The key itself is never written.
        assert token not in caplog.text

    def test_the_global_key_is_named_as_such(self, client, db_session, caplog):
        with caplog.at_level(logging.INFO, logger="app.short.router"):
            client.post("/api/v1/short/domains/check", headers={"X-API-Key": settings.INTEGRATION_API_KEY})
        assert "Short-domain API, token" in caplog.text
        assert settings.INTEGRATION_API_KEY not in caplog.text
