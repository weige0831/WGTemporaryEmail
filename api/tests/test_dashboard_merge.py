"""The dashboard counts short-domain mailboxes like any other mailbox.

Only the statistics are shared (the user asked for one set of numbers):
creation, delivery and cleanup of the module's mail go into the same daily
counters, and the live counts on the dashboard include its tables. Pages,
settings and limits stay apart, and so do the storage figures - the module
enforces a cap of its own.
"""

from datetime import timedelta

import pytest
from sqlalchemy import text

from app import stats
from app.config import settings
from app.models import StatsDaily
from app.short import worker

from tests.conftest import TestingSessionLocal
from tests.test_short_module import _domain, _email, _mailbox

ADMIN = {"Authorization": "Bearer {}".format(settings.ADMIN_TOKEN)}
WEB = {"X-Web-Client": "1"}
CREATE = "/api/v1/short/addresses"
OVERVIEW = "/api/v1/admin/stats/overview"
SUMMARY = "/api/v1/admin/stats"


@pytest.fixture(autouse=True)
def counters(monkeypatch):
    """Point the counters at the test database (see test_stats_overview)."""
    monkeypatch.setattr(stats, "SessionLocal", TestingSessionLocal)
    monkeypatch.setattr(worker, "SessionLocal", TestingSessionLocal)
    stats.reset_buffer()
    yield
    stats.reset_buffer()


def _counter(field):
    return TestingSessionLocal().query(getattr(StatsDaily, field)).filter(
        StatsDaily.day == stats.today()).scalar() or 0


def _live(client):
    res = client.get(OVERVIEW, headers=ADMIN)
    assert res.status_code == 200, res.text
    return res.json()["live"]


class TestCounters:
    def test_a_short_domain_mailbox_counts_as_a_created_address(self, client, db_session):
        _domain(db_session, "ready.test")
        assert client.post(CREATE, headers=WEB).status_code == 200
        assert _counter("addresses_created") == 1

    def test_cleanup_of_the_module_counts_what_it_removed(self, db_session):
        domain = _domain(db_session, "ready.test")
        expired = _mailbox(db_session, domain, age=timedelta(hours=20))
        _mailbox(db_session, domain)
        _email(db_session, expired, subject="one")
        _email(db_session, expired, subject="two")

        assert worker.cleanup_expired(db=db_session) == 1

        assert _counter("addresses_deleted") == 1
        assert _counter("emails_purged") == 2

    def test_the_storage_cap_counts_the_mail_it_trims(self, db_session, monkeypatch):
        address = _mailbox(db_session, _domain(db_session, "ready.test"))
        _email(db_session, address, subject="newest", size=400_000, minutes_ago=1)
        _email(db_session, address, subject="older", size=400_000, minutes_ago=5)
        _email(db_session, address, subject="oldest", size=400_000, minutes_ago=9)
        monkeypatch.setattr(settings, "SHORT_MAX_STORAGE_MB", 1)

        assert worker.enforce_storage_limit(db_session) == 1
        assert _counter("emails_purged") == 1

    def test_the_window_reads_the_merged_counters(self, client, db_session):
        _domain(db_session, "ready.test")
        before = client.get(OVERVIEW, headers=ADMIN).json()

        assert client.post(CREATE, headers=WEB).status_code == 200
        # What the MX writes for a delivery to a short-domain mailbox.
        stats.bump(emails_received=1, bytes_received=1200)

        after = client.get(OVERVIEW, headers=ADMIN).json()
        assert after["created"]["total"] == before["created"]["total"] + 1
        assert after["created"]["temporary"] == before["created"]["temporary"] + 1
        assert after["received"]["total"] == before["received"]["total"] + 1
        assert after["received"]["bytes"] == before["received"]["bytes"] + 1200
        assert after["series"][-1]["addresses_created"] == before["series"][-1]["addresses_created"] + 1
        assert after["series"][-1]["emails_received"] == before["series"][-1]["emails_received"] + 1


class TestLiveCounts:
    def test_mailboxes_and_mail_of_both_kinds_are_counted_together(self, client, db_session):
        before = _live(client)
        assert client.post("/api/v1/addresses").status_code in (200, 201)
        domain = _domain(db_session, "ready.test")
        active = _mailbox(db_session, domain)
        _mailbox(db_session, domain, age=timedelta(hours=20))  # expired
        _email(db_session, active, subject="unread", size=300)
        _email(db_session, active, subject="read", size=500, minutes_ago=30, is_read=True)
        after = _live(client)

        for field, grown in (("addresses_total", 3), ("addresses_active", 2), ("emails_stored", 2),
                             ("emails_24h", 2), ("unread_emails", 1)):
            assert after[field] == before[field] + grown, field
        # The regular mailbox in this test has no mail, so both byte figures
        # are unchanged here; the module's are reported apart.
        assert after["storage_bytes"] == before["storage_bytes"]
        assert after["short_domain"]["storage_bytes"] == before["short_domain"]["storage_bytes"] + 800
        assert after["short_domain"]["addresses_total"] == before["short_domain"]["addresses_total"] + 2
        assert after["short_domain"]["addresses_active"] == before["short_domain"]["addresses_active"] + 1
        assert after["short_domain"]["emails_stored"] == before["short_domain"]["emails_stored"] + 2
        assert after["short_domain"]["max_storage_mb"] == settings.SHORT_MAX_STORAGE_MB
        assert after["addresses_permanent"] == before["addresses_permanent"]

    def test_the_summary_endpoint_merges_the_same_way(self, client, db_session):
        before = client.get(SUMMARY, headers=ADMIN).json()
        address = _mailbox(db_session, _domain(db_session, "ready.test"))
        _email(db_session, address, size=250)
        after = client.get(SUMMARY, headers=ADMIN).json()

        assert after["total_addresses"] == before["total_addresses"] + 1
        assert after["active_addresses"] == before["active_addresses"] + 1
        assert after["total_emails"] == before["total_emails"] + 1
        assert after["emails_24h"] == before["emails_24h"] + 1
        assert after["email_size_bytes"] == before["email_size_bytes"]
        assert after["short_domain"]["storage_bytes"] == before["short_domain"]["storage_bytes"] + 250

    def test_the_dashboard_still_works_before_the_module_migration(self, client, db_session):
        for table in ("short_attachments", "short_emails", "short_addresses", "short_domains"):
            db_session.execute(text("DROP TABLE %s" % table))
        db_session.commit()

        live = _live(client)
        assert live["short_domain"]["addresses_total"] == 0
        assert live["short_domain"]["emails_stored"] == 0
        res = client.get(SUMMARY, headers=ADMIN)
        assert res.status_code == 200, res.text
        assert res.json()["short_domain"]["storage_bytes"] == 0
