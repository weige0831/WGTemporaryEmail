"""Short-domain temp mail module.

Independent of the temp/permanent mailboxes: its own tables, queue, MX
checks, settings and endpoints. The regular endpoints must neither see nor
serve it, and a regular mailbox token must not open a short-domain mailbox
(or the other way round).
"""

import io
import os
import uuid
from functools import partial
from datetime import datetime, timedelta

import dns.exception
import dns.resolver
import pytest
import yaml
from sqlalchemy import event, select

from app.config import DEFAULT_SHORT_CATEGORIES, settings
from app.models import ShortAddress, ShortAttachment, ShortDomain, ShortEmail
from sqlalchemy import text as sql_text

from app.short import categories, common, domains, mailboxes, mxcheck, queue, worker
from app.runtime_config import apply_patch
from app.schemas.short import MAX_BATCH_IDS

ADMIN = {"Authorization": "Bearer {}".format(settings.ADMIN_TOKEN)}
WEB = {"X-Web-Client": "1"}
CREATE = "/api/v1/short/addresses"
ADMIN_ROOT = "/api/v1/admin/short"
# The regular interval (480 minutes by default), spread by a tenth up and down.
REGULAR_FROM, REGULAR_TO = timedelta(minutes=432), timedelta(minutes=528)


@pytest.fixture(autouse=True)
def _fresh_queue():
    """The queue's short-lived memory of a refusal and the cached list of the
    public page must not leak between tests."""
    queue.forget_refusal()
    categories.forget_offered()
    categories.forget_filed()
    common._schema['ok'] = False
    worker._unanswered.clear()
    yield
    queue.forget_refusal()
    categories.forget_offered()
    categories.forget_filed()
    common._schema['ok'] = False
    worker._unanswered.clear()


def _admin_headers():
    return dict(ADMIN)


def _create(client, headers=None):
    return client.post(CREATE, headers=headers or {})


def _create_token(client, name, scopes):
    res = client.post(
        "/api/v1/admin/tokens", json={"name": name, "scopes": list(scopes)}, headers=ADMIN,
    )
    assert res.status_code == 201, res.text
    return res.json()["token"]


def _domain(db, name, enabled=True, mx_ok=True, **kwargs):
    now = datetime.utcnow()
    values = dict(
        domain=name, enabled=enabled, mx_ok=mx_ok, created_at=now, last_taken_at=now,
        checked_at=now if mx_ok else None, next_check_at=now,
        # Stored as an import stores it: filed under the category list.
        category=categories.filing_of(name)[0], suffix=categories.filing_of(name)[1],
    )
    values.update(kwargs)
    row = ShortDomain(**values)
    db.add(row)
    db.commit()
    return row


def _mailbox(db, domain_row, email=None, age=timedelta(0), lifetime=timedelta(hours=12)):
    now = datetime.utcnow()
    row = ShortAddress(
        domain_id=domain_row.id, domain=domain_row.domain,
        email=email or f"{uuid.uuid4().hex[:8]}@{domain_row.domain}",
        token=uuid.uuid4().hex + uuid.uuid4().hex, created_at=now - age, expires_at=now - age + lifetime,
    )
    db.add(row)
    db.commit()
    return row


def _email(db, address, subject="Code", minutes_ago=0, size=100, **kwargs):
    row = ShortEmail(
        address_id=address.id, subject=subject, from_address="sender@example.org",
        to_address=address.email, raw_headers="Subject: Code\r\n", body_plain=f"plain {subject}",
        body_html=f"<p>{subject}</p>", raw_message=b"raw-" + subject.encode(), size_bytes=size,
        received_at=datetime.utcnow() - timedelta(minutes=minutes_ago), **kwargs,
    )
    db.add(row)
    db.commit()
    return row


def _queries_on(db, table):
    """Context that records the SQL statements sent over this session's engine."""
    statements = []

    def record(conn, cursor, statement, *args):
        statements.append(statement)

    class _Recorder:
        def __enter__(self):
            event.listen(db.get_bind(), "before_cursor_execute", record)
            return statements

        def __exit__(self, *exc):
            event.remove(db.get_bind(), "before_cursor_execute", record)

    return _Recorder()


# ---------------------------------------------------------------------------
# Queue
# ---------------------------------------------------------------------------

class TestQueue:
    def test_two_takes_per_domain_per_minute_then_429(self, client, db_session):
        _domain(db_session, "one.test")

        first, second = _create(client), _create(client)
        assert first.status_code == 200 and second.status_code == 200
        assert first.json()["email"].endswith("@one.test")
        assert first.json()["domain"] == "one.test"
        assert first.json()["token"] != second.json()["token"]

        third = _create(client)
        assert third.status_code == 429
        assert 1 <= int(third.headers["Retry-After"]) <= 60
        assert third.json()["detail"]["code"] == "quota_exhausted"
        assert third.json()["detail"]["retry_after"] == int(third.headers["Retry-After"])

    def test_quota_resets_at_the_next_natural_minute(self, client, db_session, monkeypatch):
        _domain(db_session, "one.test")
        minute = queue.current_minute()
        monkeypatch.setattr(queue, "current_minute", lambda: minute)
        monkeypatch.setattr(queue, "seconds_until_next_minute", lambda: 7)
        for _ in range(2):
            assert _create(client).status_code == 200
        assert _create(client).headers["Retry-After"] == "7"

        monkeypatch.setattr(queue, "current_minute", lambda: minute + 1)
        assert _create(client).status_code == 200
        row = db_session.query(ShortDomain).one()
        assert row.take_minute == minute + 1 and row.take_count == 1
        assert row.taken_total == 3

    def test_limit_comes_from_the_module_setting(self, client, db_session, monkeypatch):
        _domain(db_session, "one.test")
        monkeypatch.setattr(settings, "SHORT_TAKES_PER_MINUTE", 3)
        assert [_create(client).status_code for _ in range(4)] == [200, 200, 200, 429]

    def test_mailboxes_spread_over_the_least_recently_used_domain(self, client, db_session):
        _domain(db_session, "c.test")
        _domain(db_session, "a.test")
        _domain(db_session, "b.test")

        used = sorted(_create(client).json()["domain"] for _ in range(3))
        assert used == ["a.test", "b.test", "c.test"]

    def test_exhausted_answer_is_reused_without_touching_the_database(self, client, db_session, monkeypatch):
        _domain(db_session, "one.test")
        for _ in range(2):
            assert _create(client).status_code == 200
        assert _create(client).status_code == 429

        with _queries_on(db_session, "short_domains") as statements:
            assert _create(client).status_code == 429
        assert not [s for s in statements if "short_domains" in s]

    def test_a_stale_memo_lets_a_newly_ready_domain_through(self, client, db_session, monkeypatch):
        """Within the same minute, so the quota of the first domain is still
        used up and only the fresh domain can be taken."""
        _domain(db_session, "one.test")
        minute = queue.current_minute()
        monkeypatch.setattr(queue, "current_minute", lambda: minute)
        for _ in range(2):
            assert _create(client).status_code == 200
        assert _create(client).status_code == 429

        monkeypatch.setattr(queue, "EXHAUSTED_CACHE_SECONDS", 0)
        _domain(db_session, "two.test")
        assert _create(client).json()["domain"] == "two.test"

    def test_empty_pool_is_503_not_429(self, client, db_session):
        assert _create(client).status_code == 503

        _domain(db_session, "pending.test", mx_ok=False)
        _domain(db_session, "off.test", enabled=False)
        res = _create(client)
        assert res.status_code == 503 and res.json()["detail"]["code"] == "pool_empty"

    def test_lifetime_is_the_module_setting(self, client, db_session, monkeypatch):
        _domain(db_session, "one.test")
        monkeypatch.setattr(settings, "SHORT_LIFETIME_HOURS", 5)
        body = _create(client).json()
        lifetime = datetime.fromisoformat(body["expires_at"].replace("Z", "")) - \
            datetime.fromisoformat(body["created_at"].replace("Z", ""))
        assert lifetime == timedelta(hours=5)

    def test_request_cannot_choose_a_domain_or_username(self, client, db_session):
        _domain(db_session, "one.test")
        assert client.post(CREATE, json={"domain": "one.test"}).status_code == 422
        assert client.post(CREATE, json={"username": "bob"}).status_code == 422
        assert db_session.query(ShortAddress).count() == 0


class TestCreationAdmission:
    def test_anonymous_creation_follows_the_module_switch(self, client, db_session, monkeypatch):
        _domain(db_session, "one.test")
        monkeypatch.setattr(settings, "SHORT_ALLOW_API_CREATION", False)
        assert _create(client).status_code == 403
        assert _create(client, WEB).status_code == 200

        monkeypatch.setattr(settings, "SHORT_ALLOW_API_CREATION", True)
        assert _create(client).status_code == 200

    def test_api_key_needs_temp_create_and_the_switch(self, client, db_session, monkeypatch):
        _domain(db_session, "one.test")
        wrong = _create_token(client, "perm-only", ("permanent.create",))
        right = _create_token(client, "temp", ("temp.create",))

        assert _create(client, {"X-API-Key": wrong}).status_code == 403
        assert _create(client, {"X-API-Key": right}).status_code == 200

        monkeypatch.setattr(settings, "SHORT_ALLOW_API_CREATION", False)
        assert _create(client, {"X-API-Key": right}).status_code == 403
        assert _create(client, {"X-API-Key": "tms_unknown"}).status_code == 401

    def test_regular_creation_switch_does_not_govern_this_module(self, client, db_session, monkeypatch):
        _domain(db_session, "one.test")
        monkeypatch.setattr(settings, "ALLOW_API_CREATION", False)
        assert _create(client).status_code == 200


# ---------------------------------------------------------------------------
# Independence from the regular mailboxes
# ---------------------------------------------------------------------------

class TestIndependence:
    def test_regular_endpoints_do_not_see_the_module(self, client, db_session):
        _domain(db_session, "pool-a.test")
        assert "pool-a.test" not in client.get("/api/v1/domains").json()["domains"]
        # A regular mailbox cannot be created on a pool domain.
        assert client.post("/api/v1/addresses", json={"domain": "pool-a.test"}).status_code == 400

    def test_tokens_open_only_their_own_mailboxes(self, client, db_session):
        row = _domain(db_session, "one.test")
        short_token = _mailbox(db_session, row).token
        regular = client.post("/api/v1/addresses").json()

        assert client.get(f"/api/v1/{regular['token']}/emails").status_code == 200
        assert client.get(f"/api/v1/short/{regular['token']}/info").status_code == 404
        assert client.get(f"/api/v1/short/{short_token}/info").status_code == 200
        assert client.get(f"/api/v1/{short_token}/emails").status_code == 404

    def test_regular_admin_lists_do_not_count_the_module(self, client, db_session):
        row = _domain(db_session, "one.test")
        address = _mailbox(db_session, row, email="zq7v-only-short@one.test")
        _email(db_session, address, subject="zq7v-only-short subject")
        client.post("/api/v1/addresses")

        for path in ("addresses", "emails"):
            res = client.get(f"/api/v1/admin/{path}", params={"search": "zq7v-only-short"}, headers=ADMIN)
            assert res.status_code == 200, res.text
            assert res.json()["total"] == 0, path


# ---------------------------------------------------------------------------
# Domain pool
# ---------------------------------------------------------------------------

class TestDomainPool:
    def test_add_normalizes_and_reports_every_outcome(self, client, db_session):
        res = client.post(
            f"{ADMIN_ROOT}/domains",
            json={"domains": [
                " One.Test. ", "one.test", "two.test,three.test", "four.test;five.test",
                "*.wild.test", "localhost", "192.0.2.1", "under_score.test", "  ", "six.test",
            ]},
            headers=ADMIN,
        )
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["added"] == 6          # one, two, three, four, five, six
        assert body["duplicates"] == 1
        assert body["invalid_count"] == 4
        assert {item["domain"] for item in body["invalid"]} == {
            "*.wild.test", "localhost", "192.0.2.1", "under_score.test",
        }
        assert sorted(d for (d,) in db_session.query(ShortDomain.domain)) == [
            "five.test", "four.test", "one.test", "six.test", "three.test", "two.test",
        ]
        # New domains wait for their first check before the queue uses them.
        assert db_session.query(ShortDomain).filter(ShortDomain.mx_ok.is_(True)).count() == 0
        assert _create(client).status_code == 503

    def test_adding_again_skips_existing_names(self, client, db_session):
        assert client.post(f"{ADMIN_ROOT}/domains", json={"domains": ["a.test"]}, headers=ADMIN).json()["added"] == 1
        again = client.post(f"{ADMIN_ROOT}/domains", json={"domains": ["a.test", "b.test"]}, headers=ADMIN).json()
        assert (again["added"], again["duplicates"]) == (1, 1)

    def test_pool_size_is_capped(self, client, db_session, monkeypatch):
        monkeypatch.setattr(domains, "MAX_TOTAL_DOMAINS", 2)
        body = client.post(
            f"{ADMIN_ROOT}/domains", json={"domains": ["a.test", "b.test", "c.test"]}, headers=ADMIN,
        ).json()
        assert (body["added"], body["limited"]) == (2, 1)

    def test_add_requires_admin(self, client, db_session):
        assert client.post(f"{ADMIN_ROOT}/domains", json={"domains": ["a.test"]}).status_code == 401

    def test_list_filters_and_paginates_in_the_database(self, client, db_session):
        _domain(db_session, "ready-a.test")
        _domain(db_session, "pending-a.test", mx_ok=False)
        # Left over from before the check worked the switch: on, with a failed check.
        _domain(db_session, "legacy-a.test", mx_ok=False, checked_at=datetime.utcnow(), check_error="no MX")
        # Switched off by the check, and switched off by the operator.
        _domain(
            db_session, "auto-a.test", enabled=False, mx_ok=False, auto_disabled=True,
            checked_at=datetime.utcnow(), check_error="no MX",
        )
        _domain(db_session, "off-a.test", enabled=False)

        def listing(**params):
            res = client.get(f"{ADMIN_ROOT}/domains", params=params, headers=ADMIN)
            assert res.status_code == 200, res.text
            return res.json()

        all_rows = listing()
        assert all_rows["total"] == 5 and [r["domain"] for r in all_rows["items"]] == sorted(
            r["domain"] for r in all_rows["items"]
        )
        # Alphabetical: auto-a, legacy-a, off-a, pending-a, ready-a.
        assert [r["status"] for r in all_rows["items"]] == [
            "mx_failed", "mx_failed", "disabled", "pending", "ready",
        ]
        # The list tells the two kinds of "MX wrong" and of "off" apart.
        assert [(r["domain"], r["enabled"], r["auto_disabled"]) for r in all_rows["items"]] == [
            ("auto-a.test", False, True), ("legacy-a.test", True, False), ("off-a.test", False, False),
            ("pending-a.test", True, False), ("ready-a.test", True, False),
        ]
        assert [r["domain"] for r in listing(status="pending")["items"]] == ["pending-a.test"]
        assert [r["domain"] for r in listing(status="mx_failed")["items"]] == ["auto-a.test", "legacy-a.test"]
        assert [r["domain"] for r in listing(status="disabled")["items"]] == ["off-a.test"]
        assert listing(status="ready")["items"][0]["mx_ok"] is True
        assert listing(search="pending")["total"] == 1

        page = listing(per_page=3)
        assert len(page["items"]) == 3 and page["has_next"] is True
        assert listing(per_page=3, page=2)["has_next"] is False
        assert client.get(f"{ADMIN_ROOT}/domains", params={"status": "bogus"}, headers=ADMIN).status_code == 422

    def test_take_count_is_reported_for_the_current_minute_only(self, client, db_session):
        row = _domain(db_session, "one.test")
        row.take_minute, row.take_count = queue.current_minute(), 2
        db_session.commit()
        assert client.get(f"{ADMIN_ROOT}/domains", headers=ADMIN).json()["items"][0]["take_count"] == 2

        row.take_minute -= 1
        db_session.commit()
        assert client.get(f"{ADMIN_ROOT}/domains", headers=ADMIN).json()["items"][0]["take_count"] == 0

    def test_switch_off_removes_a_domain_from_the_queue(self, client, db_session):
        row = _domain(db_session, "one.test")
        _domain(db_session, "two.test")

        off = client.patch(f"{ADMIN_ROOT}/domains/{row.id}", json={"enabled": False}, headers=ADMIN)
        assert off.status_code == 200 and off.json()["status"] == "disabled"
        assert off.json()["enabled"] is False and off.json()["auto_disabled"] is False
        assert _create(client).json()["domain"] == "two.test"

    def test_switch_on_goes_back_through_the_mx_check(self, client, db_session):
        row = _domain(db_session, "one.test", enabled=False, mx_ok=True)
        before = datetime.utcnow()

        on = client.patch(f"{ADMIN_ROOT}/domains/{row.id}", json={"enabled": True}, headers=ADMIN)
        assert on.json()["status"] == "pending"
        db_session.refresh(row)
        assert row.enabled is True and row.mx_ok is False
        assert row.next_check_at <= datetime.utcnow() and row.next_check_at >= before
        assert _create(client).status_code == 503

    def test_manual_check_and_batch_actions(self, client, db_session):
        a = _domain(db_session, "a.test", mx_ok=False)
        b = _domain(db_session, "b.test", mx_ok=False)
        c = _domain(db_session, "c.test", mx_ok=False)
        for row in (a, b, c):
            row.next_check_at = datetime.utcnow() + timedelta(hours=1)
        db_session.commit()

        scheduled = client.post(f"{ADMIN_ROOT}/domains/check", json={"ids": [a.id, b.id]}, headers=ADMIN)
        assert scheduled.json()["scheduled"] == 2
        db_session.refresh(a)
        db_session.refresh(c)
        assert a.next_check_at <= datetime.utcnow() < c.next_check_at

        every = client.post(f"{ADMIN_ROOT}/domains/check", headers=ADMIN)
        assert every.json()["scheduled"] == 3

        # A domain the check switched off can be re-checked at once; one the
        # operator switched off is never checked.
        auto = _domain(db_session, "auto.test", enabled=False, mx_ok=False, auto_disabled=True)
        auto.next_check_at = datetime.utcnow() + timedelta(hours=1)
        db_session.commit()
        assert client.post(f"{ADMIN_ROOT}/domains/check", json={"ids": [auto.id, c.id]}, headers=ADMIN).json()[
            "scheduled"] == 2
        assert client.post(f"{ADMIN_ROOT}/domains/check", headers=ADMIN).json()["scheduled"] == 4

        disabled = client.post(
            f"{ADMIN_ROOT}/domains/batch", json={"ids": [a.id], "action": "disable"}, headers=ADMIN,
        )
        assert disabled.json() == {"action": "disable", "affected": 1, "affected_mailboxes": 0}
        enabled = client.post(
            f"{ADMIN_ROOT}/domains/batch", json={"ids": [a.id], "action": "enable"}, headers=ADMIN,
        )
        assert enabled.json()["affected"] == 1

    def test_deleting_a_domain_removes_its_mailboxes_and_mail(self, client, db_session):
        gone, kept = _domain(db_session, "gone.test"), _domain(db_session, "kept.test")
        dead_mailbox = _mailbox(db_session, gone)
        _email(db_session, dead_mailbox)
        _email(db_session, dead_mailbox)
        kept_mailbox = _mailbox(db_session, kept)
        _email(db_session, kept_mailbox)

        res = client.delete(f"{ADMIN_ROOT}/domains/{gone.id}", headers=ADMIN)
        assert res.json() == {"removed": True, "affected_mailboxes": 1}
        assert db_session.query(ShortDomain).count() == 1
        assert db_session.query(ShortAddress).count() == 1
        assert db_session.query(ShortEmail).count() == 1

        assert client.delete(f"{ADMIN_ROOT}/domains/{gone.id}", headers=ADMIN).status_code == 404

    def test_stats(self, client, db_session):
        _domain(db_session, "ready.test", take_minute=queue.current_minute(), take_count=2, taken_total=7)
        _domain(db_session, "ready2.test", taken_total=1)
        _domain(db_session, "pending.test", mx_ok=False)
        _domain(db_session, "off.test", enabled=False)
        # One the check switched off and one left on with a failed check: both are "MX wrong".
        _domain(db_session, "auto.test", enabled=False, mx_ok=False, auto_disabled=True, checked_at=datetime.utcnow())
        _domain(db_session, "legacy.test", mx_ok=False, checked_at=datetime.utcnow())
        _mailbox(db_session, db_session.query(ShortDomain).filter_by(domain="ready.test").one())
        _mailbox(db_session, db_session.query(ShortDomain).filter_by(domain="ready.test").one(), age=timedelta(hours=20))

        res = client.get(f"{ADMIN_ROOT}/stats", headers=ADMIN)
        assert res.status_code == 200, res.text
        body = res.json()
        assert (body["domains_total"], body["domains_ready"], body["domains_pending"]) == (6, 2, 1)
        assert (body["domains_mx_failed"], body["domains_disabled"]) == (2, 1)
        assert (body["takes_limit"], body["takes_used"], body["takes_capacity"]) == (2, 2, 4)
        assert body["mailboxes_active"] == 1
        assert body["address_lifetime_hours"] == 12 and body["mx_check_minutes"] == 480


class TestTokenDomainApi:
    def test_needs_the_short_domains_scope(self, client, db_session):
        assert client.get("/api/v1/short/domains").status_code == 401
        other = _create_token(client, "temp", ("temp.create",))
        assert client.get("/api/v1/short/domains", headers={"X-API-Key": other}).status_code == 403

        own = _create_token(client, "pool", ("short.domains.manage",))
        assert client.get("/api/v1/short/domains", headers={"X-API-Key": own}).status_code == 200
        # The global key carries every scope.
        assert client.get(
            "/api/v1/short/domains", headers={"X-API-Key": settings.INTEGRATION_API_KEY},
        ).status_code == 200

    def test_add_list_toggle_check_delete(self, client, db_session):
        headers = {"X-API-Key": _create_token(client, "pool", ("short.domains.manage",))}

        added = client.post("/api/v1/short/domains", json={"domains": ["a.test", "b.test"]}, headers=headers)
        assert added.json()["added"] == 2
        listed = client.get("/api/v1/short/domains", headers=headers).json()
        assert [r["domain"] for r in listed["items"]] == ["a.test", "b.test"]

        off = client.patch("/api/v1/short/domains/A.TEST.", json={"enabled": False}, headers=headers)
        assert off.status_code == 200 and off.json()["status"] == "disabled"
        assert client.patch(
            "/api/v1/short/domains/missing.test", json={"enabled": True}, headers=headers,
        ).status_code == 404

        assert client.post("/api/v1/short/domains/check", headers=headers).json()["scheduled"] == 1

        removed = client.delete("/api/v1/short/domains/a.test", headers=headers)
        assert removed.json() == {"removed": True, "affected_mailboxes": 0}
        assert client.delete("/api/v1/short/domains/a.test", headers=headers).status_code == 404


# ---------------------------------------------------------------------------
# Categories
# ---------------------------------------------------------------------------

@pytest.fixture
def config_file():
    """A writable config.yaml at settings.CONFIG_PATH for the test that saves one."""
    path = settings.CONFIG_PATH
    directory = os.path.dirname(path)
    if directory:
        os.makedirs(directory, exist_ok=True)
    original = io.open(path, encoding="utf-8").read() if os.path.exists(path) else None
    data = {
        "domains": ["tempmail.example.com"],
        "admin": {"token": settings.ADMIN_TOKEN},
        "integration": {"api_key": settings.INTEGRATION_API_KEY},
        "server": {"hostname": "mx.tempmail.example.com", "docs_enabled": True},
        "database": {"url": "sqlite:///:memory:", "pool_size": 5},
        "setup": {"initialized": True},
    }
    with io.open(path, "w", encoding="utf-8", newline="\n") as f:
        yaml.safe_dump(data, f, sort_keys=False)
    yield path
    if original is None:
        for name in (path, path + ".bak"):
            if os.path.exists(name):
                os.remove(name)
    else:
        with io.open(path, "w", encoding="utf-8", newline="\n") as f:
            f.write(original)


class TestCategories:
    # One domain per suffix of the default list, and one in no category.
    POOL = (
        ("a.ipv64.net", "ipv64"), ("b.home64.de", "ipv64"), ("c.ipv64.de", "ipv64"),
        ("d.us.ci", "dnshe"), ("e.cc.cd", "dnshe"), ("f.ccwu.cc", "dnshe"),
        ("g.ddns.ge", "dnshe"), ("h.kz.ci", "dnshe"), ("i.xyz.ci", "dnshe"),
        ("j.de5.net", "dnshe"),
        ("k.accesscam.org", "Dynu"), ("l.camdvr.org", "Dynu"), ("m.ddnsgeek.com", "Dynu"),
        ("n.freeddns.org", "Dynu"), ("o.gleeze.com", "Dynu"), ("p.kozow.com", "Dynu"),
        ("q.ooguy.com", "Dynu"),
        ("r.dynv6.net", "dynv6"),
        ("plain.example", None),
    )

    def _pool(self, db):
        for name, _ in self.POOL:
            _domain(db, name)
        _domain(db, "off.ipv64.net", enabled=False)
        # Ends with a suffix of two categories: the first one in the list wins.
        _domain(db, "x.us.ci.ipv64.net")

    def _listing(self, client, **params):
        res = client.get(f"{ADMIN_ROOT}/domains", params=params, headers=ADMIN)
        assert res.status_code == 200, res.text
        return res.json()

    @staticmethod
    def _names(body):
        return [row["domain"] for row in body["items"]]

    def test_a_domain_belongs_to_the_first_category_a_suffix_of_which_it_ends_with(self):
        classify = categories.category_of
        for name, expected in self.POOL:
            assert classify(name) == expected, name
        # Any depth, and the suffix itself.
        assert classify("a.b.ipv64.net") == "ipv64" and classify("ipv64.net") == "ipv64"
        assert classify("deep.xyz.ci") == "dnshe" and classify("axyz.ci") is None
        assert classify("a.b.de5.net") == "dnshe" and classify("de5.net") == "dnshe"
        assert classify("a.accesscam.org") == "Dynu" and classify("ooguy.com") == "Dynu"
        # On a dot boundary only: the letters of a suffix elsewhere in the name
        # do not count, which is what telling the ending apart is for.
        assert classify("xipv64.net") is None
        assert classify("status.circle") is None            # contains "us.ci"
        assert classify("a.us.ci.example") is None          # us.ci, but not at the end
        assert classify("x.us.ci.ipv64.net") == "ipv64"     # ends with ipv64.net, not with us.ci
        assert classify("cide5.net") is None                # de5.net, but "ci" is not a dot
        assert classify("deep.ddnsgeek.com") == "Dynu"      # ddnsgeek.com, not ddns.ge
        assert classify("a.dynv6.net") == "dynv6" and classify("dynv6.net") == "dynv6"
        assert classify("A.IPV64.NET") == "ipv64"
        assert classify("") is None

    def test_every_row_says_its_category(self, client, db_session):
        self._pool(db_session)
        rows = {row["domain"]: row["category"] for row in self._listing(client, per_page=100)["items"]}
        assert rows["a.ipv64.net"] == "ipv64" and rows["i.xyz.ci"] == "dnshe"
        assert rows["plain.example"] is None and rows["x.us.ci.ipv64.net"] == "ipv64"
        # Switching a domain on answers with the same shape.
        off = db_session.query(ShortDomain).filter_by(domain="off.ipv64.net").one()
        res = client.patch(f"{ADMIN_ROOT}/domains/{off.id}", json={"enabled": True}, headers=ADMIN)
        assert res.status_code == 200 and res.json()["category"] == "ipv64"

    def test_the_list_filters_by_category_and_by_suffix(self, client, db_session):
        self._pool(db_session)
        listing, names = partial(self._listing, client), self._names
        assert listing()["total"] == 21
        assert names(listing(category="ipv64")) == [
            "a.ipv64.net", "b.home64.de", "c.ipv64.de", "off.ipv64.net", "x.us.ci.ipv64.net",
        ]
        assert names(listing(category="dnshe")) == [
            "d.us.ci", "e.cc.cd", "f.ccwu.cc", "g.ddns.ge", "h.kz.ci", "i.xyz.ci", "j.de5.net",
        ]
        assert names(listing(category="Dynu")) == [
            "k.accesscam.org", "l.camdvr.org", "m.ddnsgeek.com", "n.freeddns.org", "o.gleeze.com",
            "p.kozow.com", "q.ooguy.com",
        ]
        assert names(listing(category="dynv6")) == ["r.dynv6.net"]
        # The letters of another category's suffix, in the middle: not that one.
        assert listing(category="dnshe", suffix="ddnsgeek.com")["total"] == 0
        assert names(listing(uncategorized="true")) == ["plain.example"]
        # The search looks for a part of the name, the suffix filter for its ending.
        assert names(listing(category="ipv64", search="home64")) == ["b.home64.de"]
        assert listing(search="us.ci")["total"] == 2        # x.us.ci.ipv64.net contains it too
        assert names(listing(suffix="us.ci")) == ["d.us.ci"]
        assert names(listing(suffix="ipv64.net")) == ["a.ipv64.net", "off.ipv64.net", "x.us.ci.ipv64.net"]
        # A suffix on its own, within a category, and as a person may type it.
        assert names(listing(suffix="home64.de")) == ["b.home64.de"]
        assert names(listing(category="ipv64", suffix="home64.de")) == ["b.home64.de"]
        assert listing(category="dnshe", suffix="home64.de")["total"] == 0
        assert listing(suffix=" IPV64.NET ")["total"] == 3
        # A suffix that is in no category narrows the same way.
        assert names(listing(suffix="xyz.ci")) == ["i.xyz.ci"]
        assert names(listing(suffix="example")) == ["plain.example"]
        assert names(listing(category="ipv64", status="disabled")) == ["off.ipv64.net"]
        for bad in ("*", "a b", "%", "x" * 64):
            res = client.get(f"{ADMIN_ROOT}/domains", params={"suffix": bad}, headers=ADMIN)
            assert res.status_code == 422, (bad, res.status_code)

    def test_an_unknown_category_is_a_422(self, client, db_session):
        self._pool(db_session)
        for params in (
            {"category": "nope"}, {"category": "dynu"}, {"category": "ipv64", "uncategorized": "true"},
            {"category": ["a", "b"]},
        ):
            res = client.get(f"{ADMIN_ROOT}/domains", params=params, headers=ADMIN)
            assert res.status_code == 422, (params, res.status_code)

    def test_exact_search_is_one_domain(self, client, db_session):
        _domain(db_session, "a.ipv64.net")
        _domain(db_session, "xa.ipv64.net")
        _domain(db_session, "a.ipv64.net.example")
        assert self._listing(client, search="a.ipv64.net")["total"] == 3
        # The whole name, in capitals and with spaces around it.
        exact = self._listing(client, search=" A.IPV64.NET ", exact="true")
        assert self._names(exact) == ["a.ipv64.net"] and exact["total"] == 1
        assert self._listing(client, search="nothing.example", exact="true")["total"] == 0

    def test_stats_count_every_category_and_suffix(self, client, db_session):
        self._pool(db_session)
        body = client.get(f"{ADMIN_ROOT}/stats", headers=ADMIN).json()
        assert body["domains_total"] == 21 and body["uncategorized"] == 1
        assert [c["name"] for c in body["categories"]] == ["ipv64", "dnshe", "Dynu", "dynv6"]
        ipv64, dnshe, dynu, dynv6 = body["categories"]
        assert (ipv64["total"], ipv64["ready"]) == (5, 4)      # off.ipv64.net is switched off
        assert ipv64["suffixes"] == ["ipv64.net", "home64.de", "ipv64.de"]
        assert ipv64["suffix_counts"] == [
            {"suffix": "ipv64.net", "total": 3}, {"suffix": "home64.de", "total": 1},
            {"suffix": "ipv64.de", "total": 1},
        ]
        assert (dnshe["total"], dnshe["ready"]) == (7, 7)
        assert dnshe["suffixes"] == DEFAULT_SHORT_CATEGORIES[1]["suffixes"]
        # x.us.ci.ipv64.net is already claimed by ipv64, so us.ci counts one domain here.
        assert [s["total"] for s in dnshe["suffix_counts"]] == [1] * 7
        assert (dynu["total"], dynu["ready"]) == (7, 7)
        assert dynu["suffixes"] == DEFAULT_SHORT_CATEGORIES[2]["suffixes"]
        assert [s["total"] for s in dynu["suffix_counts"]] == [1] * 7
        assert (dynv6["total"], dynv6["ready"]) == (1, 1)
        assert dynv6["suffixes"] == DEFAULT_SHORT_CATEGORIES[3]["suffixes"]

    def test_the_token_api_filters_the_same_way(self, client, db_session):
        self._pool(db_session)
        headers = {"X-API-Key": _create_token(client, "pool", ("short.domains.manage",))}
        base = "/api/v1/short/domains"
        res = client.get(base, params={"category": "ipv64", "suffix": "home64.de"}, headers=headers)
        assert res.status_code == 200 and self._names(res.json()) == ["b.home64.de"]
        assert client.get(base, params={"category": "nope"}, headers=headers).status_code == 422
        assert client.get(base, params={"suffix": "*"}, headers=headers).status_code == 422
        outside = client.get(base, params={"uncategorized": "true"}, headers=headers).json()
        assert self._names(outside) == ["plain.example"]

    def test_the_list_follows_the_category_list_in_the_settings(self, client, db_session, monkeypatch):
        _domain(db_session, "one.own.test")
        _domain(db_session, "two.other.test")
        listing, names = partial(self._listing, client), self._names
        monkeypatch.setattr(settings, "SHORT_CATEGORIES", [{"name": "own", "suffixes": ["own.test"]}])
        assert names(listing(category="own")) == ["one.own.test"]
        assert names(listing(uncategorized="true")) == ["two.other.test"]
        assert client.get(
            f"{ADMIN_ROOT}/domains", params={"category": "ipv64"}, headers=ADMIN,
        ).status_code == 422
        # No categories at all: every domain is in none, and the page still gets its counts.
        monkeypatch.setattr(settings, "SHORT_CATEGORIES", [])
        assert names(listing(uncategorized="true")) == ["one.own.test", "two.other.test"]
        body = client.get(f"{ADMIN_ROOT}/stats", headers=ADMIN).json()
        assert body["categories"] == [] and body["uncategorized"] == 2

    def test_a_malformed_list_falls_back_to_the_default(self, client, db_session, monkeypatch):
        _domain(db_session, "a.ipv64.net")
        for broken in ("ipv64", [{"name": "a"}], [{"name": "a", "suffixes": []}]):
            monkeypatch.setattr(settings, "SHORT_CATEGORIES", broken)
            assert categories.categories() == DEFAULT_SHORT_CATEGORIES
            assert [row["category"] for row in self._listing(client)["items"]] == ["ipv64"]

    def test_the_sql_filters_read_the_stored_filing_and_run_on_postgresql(self):
        """The filters of the list only run on PostgreSQL in production (the
        tests use SQLite), so they are compiled with that dialect too. The
        rule was applied when the domains were filed: a category and the
        domains in none are one comparison each; a suffix of the list is one
        too, and any other ending is matched on the name."""
        from sqlalchemy.dialects import postgresql

        cats = categories.validate_categories(DEFAULT_SHORT_CATEGORIES)
        compile_ = lambda condition: str(
            select(ShortDomain.id).where(condition).compile(dialect=postgresql.dialect())
        )
        for category in cats:
            sql = compile_(categories.category_condition(category['name'], cats))
            assert "short_domains.category = %(category_1)s" in sql, sql
            assert ' LIKE ' not in sql, sql
        assert categories.category_condition("no such category", cats) is None
        assert compile_(categories.uncategorized_condition(cats)).endswith(
            "WHERE short_domains.category = %(category_1)s"
        )
        # A suffix of the list: the stored suffix. Any other ending: LIKE,
        # with no wildcard behind it (names are stored in lower case).
        listed = compile_(categories.suffix_condition("ipv64.net", cats))
        assert "short_domains.suffix = %(suffix_1)s" in listed, listed
        other = compile_(categories.suffix_condition("example", cats))
        assert "short_domains.domain = %(domain_1)s OR short_domains.domain LIKE %(domain_2)s" in other, other
        assert "ESCAPE '\\\\'" in other and 'ILIKE' not in other, other

        # The filing statement only runs on PostgreSQL as well.
        class FakeSession:
            def __init__(self):
                self.statements = []

            def get_bind(self):
                dialect = type('Dialect', (), {'name': 'postgresql'})()
                return type('Bind', (), {'dialect': dialect})()

            def execute(self, statement, params):
                self.statements.append((str(statement.compile(dialect=postgresql.dialect())), params))

        session = FakeSession()
        rows = [{'id': index, 'category': 'ipv64', 'suffix': 'ipv64.net'} for index in range(3)]
        categories._store_filing(session, rows)
        assert len(session.statements) == 1
        sql, params = session.statements[0]
        assert 'FROM unnest(%(ids)s ::integer[], %(categories)s ::text[], %(suffixes)s ::text[])' in sql, sql
        assert 'SET category = f.category' in sql and 'suffix = f.suffix' in sql, sql
        assert 'WHERE d.id = f.id' in sql, sql
        assert params == {
            'ids': [0, 1, 2], 'categories': ['ipv64'] * 3, 'suffixes': ['ipv64.net'] * 3,
        }

    def test_the_stats_agree_with_the_lists(self, client, db_session):
        """The stats file the names in Python and the lists filter them in
        SQL: both must say the same about every part of the pool."""
        self._pool(db_session)
        listing, names = partial(self._listing, client), self._names
        stats = client.get(f"{ADMIN_ROOT}/stats", headers=ADMIN).json()
        listed = {c['name']: c for c in stats['categories']}
        for category in DEFAULT_SHORT_CATEGORIES:
            counted = listed[category['name']]
            assert counted['total'] == listing(category=category['name'])['total']
            assert counted['ready'] == listing(category=category['name'], status='ready')['total']
            for item in counted['suffix_counts']:
                found = listing(category=category['name'], suffix=item['suffix'])['total']
                assert item['total'] == found, (category['name'], item['suffix'], item['total'], found)
        assert stats['uncategorized'] == listing(uncategorized='true')['total']
        # The status of the public page says the same about what is ready.
        offered = {c['name']: c['suffixes'] for c in client.get('/api/v1/short/status').json()['categories']}
        for category in DEFAULT_SHORT_CATEGORIES:
            with_ready = [
                item['suffix'] for item in listed[category['name']]['suffix_counts']
                if listing(category=category['name'], suffix=item['suffix'], status='ready')['total']
            ]
            assert offered.get(category['name'], []) == with_ready

    def test_names_are_stored_in_lower_case_so_the_filters_can_match_with_like(self, client, db_session):
        res = client.post(f"{ADMIN_ROOT}/domains", json={"domains": ["MiXeD.Example."]}, headers=ADMIN)
        assert res.status_code == 200 and res.json()["added"] == 1, res.text
        # What is typed is lowered too, so a name stored lowered is found.
        assert self._names(self._listing(client, search="MIXED")) == ["mixed.example"]
        assert self._names(self._listing(client, suffix="EXAMPLE")) == ["mixed.example"]

    def test_saving_the_category_list(self, client, config_file):
        def saving(categories_value):
            return client.put("/api/v1/admin/config", json={"shortmail": {"categories": categories_value}}, headers=ADMIN)

        def saved():
            return client.get("/api/v1/admin/config", headers=ADMIN).json()["config"]["shortmail"]["categories"]

        res = saving([{"name": " Own ", "suffixes": ["One.EXAMPLE", "one.example", "two.example"]}])
        assert res.status_code == 200, res.text
        assert saved() == [{"name": "Own", "suffixes": ["one.example", "two.example"]}]

        # The shape of 1.6.20 (keywords) is still read, and written back in the new one.
        assert saving([{"name": "old", "keywords": ["a.TEST"]}]).status_code == 200
        assert saved() == [{"name": "old", "suffixes": ["a.test"]}]

        for broken in (
            "ipv64", [{"name": "a"}], [{"name": "a", "suffixes": [], "extra": 1}],
            [{"name": "a b", "suffixes": ["x"]}], [{"name": "a", "suffixes": ["*"]}],
            [{"name": "a", "suffixes": ["x y"]}], [{"name": "a", "suffixes": []}],
            [{"name": "a", "suffixes": ["x"]}, {"name": "a", "suffixes": ["y"]}],
            [{"name": "a", "suffixes": ["x" * 64]}],
            [{"name": "a", "suffixes": ["x"], "keywords": ["y"]}],
        ):
            res = saving(broken)
            assert res.status_code == 400, (broken, res.text)
        # A rejected list is not written.
        assert saved() == [{"name": "old", "suffixes": ["a.test"]}]

    def test_the_patch_stores_the_list_cleaned(self):
        config = {}
        apply_patch(config, {"shortmail": {"categories": [
            {"name": "own", "keywords": [" TWO.example ", "two.example", "Three.Example"]},
        ]}})
        assert config["shortmail"]["categories"] == [
            {"name": "own", "suffixes": ["two.example", "three.example"]},
        ]


class TestNarrowedCreation:
    """A creation request may ask for one category, for domains ending in one
    suffix, or for the domains in no category; the queue and the quota work
    the same within that part."""

    NAMES = ("a.ipv64.net", "b.ipv64.net", "c.home64.de", "d.us.ci", "plain.example")

    def _pool(self, db):
        for name in self.NAMES:
            _domain(db, name)

    @staticmethod
    def _create(client, **body):
        return client.post(CREATE, json=body, headers=WEB)

    @staticmethod
    def _used(db):
        return sorted(row.domain for row in db.query(ShortAddress).all())

    def test_a_category_picks_only_its_domains_and_spreads_them(self, client, db_session):
        self._pool(db_session)
        answers = [self._create(client, category="ipv64") for _ in range(6)]
        assert [a.status_code for a in answers] == [200] * 6
        assert {a.json()["category"] for a in answers} == {"ipv64"}
        # Three domains, two mailboxes each per minute, spread over all of them.
        assert self._used(db_session) == ["a.ipv64.net"] * 2 + ["b.ipv64.net"] * 2 + ["c.home64.de"] * 2
        seventh = self._create(client, category="ipv64")
        assert seventh.status_code == 429 and 1 <= int(seventh.headers["Retry-After"]) <= 60
        assert seventh.json()["detail"]["code"] == "quota_exhausted"
        assert 'in the category "ipv64"' in seventh.json()["detail"]["message"]
        # The refusal names what it was about, for a page to say in its own words.
        assert seventh.json()["detail"]["category"] == "ipv64" and "suffix" not in seventh.json()["detail"]
        # The rest of the pool is untouched by that, and stays available.
        after = self._create(client)
        assert after.status_code == 200 and after.json()["domain"] in ("d.us.ci", "plain.example")

    def test_a_suffix_picks_the_domains_ending_with_it(self, client, db_session):
        self._pool(db_session)
        two = [self._create(client, suffix="home64.de") for _ in range(2)]
        assert [r.json()["domain"] for r in two] == ["c.home64.de"] * 2
        assert self._create(client, suffix="home64.de").status_code == 429
        # Read like a suffix of the categories, case and blanks aside.
        assert self._create(client, suffix=" IPV64.NET ").json()["domain"] == "a.ipv64.net"
        # A value that is not a suffix of the list is taken for a whole domain
        # name: that one domain, within its quota.
        one = [self._create(client, suffix="b.ipv64.net") for _ in range(3)]
        assert [r.status_code for r in one] == [200, 200, 429]
        assert {r.json().get("domain") for r in one[:2]} == {"b.ipv64.net"}
        whole = self._create(client, suffix="plain.example")
        assert whole.json()["domain"] == "plain.example" and whole.json()["category"] is None
        # A mere ending outside the list names nothing: no domain is called
        # "example", and the pool is not searched for one.
        ending = self._create(client, suffix="example")
        assert ending.status_code == 503 and ending.json()["detail"]["code"] == "pool_empty"
        assert ending.json()["detail"]["listed"] is False
        assert 'named "example"' in ending.json()["detail"]["message"]

    def test_no_suffix_costs_a_scan_of_the_pool(self):
        """A suffix of the list compares the stored suffix; anything else the
        stored name. Neither is a match on the ending of every name, which
        would read the whole pool for whoever asks."""
        from sqlalchemy.dialects import postgresql

        from app.short import categories

        cats = categories.categories()
        compile_ = lambda condition: str(condition.compile(dialect=postgresql.dialect()))  # noqa: E731
        for listed in [suffix for item in cats for suffix in item["suffixes"]]:
            sql = compile_(categories.creation_filter(None, listed, cats=cats)[0][0])
            assert "LIKE" not in sql.upper() and "suffix = " in sql, sql
        for other in ("example", "b.ipv64.net", "zz9", "nothing.test"):
            conditions, key, scope = categories.creation_filter(None, other, cats=cats)
            sql = compile_(conditions[0])
            assert "LIKE" not in sql.upper() and "domain = " in sql, sql
            assert scope == {"suffix": other, "listed": False} and key == "suffix:" + other

    def test_what_does_not_exist_or_cannot_be_asked_for_is_a_422(self, client, db_session):
        self._pool(db_session)
        both = self._create(client, category="ipv64", suffix="ipv64.net")
        assert both.status_code == 422 and "not both" in both.text
        unknown = self._create(client, category="nope")
        assert unknown.status_code == 422
        # The names that exist are told: a caller has no other way to learn them.
        assert "Categories: ipv64, dnshe, Dynu, dynv6" in unknown.text
        for bad in ("*", "a b", "x" * 64, "us.ci/", "."):
            assert self._create(client, suffix=bad).status_code == 422, bad
        # A name is still not given, only asked for by its ending.
        assert self._create(client, domain="a.ipv64.net", suffix="ipv64.net").status_code == 422
        # Nothing was created by any of them.
        assert self._used(db_session) == []

    def test_a_category_is_asked_for_by_its_name_as_written(self, client, db_session):
        _domain(db_session, "a.accesscam.org")
        _domain(db_session, "b.ooguy.com")
        answer = self._create(client, category="Dynu")
        assert answer.status_code == 200 and answer.json()["category"] == "Dynu"
        assert self._used(db_session) == [answer.json()["domain"]]
        assert self._create(client, suffix="kozow.com").json()["detail"]["code"] == "pool_empty"

    def test_no_ready_domain_in_the_category_is_503(self, client, db_session):
        self._pool(db_session)
        db_session.query(ShortDomain).filter(ShortDomain.domain == "d.us.ci").update(
            {"enabled": False}, synchronize_session=False
        )
        db_session.commit()
        res = self._create(client, category="dnshe")
        assert res.status_code == 503 and res.json()["detail"]["code"] == "pool_empty"
        assert 'in the category "dnshe"' in res.json()["detail"]["message"]
        res = self._create(client, suffix="de5.net")
        assert res.status_code == 503 and 'ending with "de5.net"' in res.json()["detail"]["message"]
        assert res.json()["detail"]["suffix"] == "de5.net" and "category" not in res.json()["detail"]
        # A value outside the list is a whole domain name, and there is none so called.
        res = self._create(client, suffix="nothing.test")
        assert res.status_code == 503 and 'named "nothing.test"' in res.json()["detail"]["message"]
        assert res.json()["detail"]["suffix"] == "nothing.test" and "category" not in res.json()["detail"]
        # That says nothing about the rest of the pool.
        assert self._create(client).status_code == 200

    def test_uncategorized_picks_the_domains_in_no_category(self, client, db_session):
        self._pool(db_session)                 # plain.example is the one domain in no category
        two = [self._create(client, uncategorized=True) for _ in range(2)]
        assert [r.json()["domain"] for r in two] == ["plain.example"] * 2
        assert all(r.json()["category"] is None for r in two)
        third = self._create(client, uncategorized=True)
        assert third.status_code == 429 and 1 <= int(third.headers["Retry-After"]) <= 60
        assert third.json()["detail"] == {
            "code": "quota_exhausted", "retry_after": int(third.headers["Retry-After"]),
            "message": "Every short domain that is in no category has used its quota for this minute; "
                       "retry at the next minute",
            "uncategorized": True,
        }
        # Remembered for that request alone, without asking the database; the
        # rest of the pool is as before.
        with _queries_on(db_session, "short_domains") as statements:
            assert self._create(client, uncategorized=True).status_code == 429
        assert not [s for s in statements if "short_domains" in s]
        assert self._create(client, category="ipv64").status_code == 200
        assert self._create(client).status_code == 200

    def test_uncategorized_is_given_alone_and_as_a_boolean(self, client, db_session):
        self._pool(db_session)
        for body in (
            {"uncategorized": True, "category": "ipv64"}, {"uncategorized": True, "suffix": "ipv64.net"},
            {"uncategorized": "true"}, {"uncategorized": 1},
        ):
            res = self._create(client, **body)
            assert res.status_code == 422, (body, res.status_code)
        # False is no narrowing at all.
        assert self._create(client, uncategorized=False).status_code == 200
        assert len(self._used(db_session)) == 1

    def test_no_ready_domain_in_no_category_is_503(self, client, db_session):
        self._pool(db_session)
        db_session.query(ShortDomain).filter(ShortDomain.domain == "plain.example").update(
            {"enabled": False}, synchronize_session=False
        )
        db_session.commit()
        res = self._create(client, uncategorized=True)
        assert res.status_code == 503
        assert res.json()["detail"] == {
            "code": "pool_empty", "retry_after": int(res.headers["Retry-After"]),
            "message": "No short domain that is in no category is ready: none has been added, all are disabled, "
                       "or none passed the MX check",
            "uncategorized": True,
        }
        # That says nothing about the rest of the pool.
        assert self._create(client).status_code == 200

    def test_with_no_category_every_domain_is_in_none(self, client, db_session, monkeypatch):
        monkeypatch.setattr(settings, "SHORT_CATEGORIES", [])
        self._pool(db_session)
        # Five domains, two mailboxes each per minute: that is the whole pool.
        assert [self._create(client, uncategorized=True).status_code for _ in range(10)] == [200] * 10
        assert self._create(client, uncategorized=True).status_code == 429

    def test_a_refusal_is_remembered_per_request_kind(self, client, db_session):
        self._pool(db_session)
        for _ in range(2):
            assert self._create(client, suffix="home64.de").status_code == 200
        assert self._create(client, suffix="home64.de").status_code == 429

        with _queries_on(db_session, "short_domains") as statements:
            assert self._create(client, suffix="home64.de").status_code == 429
        assert not [s for s in statements if "short_domains" in s]

        # Another suffix, and the whole pool, are other requests.
        with _queries_on(db_session, "short_domains") as statements:
            assert self._create(client, suffix="us.ci").status_code == 200
            assert self._create(client).status_code == 200
        assert len([s for s in statements if "short_domains" in s]) >= 2

        queue.forget_refusal()
        with _queries_on(db_session, "short_domains") as statements:
            assert self._create(client, suffix="home64.de").status_code == 429
        assert [s for s in statements if "short_domains" in s]

    def test_the_whole_pool_being_used_up_covers_every_category(self, client, db_session):
        self._pool(db_session)
        for _ in range(10):
            assert self._create(client).status_code == 200
        whole_pool = self._create(client)
        assert whole_pool.status_code == 429 and whole_pool.json()["detail"] == {
            "code": "quota_exhausted", "retry_after": int(whole_pool.headers["Retry-After"]),
            "message": "Every short domain has used its quota for this minute; retry at the next minute",
        }

        with _queries_on(db_session, "short_domains") as statements:
            assert self._create(client, category="ipv64").status_code == 429
            assert self._create(client, suffix="plain.example").status_code == 429
        assert not [s for s in statements if "short_domains" in s]

    def test_admission_is_the_same_for_a_narrowed_request(self, client, db_session, monkeypatch):
        self._pool(db_session)
        monkeypatch.setattr(settings, "SHORT_ALLOW_API_CREATION", False)
        assert self._create(client, category="ipv64").status_code == 200          # the web marker
        assert client.post(CREATE, json={"category": "ipv64"}).status_code == 403
        assert self._used(db_session) == ["a.ipv64.net"]


# ---------------------------------------------------------------------------
# MX check
# ---------------------------------------------------------------------------

class _Answer:
    def __init__(self, exchange):
        self.exchange = exchange


class _Resolver:
    canned = {}

    def __init__(self):
        self.timeout = self.lifetime = None

    def resolve(self, domain, rdtype):
        assert rdtype == "MX"
        result = _Resolver.canned[domain]
        if isinstance(result, Exception):
            raise result
        return [_Answer(host) for host in result]


@pytest.fixture
def dns_answers(monkeypatch):
    def install(canned):
        _Resolver.canned = canned
        monkeypatch.setattr(mxcheck.dns.resolver, "Resolver", _Resolver)
    return install


class TestMxVerdict:
    def test_every_record_must_point_here(self, dns_answers, monkeypatch):
        monkeypatch.setattr(settings, "HOSTNAME", "mx.Mine.Test.")
        dns_answers({
            "ours.test": ["mx.mine.test."],
            "two-ours.test": ["mx.mine.test", "mx.mine.test"],
            "backup.test": ["mx.mine.test", "mail.elsewhere.test"],
            "foreign.test": ["mail.elsewhere.test"],
            "null.test": ["."],
        })
        assert mxcheck.lookup_mx("ours.test").kind == mxcheck.OK
        assert mxcheck.lookup_mx("two-ours.test").kind == mxcheck.OK
        assert mxcheck.lookup_mx("backup.test").kind == mxcheck.WRONG
        foreign = mxcheck.lookup_mx("foreign.test")
        assert foreign.kind == mxcheck.WRONG and foreign.records == ["mail.elsewhere.test"]
        assert mxcheck.lookup_mx("null.test").kind == mxcheck.WRONG

    def test_missing_name_and_missing_record_are_wrong(self, dns_answers, monkeypatch):
        monkeypatch.setattr(settings, "HOSTNAME", "mx.mine.test")
        dns_answers({"gone.test": dns.resolver.NXDOMAIN(), "bare.test": dns.resolver.NoAnswer()})
        assert mxcheck.lookup_mx("gone.test").message == "domain does not exist"
        assert mxcheck.lookup_mx("bare.test").message == "no MX records"

    def test_no_answer_is_an_error_not_a_wrong_record(self, dns_answers, monkeypatch):
        monkeypatch.setattr(settings, "HOSTNAME", "mx.mine.test")
        dns_answers({"slow.test": dns.exception.Timeout(), "flaky.test": dns.resolver.NoNameservers()})
        for name in ("slow.test", "flaky.test"):
            verdict = mxcheck.lookup_mx(name)
            assert verdict.kind == mxcheck.ERROR and verdict.records == []

    def test_unconfigured_hostname_is_an_error(self, dns_answers, monkeypatch):
        monkeypatch.setattr(settings, "HOSTNAME", "")
        assert mxcheck.lookup_mx("ours.test").kind == mxcheck.ERROR


class TestMxCheckRun:
    def _run(self, db_session, canned, dns_answers, monkeypatch):
        monkeypatch.setattr(settings, "HOSTNAME", "mx.mine.test")
        dns_answers(canned)
        return worker.check_due_domains(db_session)

    def test_first_check_decides_whether_a_domain_enters_the_queue(self, client, db_session, dns_answers, monkeypatch):
        good = _domain(db_session, "good.test", mx_ok=False)
        bad = _domain(db_session, "bad.test", mx_ok=False)
        gone = _domain(db_session, "gone.test", mx_ok=False)
        before = datetime.utcnow()

        assert self._run(db_session, {
            "good.test": ["mx.mine.test"], "bad.test": ["mail.elsewhere.test"],
            "gone.test": dns.resolver.NXDOMAIN(),
        }, dns_answers, monkeypatch) == 3

        db_session.refresh(good)
        assert good.status() == "ready" and good.mx_records == "mx.mine.test"
        assert good.enabled is True and good.auto_disabled is False
        assert REGULAR_FROM <= good.next_check_at - before <= REGULAR_TO
        db_session.refresh(bad)
        assert bad.status() == "mx_failed" and bad.check_error == "MX points to mail.elsewhere.test"
        # Switched off by the check, and looked at again three minutes later.
        assert bad.enabled is False and bad.auto_disabled is True
        assert timedelta(minutes=2, seconds=50) <= bad.next_check_at - before <= timedelta(minutes=3, seconds=10)
        db_session.refresh(gone)
        assert gone.status() == "mx_failed" and gone.check_error == "domain does not exist"
        assert gone.enabled is False and gone.auto_disabled is True

        used = [_create(client).json()["domain"] for _ in range(2)]
        assert used == ["good.test", "good.test"]

    def test_one_pass_checks_every_due_domain_however_many(self, db_session, dns_answers, monkeypatch):
        """An import of up to 5,000 names is one slice: it enters the pool as a whole."""
        for index in range(1200):
            _domain(db_session, 'bulk-%04d.example' % index, mx_ok=False, next_check_at=datetime.utcnow())
        monkeypatch.setattr(mxcheck, 'lookup_mx', lambda name: mxcheck.Verdict(mxcheck.OK, ['mx.mine.test']))
        dns_answers({})

        assert worker.check_due_domains(db_session) == 1200
        db_session.expire_all()
        assert db_session.query(ShortDomain).filter(ShortDomain.mx_ok.is_(True)).count() == 1200
        assert db_session.query(ShortDomain).filter(ShortDomain.next_check_at <= datetime.utcnow()).count() == 0

    def test_the_whole_import_becomes_usable_in_one_step(self, client, db_session, dns_answers, monkeypatch):
        for index in range(300):
            _domain(db_session, 'import-%03d.example' % index, mx_ok=False, next_check_at=datetime.utcnow())
        dns_answers({})
        # The slice is one transaction: while its lookups run nothing is
        # usable yet, afterwards every good domain is, including the last one
        # checked.
        seen_during = []
        lookups = {'count': 0}

        def lookup(name):
            lookups['count'] += 1
            if lookups['count'] == 150:
                # Mid-pass, seen from another session: nothing has been written.
                other = db_session.bind.connect()
                try:
                    seen_during.append(len(other.execute(sql_text(
                        "select id from short_domains where mx_ok = 1")).fetchall()))
                finally:
                    other.close()
            return mxcheck.Verdict(mxcheck.OK if not name.endswith('99.example') else mxcheck.WRONG, ['mx.mine.test'])

        monkeypatch.setattr(mxcheck, 'lookup_mx', lookup)
        assert worker.check_due_domains(db_session) == 300
        assert seen_during == [0], 'a pass must not publish its results domain by domain'
        db_session.expire_all()
        ready = db_session.query(ShortDomain.domain).filter(ShortDomain.mx_ok.is_(True)).order_by(ShortDomain.domain).all()
        assert len(ready) == 297  # every name but the three ending in 99
        assert ('import-298.example',) in ready and ('import-000.example',) in ready
        assert ('import-299.example',) not in ready

    def test_the_bulk_statement_is_valid_for_postgresql(self):
        """The set-based UPDATE only runs on PostgreSQL (the tests use SQLite),
        so it is compiled with that dialect to be sure every value is a real
        parameter and the casts are intact."""
        import re
        from sqlalchemy.dialects import postgresql

        row = {'id': 1, 'mx_ok': True, 'mx_records': 'a', 'check_error': '',
               'checked_at': None, 'next_check_at': None, 'enabled': True, 'auto_disabled': False,
               'gone_streak': 0, 'retired_at': None}
        statement, params = worker._bulk_statement([row, dict(row, id=2, mx_ok=False, gone_streak=3)])
        sql = str(statement.compile(dialect=postgresql.dialect()))
        # Every column is one array, cast to its type; the space before each
        # cast is what lets SQLAlchemy see the parameter.
        assert 'FROM unnest(%(ids)s ::int[]' in sql, sql
        assert '%(mx_ok)s ::boolean[], %(mx_records)s ::text[], %(check_error)s ::text[]' in sql, sql
        assert '%(checked_at)s ::timestamp[], %(next_check_at)s ::timestamp[]' in sql, sql
        assert '%(enabled)s ::boolean[], %(auto_disabled)s ::boolean[]' in sql, sql
        # The count of checks that found the domain gone, and when that
        # disabled it for good (NULL while it did not).
        assert '%(gone_streak)s ::smallint[], %(retired_at)s ::timestamp[])' in sql, sql
        assert 'gone_streak, retired_at)' in sql, sql
        assert 'SET mx_ok = v.mx_ok' in sql and 'next_check_at = v.next_check_at' in sql, sql
        assert 'gone_streak = v.gone_streak' in sql and 'retired_at = v.retired_at' in sql, sql
        # The check works the switch, and leaves alone a domain the operator
        # switched off while the lookups ran (and one it disabled for good,
        # which is the same thing).
        assert 'enabled = v.enabled' in sql and 'auto_disabled = v.auto_disabled' in sql, sql
        assert 'WHERE d.id = v.id AND (d.enabled OR d.auto_disabled)' in sql, sql
        # Nothing that is still a ":name" placeholder (a single colon).
        assert re.search('(?<!:):[a-z_]', sql.replace('%(', '(')) is None, sql
        assert params == {
            'ids': [1, 2], 'mx_ok': [True, False], 'mx_records': ['a', 'a'], 'check_error': ['', ''],
            'checked_at': [None, None], 'next_check_at': [None, None], 'enabled': [True, True],
            'auto_disabled': [False, False], 'gone_streak': [0, 3], 'retired_at': [None, None],
        }

        # On PostgreSQL the verdicts go in slices of _STATEMENT_ROWS, all in
        # the transaction the caller opened.
        class FakeSession:
            def __init__(self):
                self.rows_per_statement = []

            def get_bind(self):
                dialect = type('Dialect', (), {'name': 'postgresql'})()
                return type('Bind', (), {'dialect': dialect})()

            def execute(self, statement, params):
                self.rows_per_statement.append(len(params['ids']))

        session = FakeSession()
        worker._apply_verdicts(session, [dict(row, id=i) for i in range(worker._STATEMENT_ROWS * 2 + 7)])
        assert session.rows_per_statement == [worker._STATEMENT_ROWS, worker._STATEMENT_ROWS, 7]

    def test_only_due_domains_are_checked(self, db_session, dns_answers, monkeypatch):
        _domain(db_session, "later.test", mx_ok=False, next_check_at=datetime.utcnow() + timedelta(hours=5))
        assert self._run(db_session, {}, dns_answers, monkeypatch) == 0

    def test_the_pass_holds_no_open_transaction_while_it_looks_domains_up(self, db_session, dns_answers, monkeypatch):
        """A full pool takes minutes to look up, and PostgreSQL ends a session
        that sits in a transaction doing nothing for a minute (the compose file
        sets idle_in_transaction_session_timeout=60s): the results of such a
        pass could never be written, and it would start over and over."""
        _domain(db_session, "one.test", mx_ok=False, next_check_at=datetime.utcnow())
        _domain(db_session, "two.test", mx_ok=False, next_check_at=datetime.utcnow())
        in_transaction = []

        def lookup(name):
            in_transaction.append(db_session.in_transaction())
            return mxcheck.Verdict(mxcheck.OK, ["mx.mine.test"])

        monkeypatch.setattr(mxcheck, "lookup_mx", lookup)
        dns_answers({})
        assert worker.check_due_domains(db_session) == 2
        assert in_transaction == [False, False], "no transaction may be open during the lookups"
        db_session.expire_all()
        assert db_session.query(ShortDomain).filter(ShortDomain.mx_ok.is_(True)).count() == 2

    def test_a_transient_resolver_failure_keeps_the_current_state(self, client, db_session, dns_answers, monkeypatch):
        ready = _domain(db_session, "ready.test", mx_ok=True, next_check_at=datetime.utcnow())
        waiting = _domain(db_session, "waiting.test", mx_ok=False, next_check_at=datetime.utcnow())
        down = _domain(
            db_session, "down.test", enabled=False, mx_ok=False, auto_disabled=True, next_check_at=datetime.utcnow(),
        )
        before = datetime.utcnow()
        self._run(db_session, {
            "ready.test": dns.exception.Timeout(), "waiting.test": dns.resolver.NoNameservers(),
            "down.test": dns.exception.Timeout(),
        }, dns_answers, monkeypatch)

        db_session.refresh(ready)
        assert ready.status() == "ready", "a resolver hiccup must not switch a working domain off"
        assert ready.check_error == "DNS lookup failed (Timeout)"
        assert timedelta(minutes=1) < ready.next_check_at - before <= timedelta(minutes=2, seconds=5)
        db_session.refresh(waiting)
        assert waiting.status() == "pending" and waiting.mx_ok is False
        db_session.refresh(down)
        assert down.status() == "mx_failed" and down.auto_disabled is True, "...nor switch a broken one on"
        assert _create(client).json()["domain"] == "ready.test"

    def test_a_wrong_mx_switches_the_domain_off_and_a_fixed_mx_back_on(self, client, db_session, dns_answers, monkeypatch):
        row = _domain(db_session, "flip.test", mx_ok=True, next_check_at=datetime.utcnow())
        before = datetime.utcnow()
        self._run(db_session, {"flip.test": ["mail.elsewhere.test"]}, dns_answers, monkeypatch)
        db_session.refresh(row)
        assert row.status() == "mx_failed"
        assert row.enabled is False and row.auto_disabled is True and row.mx_ok is False
        assert row.check_error == "MX points to mail.elsewhere.test"
        # Switched off at once, and looked at again three minutes later.
        assert timedelta(minutes=2, seconds=50) <= row.next_check_at - before <= timedelta(minutes=3, seconds=10)
        assert _create(client).status_code == 503

        # Due again, and no one touched the row: the check switches it back on.
        row.next_check_at = datetime.utcnow()
        db_session.commit()
        self._run(db_session, {"flip.test": ["mx.mine.test"]}, dns_answers, monkeypatch)
        db_session.refresh(row)
        assert row.status() == "ready" and row.check_error == ""
        assert row.enabled is True and row.auto_disabled is False
        assert REGULAR_FROM <= row.next_check_at - before <= REGULAR_TO
        assert _create(client).json()["domain"] == "flip.test"

    def test_a_domain_still_wrong_at_the_recheck_waits_for_its_regular_round(
        self, client, db_session, dns_answers, monkeypatch,
    ):
        broke = _domain(db_session, "broke.test", mx_ok=True, next_check_at=datetime.utcnow())
        fresh = _domain(db_session, "fresh.test", mx_ok=False, next_check_at=datetime.utcnow())
        wrong = {"broke.test": ["mail.elsewhere.test"], "fresh.test": dns.resolver.NXDOMAIN()}
        before = datetime.utcnow()
        self._run(db_session, wrong, dns_answers, monkeypatch)
        for row in (broke, fresh):
            db_session.refresh(row)
            # Found wrong - a working one, or one on its first check - switched
            # off, and looked at again three minutes later.
            assert row.enabled is False and row.auto_disabled is True
            assert timedelta(minutes=2, seconds=50) <= row.next_check_at - before <= timedelta(minutes=3, seconds=10)

        # Still wrong at the re-check: from then on only at its regular interval.
        for row in (broke, fresh):
            row.next_check_at = datetime.utcnow()
        db_session.commit()
        before = datetime.utcnow()
        self._run(db_session, wrong, dns_answers, monkeypatch)
        for row in (broke, fresh):
            db_session.refresh(row)
            assert row.status() == "mx_failed" and row.enabled is False
            assert REGULAR_FROM <= row.next_check_at - before <= REGULAR_TO
        assert _create(client).status_code == 503

    def test_a_domain_recovered_at_the_recheck_is_switched_back_on_at_once(
        self, client, db_session, dns_answers, monkeypatch,
    ):
        row = _domain(db_session, "flip.test", mx_ok=True, next_check_at=datetime.utcnow())
        self._run(db_session, {"flip.test": ["mail.elsewhere.test"]}, dns_answers, monkeypatch)
        assert _create(client).status_code == 503

        # The re-check three minutes later finds the record repaired.
        row.next_check_at = datetime.utcnow()
        db_session.commit()
        assert self._run(db_session, {"flip.test": ["mx.mine.test"]}, dns_answers, monkeypatch) == 1
        db_session.refresh(row)
        assert row.status() == "ready" and row.check_error == ""
        assert row.enabled is True and row.auto_disabled is False
        assert _create(client).json()["domain"] == "flip.test"

    def test_an_unanswered_lookup_between_does_not_count_as_the_recheck(self, db_session, dns_answers, monkeypatch):
        row = _domain(db_session, "flip.test", mx_ok=True, next_check_at=datetime.utcnow())
        self._run(db_session, {"flip.test": ["mail.elsewhere.test"]}, dns_answers, monkeypatch)

        # The re-check gets no answer: the state stays, and it is tried again soon.
        row.next_check_at = datetime.utcnow()
        db_session.commit()
        before = datetime.utcnow()
        self._run(db_session, {"flip.test": dns.exception.Timeout()}, dns_answers, monkeypatch)
        db_session.refresh(row)
        assert row.enabled is False and row.auto_disabled is True
        assert timedelta(minutes=1) < row.next_check_at - before <= timedelta(minutes=2, seconds=5)

        # The re-check that does answer is the one that decides.
        row.next_check_at = datetime.utcnow()
        db_session.commit()
        before = datetime.utcnow()
        self._run(db_session, {"flip.test": ["mail.elsewhere.test"]}, dns_answers, monkeypatch)
        db_session.refresh(row)
        assert REGULAR_FROM <= row.next_check_at - before <= REGULAR_TO

    def test_a_disabled_domain_is_never_switched_back_on(self, client, db_session, dns_answers, monkeypatch):
        row = _domain(db_session, "off.test", enabled=False, mx_ok=False, next_check_at=datetime.utcnow())
        self._run(db_session, {"off.test": ["mx.mine.test"]}, dns_answers, monkeypatch)
        db_session.refresh(row)
        assert row.status() == "disabled" and row.mx_ok is False
        assert _create(client).status_code == 503

    def test_switching_a_domain_the_check_switched_off_by_hand_makes_it_final(self, client, db_session, dns_answers, monkeypatch):
        """The operator's switch wins over the check's."""
        row = _domain(
            db_session, "off.test", enabled=False, mx_ok=False, auto_disabled=True,
            checked_at=datetime.utcnow(), next_check_at=datetime.utcnow() + timedelta(hours=1),
        )
        res = client.post(f"{ADMIN_ROOT}/domains/batch", json={"ids": [row.id], "action": "disable"}, headers=ADMIN)
        assert res.json()["affected"] == 1
        db_session.refresh(row)
        assert row.enabled is False and row.auto_disabled is False and row.status() == "disabled"
        # No longer the check's to look at, by schedule or on request.
        assert client.post(f"{ADMIN_ROOT}/domains/check", headers=ADMIN).json()["scheduled"] == 0
        self._run(db_session, {"off.test": ["mx.mine.test"]}, dns_answers, monkeypatch)
        db_session.refresh(row)
        assert row.status() == "disabled" and row.mx_ok is False

        # And on again: back through the check first.
        on = client.patch(f"{ADMIN_ROOT}/domains/{row.id}", json={"enabled": True}, headers=ADMIN)
        assert on.json()["status"] == "pending"
        self._run(db_session, {"off.test": ["mx.mine.test"]}, dns_answers, monkeypatch)
        db_session.refresh(row)
        assert row.status() == "ready" and row.auto_disabled is False

    def test_switching_a_wrong_domain_on_goes_back_through_the_check(self, client, db_session, dns_answers, monkeypatch):
        row = _domain(
            db_session, "wrong.test", enabled=False, mx_ok=False, auto_disabled=True,
            checked_at=datetime.utcnow(), next_check_at=datetime.utcnow() + timedelta(hours=1),
        )
        on = client.patch(f"{ADMIN_ROOT}/domains/{row.id}", json={"enabled": True}, headers=ADMIN)
        assert on.status_code == 200 and on.json()["status"] == "pending"
        assert on.json()["auto_disabled"] is False
        assert self._run(db_session, {"wrong.test": ["mail.elsewhere.test"]}, dns_answers, monkeypatch) == 1
        db_session.refresh(row)
        # Still not pointing here: off again at once. A domain whose mail
        # cannot arrive here is never handed out.
        assert row.status() == "mx_failed" and row.enabled is False and row.auto_disabled is True
        assert _create(client).status_code == 503

    def test_one_crashing_lookup_does_not_hold_back_the_others(self, db_session, dns_answers, monkeypatch):
        good = _domain(db_session, "good.test", mx_ok=False, next_check_at=datetime.utcnow())
        bad = _domain(db_session, "bad.test", mx_ok=False, next_check_at=datetime.utcnow())
        before = datetime.utcnow()

        def lookup(name):
            if name == "bad.test":
                raise RuntimeError("boom")
            return mxcheck.Verdict(mxcheck.OK, ["mx.mine.test"])
        monkeypatch.setattr(mxcheck, "lookup_mx", lookup)
        dns_answers({})

        assert worker.check_due_domains(db_session) == 2
        db_session.refresh(good)
        assert good.status() == "ready"
        db_session.refresh(bad)
        assert bad.status() == "pending" and "crashed" in bad.check_error
        assert timedelta(minutes=1) < bad.next_check_at - before <= timedelta(minutes=2, seconds=5)


class TestGoneStreak:
    """A domain the check keeps finding gone (no MX record, or no such domain)
    is disabled for good after shortmail.mx_gone_disable_after such checks in
    a row. Any other answer starts the count over; a lookup that got no
    answer is no verdict and leaves it as it is."""

    def _run(self, db_session, canned, dns_answers, monkeypatch):
        monkeypatch.setattr(settings, "HOSTNAME", "mx.mine.test")
        dns_answers(canned)
        return worker.check_due_domains(db_session)

    def _due(self, db_session, *rows):
        for row in rows:
            row.next_check_at = datetime.utcnow()
        db_session.commit()

    def _dead(self, db_session, name="dead.test"):
        return _domain(db_session, name, mx_ok=True, next_check_at=datetime.utcnow())

    GONE = {"dead.test": dns.resolver.NXDOMAIN()}
    FINE = {"dead.test": ["mx.mine.test"]}

    def test_a_gone_verdict_counts_and_any_other_answer_starts_over(self, client, db_session, dns_answers, monkeypatch):
        row = self._dead(db_session)
        self._run(db_session, self.GONE, dns_answers, monkeypatch)
        db_session.refresh(row)
        assert row.gone_streak == 1 and row.auto_disabled is True and row.retired_at is None

        # "no MX records" counts like "domain does not exist".
        self._due(db_session, row)
        self._run(db_session, {"dead.test": dns.resolver.NoAnswer()}, dns_answers, monkeypatch)
        db_session.refresh(row)
        assert row.gone_streak == 2 and row.check_error == "no MX records"

        # A lookup that got no answer: not a verdict, the count stands.
        self._due(db_session, row)
        self._run(db_session, {"dead.test": dns.exception.Timeout()}, dns_answers, monkeypatch)
        db_session.refresh(row)
        assert row.gone_streak == 2 and row.auto_disabled is True

        # Records that point somewhere else: off, as before - but not gone,
        # so the count starts over.
        self._due(db_session, row)
        self._run(db_session, {"dead.test": ["mail.elsewhere.test"]}, dns_answers, monkeypatch)
        db_session.refresh(row)
        assert row.gone_streak == 0 and row.auto_disabled is True and row.check_error == "MX points to mail.elsewhere.test"

        # Gone again, twice...
        for _ in range(2):
            self._due(db_session, row)
            self._run(db_session, self.GONE, dns_answers, monkeypatch)
        db_session.refresh(row)
        assert row.gone_streak == 2

        # ...and then back: on again, and the count with it.
        self._due(db_session, row)
        self._run(db_session, self.FINE, dns_answers, monkeypatch)
        db_session.refresh(row)
        assert row.gone_streak == 0 and row.status() == "ready" and row.auto_disabled is False
        assert _create(client).json()["domain"] == "dead.test"

        # Gone once more: that is one, not three.
        self._due(db_session, row)
        self._run(db_session, self.GONE, dns_answers, monkeypatch)
        db_session.refresh(row)
        assert row.gone_streak == 1 and row.retired_at is None

    def test_the_count_reaches_the_limit_and_the_domain_is_disabled_for_good(
        self, client, db_session, dns_answers, monkeypatch,
    ):
        monkeypatch.setattr(settings, "SHORT_MX_GONE_DISABLE_AFTER", 3)
        row = self._dead(db_session)
        for count in (1, 2):
            self._run(db_session, self.GONE, dns_answers, monkeypatch)
            db_session.refresh(row)
            assert row.gone_streak == count and row.auto_disabled is True and row.status() == "mx_failed"
            self._due(db_session, row)

        before = datetime.utcnow()
        self._run(db_session, self.GONE, dns_answers, monkeypatch)
        db_session.refresh(row)
        # Off for good: as if the operator had switched it off (no mark of the
        # check), with the time set.
        assert row.gone_streak == 3
        assert row.enabled is False and row.auto_disabled is False
        assert before <= row.retired_at <= datetime.utcnow()
        assert row.status() == "disabled" and row.check_error == "domain does not exist"

        # It is listed as disabled, like one switched off by hand.
        listed = client.get(ADMIN_ROOT + "/domains", params={"status": "disabled"}, headers=ADMIN).json()
        assert [item["domain"] for item in listed["items"]] == ["dead.test"]
        assert listed["items"][0]["gone_streak"] == 3 and listed["items"][0]["retired_at"]
        stats = client.get(ADMIN_ROOT + "/stats", headers=ADMIN).json()
        assert stats["domains_disabled"] == 1 and stats["domains_retired"] == 1 and stats["domains_mx_failed"] == 0
        assert stats["mx_gone_disable_after"] == 3

        # Never looked at again, by schedule or on request: a repaired record
        # does not switch it back on. Only the operator does.
        self._due(db_session, row)
        assert self._run(db_session, self.FINE, dns_answers, monkeypatch) == 0
        assert client.post(ADMIN_ROOT + "/domains/check", headers=ADMIN).json()["scheduled"] == 0
        db_session.refresh(row)
        assert row.status() == "disabled" and row.mx_ok is False

    def test_the_limit_is_fifteen_unless_set_otherwise(self, db_session, dns_answers, monkeypatch):
        assert common.mx_gone_disable_after() == 15
        # A hand-edited file: what is not a number is the default, what is out
        # of range is the end of the range.
        for written, read in (("many", 15), (5000, 1000), (-3, 0), (None, 15), ("7", 7)):
            monkeypatch.setattr(settings, "SHORT_MX_GONE_DISABLE_AFTER", written)
            assert common.mx_gone_disable_after() == read, written
        monkeypatch.setattr(settings, "SHORT_MX_GONE_DISABLE_AFTER", 15)
        row = self._dead(db_session)
        for count in range(1, 16):
            self._run(db_session, self.GONE, dns_answers, monkeypatch)
            db_session.refresh(row)
            assert row.gone_streak == count
            if count < 15:
                assert row.auto_disabled is True and row.retired_at is None
            self._due(db_session, row)
        assert row.auto_disabled is False and row.retired_at is not None

    def test_zero_never_disables_for_good(self, db_session, dns_answers, monkeypatch):
        monkeypatch.setattr(settings, "SHORT_MX_GONE_DISABLE_AFTER", 0)
        row = self._dead(db_session)
        for count in range(1, 21):
            self._run(db_session, self.GONE, dns_answers, monkeypatch)
            self._due(db_session, row)
        db_session.refresh(row)
        assert row.gone_streak == 20 and row.auto_disabled is True and row.retired_at is None
        assert row.status() == "mx_failed"

    def test_switching_a_retired_domain_on_starts_over(self, client, db_session, dns_answers, monkeypatch):
        monkeypatch.setattr(settings, "SHORT_MX_GONE_DISABLE_AFTER", 1)
        row = self._dead(db_session)
        self._run(db_session, self.GONE, dns_answers, monkeypatch)
        db_session.refresh(row)
        assert row.status() == "disabled" and row.retired_at is not None

        on = client.patch(f"{ADMIN_ROOT}/domains/{row.id}", json={"enabled": True}, headers=ADMIN)
        assert on.status_code == 200 and on.json()["status"] == "pending"
        assert on.json()["retired_at"] is None and on.json()["gone_streak"] == 0
        # Checked at once, and in on the strength of its records.
        self._run(db_session, self.FINE, dns_answers, monkeypatch)
        db_session.refresh(row)
        assert row.status() == "ready" and row.enabled is True

        # Gone again: counted from the beginning.
        self._due(db_session, row)
        self._run(db_session, self.GONE, dns_answers, monkeypatch)
        db_session.refresh(row)
        assert row.status() == "disabled" and row.gone_streak == 1

    def test_a_manual_switch_off_before_the_count_is_reached_is_not_the_check_s(
        self, client, db_session, dns_answers, monkeypatch,
    ):
        """One the operator switched off while it was being counted is theirs:
        listed as disabled without the time of the check, and counted apart."""
        row = self._dead(db_session)
        self._run(db_session, self.GONE, dns_answers, monkeypatch)
        assert client.patch(f"{ADMIN_ROOT}/domains/{row.id}", json={"enabled": False}, headers=ADMIN).status_code == 200
        db_session.refresh(row)
        assert row.status() == "disabled" and row.retired_at is None
        stats = client.get(ADMIN_ROOT + "/stats", headers=ADMIN).json()
        assert stats["domains_disabled"] == 1 and stats["domains_retired"] == 0

    def _three_retired(self, db_session, dns_answers, monkeypatch):
        monkeypatch.setattr(settings, "SHORT_MX_GONE_DISABLE_AFTER", 1)
        dead = [self._dead(db_session, "dead-%d.test" % n) for n in range(3)]
        by_hand = _domain(db_session, "hand.test", enabled=False, mx_ok=False)
        fine = _domain(db_session, "fine.test", mx_ok=True, next_check_at=datetime.utcnow())
        self._run(db_session, dict(self.GONE, **{row.domain: dns.resolver.NXDOMAIN() for row in dead}, **{"fine.test": ["mx.mine.test"]}),
                  dns_answers, monkeypatch)
        return dead, by_hand, fine

    def test_the_ids_of_a_selection_and_the_retired_filter(self, client, db_session, dns_answers, monkeypatch):
        dead, by_hand, fine = self._three_retired(db_session, dns_answers, monkeypatch)

        def ids(**params):
            return client.get(ADMIN_ROOT + "/domains/ids", params=params, headers=ADMIN).json()

        # Every domain the list's filters select, in the order of the list.
        assert ids(status="disabled") == {"ids": [row.id for row in dead] + [by_hand.id], "total": 4}
        assert ids() == {"ids": [row.id for row in dead] + [fine.id, by_hand.id], "total": 5}
        # Narrowed to the ones the check disabled for good, and to the others.
        assert ids(status="disabled", retired="true") == {"ids": [row.id for row in dead], "total": 3}
        assert ids(status="disabled", retired="false") == {"ids": [by_hand.id], "total": 1}
        assert ids(status="mx_failed", retired="true") == {"ids": [], "total": 0}
        # The search narrows it like it narrows the list.
        assert ids(retired="true", search="dead-1") == {"ids": [dead[1].id], "total": 1}
        assert ids(retired="true", search="hand") == {"ids": [], "total": 0}
        # An unknown status is a 422, as on the list.
        assert client.get(ADMIN_ROOT + "/domains/ids", params={"status": "nope"}, headers=ADMIN).status_code == 422

        # The list filters the same way.
        page = client.get(ADMIN_ROOT + "/domains", params={"retired": "true", "per_page": 2}, headers=ADMIN).json()
        assert page["total"] == 3 and page["has_next"] is True
        assert [item["domain"] for item in page["items"]] == ["dead-0.test", "dead-1.test"]

        # What a batch acts on: the retired ones go (with whatever was created
        # on them); the one switched off by hand stays.
        res = client.post(ADMIN_ROOT + "/domains/batch", json={"ids": ids(status="disabled", retired="true")["ids"], "action": "delete"}, headers=ADMIN)
        assert res.json() == {"action": "delete", "affected": 3, "affected_mailboxes": 0}
        db_session.expire_all()
        assert db_session.query(ShortDomain.domain).order_by(ShortDomain.domain).all() == [("fine.test",), ("hand.test",)]

    def test_the_retired_ones_are_switched_back_on_in_one_go(self, client, db_session, dns_answers, monkeypatch):
        dead, _by_hand, _fine = self._three_retired(db_session, dns_answers, monkeypatch)
        # A mail domain is never handed out again before its check passed.
        assert _create(client).json()["domain"] == "fine.test"

        res = client.post(ADMIN_ROOT + "/domains/batch", json={"ids": [row.id for row in dead], "action": "enable"}, headers=ADMIN)
        assert res.json() == {"action": "enable", "affected": 3, "affected_mailboxes": 0}
        for row in dead:
            db_session.refresh(row)
            assert row.enabled is True and row.auto_disabled is False
            assert row.retired_at is None and row.gone_streak == 0 and row.status() == "pending"
        # Switched off again by hand: that is the operator's, not the check's.
        assert client.post(ADMIN_ROOT + "/domains/batch", json={"ids": [dead[0].id], "action": "disable"}, headers=ADMIN).json()["affected"] == 1
        db_session.refresh(dead[0])
        assert dead[0].status() == "disabled" and dead[0].retired_at is None

    def test_a_batch_is_bounded_and_the_ids_of_a_selection_belong_to_the_admin(
        self, client, db_session, dns_answers, monkeypatch,
    ):
        self._three_retired(db_session, dns_answers, monkeypatch)
        url = ADMIN_ROOT + "/domains/ids"
        assert client.get(url).status_code == 401
        assert len(client.get(url, headers=ADMIN).json()["ids"]) == 5
        # More ids than one batch takes (500) is a 422, as on the batch before.
        too_many = {"ids": list(range(1, MAX_BATCH_IDS + 2)), "action": "delete"}
        res = client.post(ADMIN_ROOT + "/domains/batch", json=too_many, headers=ADMIN)
        assert res.status_code == 422

    def test_the_limit_is_a_setting_of_the_module(self, client, config_file, monkeypatch):
        # A save reloads the settings object; put the value back at the end.
        monkeypatch.setattr(settings, "SHORT_MX_GONE_DISABLE_AFTER", settings.SHORT_MX_GONE_DISABLE_AFTER)
        url = "/api/v1/admin/config"

        def saving(value):
            return client.put(url, json={"shortmail": {"mx_gone_disable_after": value}}, headers=ADMIN)

        def saved():
            return client.get(url, headers=ADMIN).json()["config"]["shortmail"].get("mx_gone_disable_after")

        for value in (0, 1, 15, 1000):
            res = saving(value)
            assert res.status_code == 200, res.text
            assert saved() == value
        for value in (1001, -1, "15", True, 2.5):
            assert saving(value).status_code == 400, value
        # A rejected value is not written.
        assert saved() == 1000

    def test_the_sql_files_carry_the_columns_of_the_model(self):
        """The tests run on SQLite, where the tables come from the models; a
        deployment's database comes from the SQL files, which must name every
        column the model has."""
        import re
        root = os.path.join(os.path.dirname(__file__), '..', '..')
        with open(os.path.join(root, 'db', 'init', 'schema.sql'), encoding='utf-8') as handle:
            schema = handle.read()
        with open(os.path.join(root, 'db', 'migrations', '012_short_domain_retire.sql'), encoding='utf-8') as handle:
            migration = handle.read()
        for column, kind in (('gone_streak', 'SMALLINT'), ('retired_at', 'TIMESTAMP')):
            assert re.search(r'\b%s\s+%s' % (column, kind), schema), column
            assert 'ADD COLUMN IF NOT EXISTS %s %s' % (column, kind) in migration, column


# ---------------------------------------------------------------------------
# Mail access
# ---------------------------------------------------------------------------

class TestMailAccess:
    def _mailbox_with_mail(self, db_session):
        row = _domain(db_session, "one.test")
        address = _mailbox(db_session, row, email="box@one.test")
        _email(db_session, address, subject="First code", minutes_ago=5, size=10)
        second = _email(db_session, address, subject="Second code", minutes_ago=0, size=20, is_read=True)
        _email(db_session, _mailbox(db_session, row), subject="Other mailbox")
        return address, second

    def test_info_list_and_detail(self, client, db_session):
        address, second = self._mailbox_with_mail(db_session)
        root = f"/api/v1/short/{address.token}"

        info = client.get(f"{root}/info")
        assert info.status_code == 200
        assert info.json()["email"] == "box@one.test" and info.json()["address_type"] == "short"
        assert info.json()["domain"] == "one.test"

        listing = client.get(f"{root}/emails").json()
        assert [e["subject"] for e in listing["emails"]] == ["Second code", "First code"]
        assert listing["total"] == 2
        assert [e["size_bytes"] for e in listing["emails"]] == [20, 10]

        assert client.get(f"{root}/emails", params={"unread_only": "true"}).json()["total"] == 1
        assert client.get(f"{root}/emails", params={"search": "second"}).json()["total"] == 1
        assert client.get(f"{root}/emails", params={"search": "second", "unread_only": "true"}).json()["total"] == 0
        assert client.get(f"{root}/emails", params={"since": (datetime.utcnow() - timedelta(minutes=1)).isoformat()}).json()["total"] == 1
        assert client.get(f"{root}/emails", params={"per_page": 1, "page": 2}).json()["has_next"] is False

        detail = client.get(f"{root}/emails/{second.id}").json()
        assert detail["body_html"] == "<p>Second code</p>" and detail["is_read"] is True

    def test_reading_marks_the_mail_read(self, client, db_session):
        address, _ = self._mailbox_with_mail(db_session)
        first = db_session.query(ShortEmail).filter_by(subject="First code").one()
        root = f"/api/v1/short/{address.token}"

        assert client.get(f"{root}/emails/{first.id}", params={"mark_read": "false"}).json()["is_read"] is False
        assert client.get(f"{root}/emails/{first.id}").json()["is_read"] is True
        db_session.refresh(first)
        assert first.is_read is True and first.read_at is not None

    def test_raw_download(self, client, db_session):
        address, second = self._mailbox_with_mail(db_session)
        res = client.get(f"/api/v1/short/{address.token}/emails/{second.id}/raw")
        assert res.status_code == 200
        assert res.content == b"raw-Second code"
        assert res.headers["content-type"].startswith("message/rfc822")
        assert res.headers["x-content-type-options"] == "nosniff"

    def test_attachment_download_only_serves_inert_types_inline(self, client, db_session):
        row = _domain(db_session, "one.test")
        address = _mailbox(db_session, row)
        email = _email(db_session, address)
        pdf = ShortAttachment(email_id=email.id, filename="a.pdf", content_type="application/pdf", size_bytes=3, data=b"pdf")
        html = ShortAttachment(
            email_id=email.id, filename='evil".html', content_type="text/html; charset=utf-8", size_bytes=1, data=b"x",
        )
        db_session.add_all([pdf, html])
        db_session.commit()
        root = f"/api/v1/short/{address.token}/emails/{email.id}/attachments"

        ok = client.get(f"{root}/{pdf.id}")
        assert ok.status_code == 200 and ok.content == b"pdf" and ok.headers["content-type"].startswith("application/pdf")
        blocked = client.get(f"{root}/{html.id}")
        assert blocked.headers["content-type"].startswith("application/octet-stream")
        assert "attachment" in blocked.headers["content-disposition"]
        assert client.get(f"{root}/{uuid.uuid4()}").status_code == 404

        # The same attachment id under another mailbox is not reachable.
        other = _mailbox(db_session, row)
        assert client.get(f"/api/v1/short/{other.token}/emails/{email.id}/attachments/{pdf.id}").status_code == 404

    def test_delete_one_email_and_the_mailbox(self, client, db_session):
        address, second = self._mailbox_with_mail(db_session)
        root = f"/api/v1/short/{address.token}"

        assert client.delete(f"{root}/emails/{second.id}").status_code == 204
        assert client.delete(f"{root}/emails/{second.id}").status_code == 404
        assert client.get(f"{root}/emails").json()["total"] == 1

        assert client.delete(root).status_code == 204
        assert client.get(f"{root}/info").status_code == 404
        assert db_session.query(ShortAddress).filter_by(email="box@one.test").count() == 0
        assert db_session.query(ShortEmail).filter_by(to_address="box@one.test").count() == 0
        # The other mailbox on the same domain is untouched.
        assert db_session.query(ShortEmail).filter_by(subject="Other mailbox").count() == 1

    def test_expired_and_unknown_tokens_are_404(self, client, db_session):
        row = _domain(db_session, "one.test")
        expired = _mailbox(db_session, row, age=timedelta(hours=13))
        for path in ("info", "emails"):
            assert client.get(f"/api/v1/short/{expired.token}/{path}").status_code == 404
        assert client.get("/api/v1/short/" + uuid.uuid4().hex + "/info").status_code == 404

    def test_status_is_public_and_says_nothing_before_there_is_a_pool(self, client):
        res = client.get("/api/v1/short/status")
        assert res.status_code == 200
        assert res.json() == {"address_lifetime_hours": 12, "categories": [], "uncategorized": False}


class TestStatusOffersWhatCanBeUsed:
    """GET /api/v1/short/status lists the categories and suffixes with a ready
    domain, says whether the domains in no category have one, and nothing else
    about the pool."""

    def _status(self, client):
        res = client.get("/api/v1/short/status")
        assert res.status_code == 200, res.text
        return res.json()

    def test_only_what_has_a_ready_domain_is_listed(self, client, db_session):
        for name in ("a.ipv64.net", "b.home64.de", "c.us.ci"):
            _domain(db_session, name)
        # Nothing a mailbox can be created on: left out, with the counts.
        _domain(db_session, "d.ipv64.de", enabled=False)
        _domain(db_session, "e.cc.cd", mx_ok=False)
        # In no category: one ready, one not.
        _domain(db_session, "f.example")
        _domain(db_session, "g.example", enabled=False)
        assert self._status(client) == {
            "address_lifetime_hours": 12,
            "categories": [
                {"name": "ipv64", "suffixes": ["ipv64.net", "home64.de"]},
                {"name": "dnshe", "suffixes": ["us.ci"]},
            ],
            "uncategorized": True,
        }

    def test_a_category_without_ready_domains_is_left_out(self, client, db_session):
        _domain(db_session, "one.example")
        assert self._status(client) == {"address_lifetime_hours": 12, "categories": [], "uncategorized": True}

    def test_domains_in_no_category_are_offered_while_one_is_ready(self, client, db_session, monkeypatch):
        _domain(db_session, "a.example", enabled=False)
        _domain(db_session, "b.example", mx_ok=False)
        status = self._status(client)
        assert status["categories"] == [] and status["uncategorized"] is False
        _domain(db_session, "c.example")
        categories.forget_offered()
        assert self._status(client)["uncategorized"] is True
        # With no category at all every domain is in none, which is the whole
        # pool: not a choice of its own.
        monkeypatch.setattr(settings, "SHORT_CATEGORIES", [])
        assert self._status(client) == {"address_lifetime_hours": 12, "categories": [], "uncategorized": False}

    def test_the_list_is_counted_once_every_few_seconds(self, client, db_session, monkeypatch):
        _domain(db_session, "a.ipv64.net")
        _domain(db_session, "b.example")
        # The pool was filed under the list, as the worker does when it starts.
        categories.file(db_session)
        with _queries_on(db_session, "short_domains") as statements:
            self._status(client)
        # However many categories there are: one aggregate over the pool.
        assert len([s for s in statements if "short_domains" in s]) == 1

        # Every page load asks for it: the same answer without the database.
        with _queries_on(db_session, "short_domains") as statements:
            again = self._status(client)
        assert not [s for s in statements if "short_domains" in s]
        assert again["categories"] == [{"name": "ipv64", "suffixes": ["ipv64.net"]}]
        assert again["uncategorized"] is True

        # It follows the pool and the categories, a little later.
        _domain(db_session, "b.home64.de")
        assert self._status(client)["categories"][0]["suffixes"] == ["ipv64.net"]
        categories.forget_offered()
        assert self._status(client)["categories"][0]["suffixes"] == ["ipv64.net", "home64.de"]

        monkeypatch.setattr(categories, "OFFERED_CACHE_SECONDS", 0)
        _domain(db_session, "c.ipv64.de")
        assert self._status(client)["categories"][0]["suffixes"] == ["ipv64.net", "home64.de", "ipv64.de"]

    def test_another_category_list_is_counted_at_once(self, client, db_session, monkeypatch):
        _domain(db_session, "a.own.test")
        assert self._status(client)["categories"] == []
        monkeypatch.setattr(settings, "SHORT_CATEGORIES", [{"name": "own", "suffixes": ["own.test"]}])
        assert self._status(client)["categories"] == [{"name": "own", "suffixes": ["own.test"]}]

    def test_the_page_still_opens_before_the_migration(self, client, monkeypatch):
        from sqlalchemy.exc import OperationalError

        def missing(db):
            raise OperationalError("SELECT ... FROM short_domains", {}, "no such table: short_domains")

        monkeypatch.setattr(categories, "offered", missing)
        assert self._status(client) == {"address_lifetime_hours": 12, "categories": [], "uncategorized": False}


class TestAdminMailboxLookup:
    def test_search_and_detail(self, client, db_session):
        row = _domain(db_session, "one.test")
        address = _mailbox(db_session, row, email="find-me@one.test")
        _email(db_session, address, subject="Hello")

        assert client.get(f"{ADMIN_ROOT}/addresses").status_code == 401
        found = client.get(f"{ADMIN_ROOT}/addresses", params={"search": "find-me"}, headers=ADMIN).json()
        assert found["total"] == 1
        item = found["items"][0]
        assert item["email"] == "find-me@one.test" and item["email_count"] == 1

        detail = client.get(f"{ADMIN_ROOT}/addresses/{address.id}", headers=ADMIN).json()
        assert [e["subject"] for e in detail["emails"]] == ["Hello"]

        assert client.delete(f"{ADMIN_ROOT}/addresses/{address.id}", headers=ADMIN).status_code == 204
        assert db_session.query(ShortEmail).count() == 0
        assert client.get(f"{ADMIN_ROOT}/addresses/{address.id}", headers=ADMIN).status_code == 404


# ---------------------------------------------------------------------------
# Cleanup and storage cap
# ---------------------------------------------------------------------------

class TestCleanup:
    def test_expired_mailboxes_go_with_their_mail(self, client, db_session):
        row = _domain(db_session, "one.test")
        expired = _mailbox(db_session, row, age=timedelta(hours=13))
        _email(db_session, expired)
        alive = _mailbox(db_session, row)
        _email(db_session, alive)

        dead_address, live_address = expired.email, alive.email
        assert worker.cleanup_expired(db_session) == 1
        assert db_session.query(ShortAddress).count() == 1
        assert db_session.query(ShortEmail).filter_by(to_address=dead_address).count() == 0
        assert db_session.query(ShortEmail).filter_by(to_address=live_address).count() == 1

    def test_cleanup_runs_from_the_admin_endpoint(self, client, db_session):
        row = _domain(db_session, "one.test")
        _mailbox(db_session, row, age=timedelta(hours=13))
        res = client.post(f"{ADMIN_ROOT}/cleanup", headers=ADMIN)
        assert res.json() == {"mailboxes_deleted": 1, "emails_deleted_over_storage": 0}

    def test_storage_cap_trims_the_oldest_mail_first(self, client, db_session, monkeypatch):
        row = _domain(db_session, "one.test")
        address = _mailbox(db_session, row)
        _email(db_session, address, subject="newest", size=400_000, minutes_ago=0)
        _email(db_session, address, subject="older", size=400_000, minutes_ago=5)
        _email(db_session, address, subject="oldest", size=400_000, minutes_ago=9)

        monkeypatch.setattr(settings, "SHORT_MAX_STORAGE_MB", 0)
        assert worker.enforce_storage_limit(db_session) == 0, "0 disables the cap"

        # 1.2 MB of mail under a 1 MB cap: only as much of the oldest mail
        # goes as brings the total back down.
        monkeypatch.setattr(settings, "SHORT_MAX_STORAGE_MB", 1)
        assert worker.enforce_storage_limit(db_session) == 1
        assert [s for (s,) in db_session.query(ShortEmail.subject)] == ["newest", "older"]

class TestModuleSettings:
    """The module's settings card saves through the regular config endpoint."""

    @pytest.fixture
    def config_path(self, tmp_path, monkeypatch):
        import yaml

        path = tmp_path / "config.yaml"
        path.write_text(yaml.safe_dump({"admin": {"token": settings.ADMIN_TOKEN}}), encoding="utf-8")
        monkeypatch.setattr(settings, "CONFIG_PATH", str(path))
        return path

    def test_settings_are_saved_in_their_own_section(self, client, db_session, config_path):
        import yaml

        res = client.put(
            "/api/v1/admin/config",
            json={"shortmail": {
                "address_lifetime_hours": 24, "takes_per_domain_per_minute": 3, "allow_api_creation": False,
            }},
            headers=ADMIN,
        )
        assert res.status_code == 200, res.text
        saved = yaml.safe_load(config_path.read_text(encoding="utf-8"))["shortmail"]
        assert saved == {
            "address_lifetime_hours": 24, "takes_per_domain_per_minute": 3, "allow_api_creation": False,
        }
        # Nothing else in the file was touched.
        assert yaml.safe_load(config_path.read_text(encoding="utf-8"))["admin"] == {
            "token": settings.ADMIN_TOKEN,
        }

    @pytest.mark.parametrize("patch", [
        {"mx_check_minutes": 1},                 # below 5
        {"mx_check_minutes": 1441},
        {"takes_per_domain_per_minute": 0},      # below 1
        {"takes_per_domain_per_minute": 21},
        {"max_storage_mb": -1},
        {"create_per_minute": -5},
        {"allow_api_creation": "yes"},           # not a boolean
        {"address_lifetime_hours": "twelve"},
        {"not_a_setting": 1},
    ])
    def test_out_of_range_values_are_refused(self, client, db_session, config_path, patch):
        import yaml

        res = client.put("/api/v1/admin/config", json={"shortmail": patch}, headers=ADMIN)
        assert res.status_code == 400, res.text
        assert "shortmail" not in yaml.safe_load(config_path.read_text(encoding="utf-8"))


class TestSchemaGuard:
    def test_missing_tables_answer_503_with_the_migration_name(self, client, db_session):
        _domain(db_session, "one.test")
        ShortEmail.__table__.drop(db_session.get_bind())
        ShortAddress.__table__.drop(db_session.get_bind())
        ShortDomain.__table__.drop(db_session.get_bind())

        for request in (
            lambda: client.post(CREATE),
            lambda: client.get(f"{ADMIN_ROOT}/stats", headers=ADMIN),
        ):
            res = request()
            assert res.status_code == 503
            assert "009_short_domains" in res.json()["detail"]
        # The regular endpoints are untouched by the missing migration.
        assert client.post("/api/v1/addresses").status_code == 200


# ---------------------------------------------------------------------------
# The MX check on a large pool: slices, order, slow lookups, retries
# ---------------------------------------------------------------------------

class _Clock:
    """time for the worker: a clock the test moves, and no sleeping."""

    now = 1000.0
    sleeps = None

    @classmethod
    def monotonic(cls):
        return cls.now

    @classmethod
    def sleep(cls, seconds):
        cls.sleeps.append(seconds)


def _written(db_session):
    """How many domains are usable, read as another client would between two
    slices."""
    other = db_session.bind.connect()
    try:
        return other.execute(sql_text("select count(*) from short_domains where mx_ok = 1")).scalar()
    finally:
        other.close()


def _overdue(db, count, prefix="old"):
    """Healthy domains that are due for their regular check, the longest overdue first."""
    for index in range(count):
        _domain(
            db, "%s-%02d.test" % (prefix, index), mx_ok=True,
            checked_at=datetime.utcnow() - timedelta(hours=8),
            next_check_at=datetime.utcnow() - timedelta(hours=3) + timedelta(minutes=index),
        )


def _unchecked(db, count, prefix="bulk"):
    """An import: never checked, due now."""
    for index in range(count):
        _domain(db, "%s-%02d.test" % (prefix, index), mx_ok=False, next_check_at=datetime.utcnow())


class TestMxCheckSlices:
    def _lookup(self, db, monkeypatch, seen=None, written=None):
        def lookup(name):
            if seen is not None:
                seen.append(name)
            if written is not None:
                written[name] = _written(db)
            return mxcheck.Verdict(mxcheck.OK, ["mx.mine.test"])

        monkeypatch.setattr(mxcheck, "lookup_mx", lookup)
        return lookup

    def test_a_backlog_is_checked_in_slices_and_every_slice_is_written(self, db_session, monkeypatch):
        """What a pass holds in memory and writes at a time is bounded, so a
        pool of half a million is worked through without one huge transaction."""
        db = db_session
        monkeypatch.setattr(worker, "SLICE_ROWS", 4)
        monkeypatch.setattr(worker, "CHECK_CONCURRENCY", 1)
        _unchecked(db, 10)
        written = {}
        self._lookup(db, monkeypatch, written=written)

        assert worker.check_due_domains(db) == 10
        db.expire_all()
        assert db.query(ShortDomain).filter(ShortDomain.mx_ok.is_(True)).count() == 10
        # Nothing is written while the first four are looked up; by the time
        # the third slice is, the eight before it are in.
        assert written == {
            "bulk-00.test": 0, "bulk-01.test": 0, "bulk-02.test": 0, "bulk-03.test": 0,
            "bulk-04.test": 4, "bulk-05.test": 4, "bulk-06.test": 4, "bulk-07.test": 4,
            "bulk-08.test": 8, "bulk-09.test": 8,
        }, written

    def test_a_fresh_import_goes_before_the_backlog(self, db_session, monkeypatch):
        """Never-checked domains are first in line, however many are overdue
        behind them: an import does not wait for a large backlog."""
        db = db_session
        monkeypatch.setattr(worker, "SLICE_ROWS", 3)
        monkeypatch.setattr(worker, "CHECK_CONCURRENCY", 1)
        _overdue(db, 6)
        _unchecked(db, 2, "fresh")
        seen = []
        self._lookup(db, monkeypatch, seen=seen)

        assert worker.check_due_domains(db) == 8
        assert seen == [
            "fresh-00.test", "fresh-01.test", "old-00.test",
            "old-01.test", "old-02.test", "old-03.test", "old-04.test", "old-05.test",
        ]

    def test_an_import_landing_during_a_pass_does_not_wait_for_the_backlog(self, db_session, monkeypatch):
        db = db_session
        monkeypatch.setattr(worker, "SLICE_ROWS", 3)
        monkeypatch.setattr(worker, "CHECK_CONCURRENCY", 1)
        _overdue(db, 6)
        seen = []

        def lookup(name):
            seen.append(name)
            if name == "old-00.test":
                # An import lands while the first slice is being looked up.
                other = db.bind.connect()
                try:
                    other.execute(sql_text(
                        "insert into short_domains (domain, enabled, auto_disabled, mx_ok, mx_records, "
                        "check_error, next_check_at, take_minute, take_count, taken_total, last_taken_at, "
                        "created_at, category, suffix, gone_streak) "
                        "values ('new.test', 1, 0, 0, '', '', :now, 0, 0, 0, :now, :now, '', '', 0)"
                    ), {"now": datetime.utcnow()})
                    other.commit()
                finally:
                    other.close()
            return mxcheck.Verdict(mxcheck.OK, ["mx.mine.test"])

        monkeypatch.setattr(mxcheck, "lookup_mx", lookup)
        assert worker.check_due_domains(db) == 7
        # Picked up by the very next slice, before the rest of the backlog.
        assert seen == [
            "old-00.test", "old-01.test", "old-02.test", "new.test", "old-03.test", "old-04.test", "old-05.test",
        ]
        db.expire_all()
        assert db.query(ShortDomain).filter(ShortDomain.domain == "new.test").one().status() == "ready"

    def test_a_slow_slice_is_written_as_far_as_it_got(self, db_session, monkeypatch):
        """A zone that answers with timeouts must not hold back the verdicts
        of the names that were answered: a slice that runs long is written in
        parts."""
        db = db_session
        monkeypatch.setattr(worker, "SLICE_ROWS", 10)
        monkeypatch.setattr(worker, "LOOKUP_CHUNK", 2)
        monkeypatch.setattr(worker, "COMMIT_AFTER_SECONDS", 0)
        monkeypatch.setattr(worker, "CHECK_CONCURRENCY", 1)
        _unchecked(db, 6)
        written = {}
        self._lookup(db, monkeypatch, written=written)

        assert worker.check_due_domains(db) == 6
        assert [written["bulk-%02d.test" % index] for index in range(6)] == [0, 0, 2, 2, 4, 4]

    def test_the_checker_pauses_when_the_resolver_stops_answering(self, db_session, dns_answers, monkeypatch):
        db = db_session
        monkeypatch.setattr(worker, "SLICE_ROWS", 10)
        pauses = []
        monkeypatch.setattr(worker, "_pause", pauses.append)
        monkeypatch.setattr(settings, "HOSTNAME", "mx.mine.test")
        _unchecked(db, 10)
        names = ["bulk-%02d.test" % index for index in range(10)]

        dns_answers({name: dns.exception.Timeout() for name in names})
        worker.check_due_domains(db)
        # Asked on only after a pause; no state was changed meanwhile.
        assert pauses == [worker.UNANSWERED_PAUSE_SECONDS]
        assert db.query(ShortDomain).filter(ShortDomain.mx_ok.is_(True)).count() == 0
        assert db.query(ShortDomain).filter(ShortDomain.checked_at.isnot(None)).count() == 0

        # A slice in which the resolver answers mostly: no pause.
        for row in db.query(ShortDomain):
            row.next_check_at = datetime.utcnow()
        db.commit()
        dns_answers({name: (dns.exception.Timeout() if index < 6 else ["mx.mine.test"]) for index, name in enumerate(names)})
        worker.check_due_domains(db)
        assert pauses == [worker.UNANSWERED_PAUSE_SECONDS]
        assert db.query(ShortDomain).filter(ShortDomain.mx_ok.is_(True)).count() == 4

    def test_each_unanswered_look_in_a_row_waits_longer(self, db_session, dns_answers, monkeypatch):
        """A zone that stays silent must not cost more than a healthy domain:
        2, 8, 32, 128 minutes, then the regular interval."""
        db = db_session
        row = _domain(db, "silent.test", mx_ok=False, next_check_at=datetime.utcnow())
        dns_answers({"silent.test": dns.exception.Timeout()})
        waits = []
        for _ in range(5):
            row.next_check_at = datetime.utcnow()
            db.commit()
            before = datetime.utcnow()
            assert worker.check_due_domains(db) == 1
            db.refresh(row)
            waits.append(row.next_check_at - before)
        low = (timedelta(minutes=1), timedelta(minutes=7), timedelta(minutes=31), timedelta(minutes=127))
        high = (timedelta(minutes=2, seconds=5), timedelta(minutes=8, seconds=5),
                timedelta(minutes=32, seconds=5), timedelta(minutes=480, seconds=1))
        for wait, shortest, longest in zip(waits[:4], low, high):
            assert shortest < wait <= longest, (waits,)
        # Never later than the regular round.
        assert timedelta(minutes=479, seconds=59) <= waits[4] <= timedelta(minutes=480, seconds=1), waits

        # An answered look starts the count over.
        dns_answers({"silent.test": dns.resolver.NXDOMAIN()})
        row.next_check_at = datetime.utcnow()
        db.commit()
        worker.check_due_domains(db)
        dns_answers({"silent.test": dns.exception.Timeout()})
        row.next_check_at = datetime.utcnow()
        db.commit()
        before = datetime.utcnow()
        worker.check_due_domains(db)
        db.refresh(row)
        assert timedelta(minutes=1) < row.next_check_at - before <= timedelta(minutes=2, seconds=5)

    def test_a_round_longer_than_the_interval_is_reported(self, db_session, dns_answers, monkeypatch, caplog):
        """With a pool too large for the interval the checks fall behind: the
        log says so, once per round."""
        import logging

        db = db_session
        monkeypatch.setattr(worker, "SLICE_ROWS", 2)
        monkeypatch.setattr(worker, "time", _Clock)
        monkeypatch.setattr(worker, "mx_check_minutes", lambda: 5)
        _Clock.now, _Clock.sleeps = 1000.0, []
        _unchecked(db, 6)

        def lookup(name):
            _Clock.now += 100  # each look-up of the slice takes its time
            return mxcheck.Verdict(mxcheck.OK, ["mx.mine.test"])

        monkeypatch.setattr(mxcheck, "lookup_mx", lookup)
        with caplog.at_level(logging.WARNING, logger="app.short.worker"):
            assert worker.check_due_domains(db) == 6
        warnings = [record.getMessage() for record in caplog.records if record.levelno == logging.WARNING]
        assert len(warnings) == 1 and "longer than mx_check_minutes (5 minutes)" in warnings[0], warnings
        assert _Clock.sleeps == []


class TestMxNameservers:
    """``shortmail.mx_nameservers``: the resolvers the MX check asks."""

    def test_the_list_is_validated(self):
        clean = mxcheck.validate_nameservers
        assert clean([" 192.0.2.1 ", "198.51.100.1", "192.0.2.1"]) == ["192.0.2.1", "198.51.100.1"]
        # From a hand-edited file: what is not an address is dropped, the rest is used.
        assert clean(["192.0.2.1", "not an address", 1234]) == ["192.0.2.1"]
        assert clean("192.0.2.1") == [] and clean(None) == []
        for broken in ("192.0.2.1", None, ["a"], {"a": 1}, ["192.0.2.1", "198.51.100.1", "203.0.113.1", "192.0.2.2"],
                       ["192.0.2.1", "x"]):
            with pytest.raises(ValueError, match="shortmail.mx_nameservers"):
                clean(broken, strict=True)

    def test_the_lookups_ask_the_configured_resolvers(self, monkeypatch):
        made = []

        class Resolver:
            def __init__(self):
                self.timeout = self.lifetime = None
                self.nameservers = None
                made.append(self)

            def resolve(self, domain, rdtype):
                return [_Answer("mx.mine.test")]

        monkeypatch.setattr(mxcheck.dns.resolver, "Resolver", Resolver)
        monkeypatch.setattr(settings, "HOSTNAME", "mx.mine.test")
        monkeypatch.setattr(settings, "SHORT_MX_NAMESERVERS", ["192.0.2.1", "198.51.100.1"])
        assert mxcheck.lookup_mx("a.test").kind == mxcheck.OK
        assert made[-1].nameservers == ["192.0.2.1", "198.51.100.1"]
        # A changed setting is used by the very next look-up.
        monkeypatch.setattr(settings, "SHORT_MX_NAMESERVERS", ["203.0.113.1"])
        mxcheck.lookup_mx("a.test")
        assert made[-1].nameservers == ["203.0.113.1"]
        # Empty: the server's own resolver.
        monkeypatch.setattr(settings, "SHORT_MX_NAMESERVERS", [])
        mxcheck.lookup_mx("a.test")
        assert made[-1].nameservers is None

    def test_saving_the_list(self, client, config_file):
        def saving(value):
            return client.put("/api/v1/admin/config", json={"shortmail": {"mx_nameservers": value}}, headers=ADMIN)

        def saved():
            return client.get("/api/v1/admin/config", headers=ADMIN).json()["config"]["shortmail"]["mx_nameservers"]

        res = saving([" 192.0.2.1 ", "198.51.100.1"])
        assert res.status_code == 200, res.text
        assert res.json()["restart_required"] is False
        assert saved() == ["192.0.2.1", "198.51.100.1"]
        for broken in ("192.0.2.1", ["not-an-address"], ["192.0.2.1", "198.51.100.1", "203.0.113.1", "192.0.2.2"]):
            res = saving(broken)
            assert res.status_code == 400 and "shortmail.mx_nameservers" in res.json()["detail"], res.text
        assert saved() == ["192.0.2.1", "198.51.100.1"]
        assert saving([]).status_code == 200 and saved() == []


class TestFiling:
    """Where a domain belongs is stored with it (migration 011), filed by the
    rule of the category list."""

    def _listing(self, client, **params):
        return TestCategories()._listing(client, **params)

    def _names(self, body):
        return TestCategories._names(body)

    def _filed(self, db):
        db.expire_all()
        return {row.domain: (row.category, row.suffix) for row in db.query(ShortDomain)}

    def test_an_import_stores_where_each_domain_is_filed(self, client, db_session):
        res = client.post(
            f"{ADMIN_ROOT}/domains", json={"domains": ["A.ipv64.net", "plain.example", "x.us.ci.ipv64.net"]},
            headers=ADMIN,
        )
        assert res.status_code == 200 and res.json()["added"] == 3, res.text
        assert self._filed(db_session) == {
            "a.ipv64.net": ("ipv64", "ipv64.net"), "plain.example": ("", ""),
            # Ends with a suffix of two categories: the first one in the list wins.
            "x.us.ci.ipv64.net": ("ipv64", "ipv64.net"),
        }
        listed = {
            row["domain"]: row["category"] for row in self._listing(client, per_page=100)["items"]
        }
        assert listed == {"a.ipv64.net": "ipv64", "plain.example": None, "x.us.ci.ipv64.net": "ipv64"}

    def test_another_list_files_the_pool_again(self, client, db_session, monkeypatch):
        db = db_session
        _domain(db, "one.example")
        _domain(db, "two.test.example")   # ends with both suffixes of the list
        monkeypatch.setattr(settings, "SHORT_CATEGORIES", [{"name": "own", "suffixes": ["example", "test.example"]}])
        # Filed by the first request that finds the new list.
        assert self._names(self._listing(client, category="own")) == ["one.example", "two.test.example"]
        assert self._filed(db) == {
            "one.example": ("own", "example"),
            # Ends with two suffixes of the list: filed under the first of them.
            "two.test.example": ("own", "example"),
        }
        stats = client.get(f"{ADMIN_ROOT}/stats", headers=ADMIN).json()
        assert [(item["suffix"], item["total"]) for item in stats["categories"][0]["suffix_counts"]] == [
            ("example", 2), ("test.example", 0),
        ]

        # The same suffixes in the other order: the name that ends with both
        # moves, and is counted and listed under its new suffix only.
        monkeypatch.setattr(settings, "SHORT_CATEGORIES", [{"name": "own", "suffixes": ["test.example", "example"]}])
        assert self._names(self._listing(client, category="own", suffix="test.example")) == ["two.test.example"]
        assert self._names(self._listing(client, category="own", suffix="example")) == ["one.example"]
        assert self._filed(db)["two.test.example"] == ("own", "test.example")
        stats = client.get(f"{ADMIN_ROOT}/stats", headers=ADMIN).json()
        assert [(item["suffix"], item["total"]) for item in stats["categories"][0]["suffix_counts"]] == [
            ("test.example", 1), ("example", 1),
        ]

        # Back to the defaults: in no category again.
        monkeypatch.setattr(settings, "SHORT_CATEGORIES", DEFAULT_SHORT_CATEGORIES)
        assert self._names(self._listing(client, uncategorized="true")) == ["one.example", "two.test.example"]
        assert set(self._filed(db).values()) == {("", "")}

    def test_rows_stored_without_a_filing_are_filed_on_the_way(self, client, db_session):
        """Rows the earlier version inserts carry no filing (its columns are
        empty): the first request of a process that needs them files them."""
        row = _domain(db_session, "a.ipv64.net", category="", suffix="")
        categories.forget_filed()
        assert self._listing(client, category="ipv64")["total"] == 1
        db_session.refresh(row)
        assert (row.category, row.suffix) == ("ipv64", "ipv64.net")

    def test_the_leader_files_the_pool_again(self, db_session, monkeypatch):
        """Now and then, whatever this process believes: a row stored by a
        process whose copy of the list was seconds old is put right too."""
        from tests.conftest import TestingSessionLocal

        row = _domain(db_session, "a.ipv64.net", category="stale", suffix="old")
        monkeypatch.setattr(worker, "SessionLocal", TestingSessionLocal)
        worker._file_pool()
        db_session.refresh(row)
        assert (row.category, row.suffix) == ("ipv64", "ipv64.net")

    def test_filing_only_writes_what_moved(self, db_session):
        for name in ("a.ipv64.net", "b.example", "c.home64.de"):
            _domain(db_session, name)
        with _queries_on(db_session, "short_domains") as statements:
            assert categories.file(db_session) == 0
        # The read; nothing to write.
        assert len([statement for statement in statements if "short_domains" in statement]) == 1
        assert categories.filing_of("x.us.ci.ipv64.net") == ("ipv64", "ipv64.net")
        assert categories.filing_of("plain.example") == ("", "")

    def test_a_missing_column_of_the_migration_answers_503(self, client, db_session):
        _domain(db_session, "one.test")
        db_session.execute(sql_text("ALTER TABLE short_domains DROP COLUMN category"))
        db_session.commit()
        res = client.get(f"{ADMIN_ROOT}/stats", headers=ADMIN)
        assert res.status_code == 503 and "011_short_domain_scale" in res.json()["detail"], res.text
