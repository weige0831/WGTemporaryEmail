"""Windowed statistics: the daily counters behind the dashboard.

The point of the counters is that cleanup deletes the rows they describe, so a
month-long window cannot be answered from the live tables.
"""

import io
import os
from datetime import datetime, timedelta

import pytest
import yaml

from app import stats
from app.config import settings
from app.models import Address, StatsDaily

from tests.conftest import TestingSessionLocal
from tests.test_hardening import admin_headers


@pytest.fixture(autouse=True)
def stats_session():
    """Point the counters at the test database.

    stats.bump() deliberately opens its own session (so a counter failure can
    never roll back the caller's work). Under TESTING that would be a different
    in-memory database than the request session, so redirect it.
    """
    import app.cleanup as cleanup_module
    import app.stats as stats_module

    original = stats_module.SessionLocal
    cleanup_original = cleanup_module.SessionLocal
    stats_module.SessionLocal = TestingSessionLocal
    cleanup_module.SessionLocal = TestingSessionLocal
    # Tests in other modules may have left unflushable deltas while the
    # production session was pointed at a different in-memory database.
    stats_module.reset_buffer()
    yield
    stats_module.reset_buffer()
    stats_module.SessionLocal = original
    cleanup_module.SessionLocal = cleanup_original


@pytest.fixture
def config_file():
    path = settings.CONFIG_PATH
    directory = os.path.dirname(path)
    if directory:
        os.makedirs(directory, exist_ok=True)
    original = io.open(path, encoding='utf-8').read() if os.path.exists(path) else None
    data = {
        'domains': ['tempmail.example.com'],
        'admin': {'token': settings.ADMIN_TOKEN},
        'server': {'hostname': 'mx.tempmail.example.com', 'docs_enabled': True},
    }
    with io.open(path, 'w', encoding='utf-8', newline=chr(10)) as f:
        yaml.safe_dump(data, f, sort_keys=False)
    yield path
    if original is None:
        for leftover in (path, path + '.bak'):
            if os.path.exists(leftover):
                os.remove(leftover)
    else:
        with io.open(path, 'w', encoding='utf-8', newline=chr(10)) as f:
            f.write(original)


def _seed(day_offset: int, **counters):
    """Write a counter row for the day `day_offset` days before today."""
    day = stats.today() - timedelta(days=day_offset)
    session = TestingSessionLocal()
    try:
        session.merge(StatsDaily(day=day, **counters))
        session.commit()
    finally:
        session.close()


def _today_row(session):
    return session.query(StatsDaily).filter(StatsDaily.day == stats.today()).one()


def _overview(client, window='7d'):
    return client.get(f'/api/v1/admin/stats/overview?window={window}',
                      headers=admin_headers())


class TestBump:
    def test_creates_todays_row(self, db_session):
        stats.bump(addresses_created=1, emails_received=2)
        row = _today_row(db_session)
        assert (row.addresses_created, row.emails_received, row.permanent_created) == (1, 2, 0)

    def test_adds_to_the_existing_row(self, db_session):
        stats.bump(emails_received=1)
        stats.bump(emails_received=3, bytes_received=2048)
        row = _today_row(db_session)
        assert row.emails_received == 4
        assert row.bytes_received == 2048

    def test_zero_deltas_do_not_create_a_row(self, db_session):
        stats.bump(emails_received=0)
        assert db_session.query(StatsDaily).count() == 0

    def test_unknown_field_is_rejected(self, db_session):
        with pytest.raises(ValueError):
            stats.bump(nonsense=1)

    def test_a_counter_failure_does_not_raise(self, db_session, monkeypatch):
        # Statistics are best effort: the caller's real work must survive.
        monkeypatch.setattr(stats, 'SessionLocal', lambda: (_ for _ in ()).throw(RuntimeError('no db')))
        stats.bump(emails_received=1)   # must not raise


class TestCountingHooks:
    def test_creating_a_temporary_address_counts(self, client, db_session):
        assert client.post('/api/v1/addresses', json={}).status_code == 200
        assert _today_row(db_session).addresses_created == 1

    def test_creating_a_permanent_mailbox_counts(self, client, db_session):
        res = client.post('/api/v1/permanent-addresses',
                          json={'username': 'statscount', 'domain': 'tempmail.example.com'})
        assert res.status_code == 200
        row = _today_row(db_session)
        assert row.permanent_created == 1
        assert row.addresses_created == 0

    def test_cleanup_reports_what_it_deleted(self, monkeypatch):
        import app.cleanup as cleanup_module

        recorded = []
        monkeypatch.setattr(stats, 'bump', lambda **kw: recorded.append(kw))

        class _Result:
            rowcount = 7

        class _Session:
            def execute(self, *a, **kw):
                return _Result()

            def commit(self):
                pass

            def rollback(self):
                pass

            def close(self):
                pass

        monkeypatch.setattr(cleanup_module, 'SessionLocal', lambda: _Session())
        assert cleanup_module.cleanup_expired_addresses() == 7
        assert recorded == [{'addresses_deleted': 7}]

    def test_retention_cleanup_reports_purged_mail(self, monkeypatch):
        import app.cleanup as cleanup_module

        recorded = []
        monkeypatch.setattr(stats, 'bump', lambda **kw: recorded.append(kw))

        class _Result:
            rowcount = 4

        class _Session:
            def execute(self, *a, **kw):
                return _Result()

            def commit(self):
                pass

            def rollback(self):
                pass

            def close(self):
                pass

        monkeypatch.setattr(cleanup_module, 'SessionLocal', lambda: _Session())
        cleanup_module.cleanup_permanent_email_retention()
        assert recorded == [{'emails_purged': 4}]


class TestOverview:
    def test_requires_admin_token(self, client, config_file):
        assert client.get('/api/v1/admin/stats/overview').status_code == 401

    def test_empty_database_returns_zeroes(self, client, config_file):
        body = _overview(client).json()
        assert body['created'] == {'total': 0, 'temporary': 0, 'permanent': 0}
        assert body['received']['total'] == 0
        assert body['purged'] == {'addresses': 0, 'emails': 0}
        assert body['peak_day'] is None
        assert body['live']['addresses_total'] == 0

    def test_window_totals_only_include_the_window(self, client, config_file, db_session):
        _seed(0, emails_received=5, permanent_emails_received=2, addresses_created=3,
              permanent_created=1, emails_purged=4, addresses_deleted=2)
        _seed(3, emails_received=10)
        _seed(10, emails_received=100)   # outside both windows below

        week = _overview(client, '7d').json()
        assert week['received']['total'] == 15
        assert week['received']['permanent'] == 2
        assert week['created'] == {'total': 4, 'temporary': 3, 'permanent': 1}
        assert week['purged'] == {'addresses': 2, 'emails': 4}

        day = _overview(client, '1d').json()
        assert day['received']['total'] == 5
        assert day['created']['total'] == 4

        all_time = _overview(client, 'all').json()
        assert all_time['received']['total'] == 115

    def test_series_is_daily_and_gapless_for_short_windows(self, client, config_file,
                                                           db_session):
        _seed(0, emails_received=1)
        _seed(2, emails_received=2)

        body = _overview(client, '7d').json()
        assert body['series_bucket_days'] == 1
        assert len(body['series']) == 7            # one point per day, gaps included
        assert body['series'][-1]['emails_received'] == 1
        assert body['series'][-3]['emails_received'] == 2
        assert body['series'][-2]['emails_received'] == 0

    def test_long_windows_are_bucketed(self, client, config_file, db_session):
        _seed(1, emails_received=7)

        year = _overview(client, '365d').json()
        assert year['series_bucket_days'] == 7
        assert sum(p['emails_received'] for p in year['series']) == 7

        everything = _overview(client, 'all').json()
        assert everything['series_bucket_days'] == 30
        assert sum(p['emails_received'] for p in everything['series']) == 7

    def test_averages_and_peak(self, client, config_file, db_session):
        _seed(0, emails_received=10)
        _seed(1, emails_received=2)

        body = _overview(client, '7d').json()
        assert body['averages']['received_per_day'] == round(12 / 7, 2)
        assert body['peak_day'] == {'day': stats.today().isoformat(), 'received': 10}

    def test_live_counts_come_from_the_tables(self, client, config_file, db_session):
        client.post('/api/v1/addresses', json={})
        client.post('/api/v1/permanent-addresses',
                    json={'username': 'livecount', 'domain': 'tempmail.example.com'})

        live = _overview(client).json()['live']
        assert live['addresses_total'] == 2
        assert live['addresses_active'] == 2
        assert live['addresses_permanent'] == 1
        assert live['domains'] == ['tempmail.example.com']
        assert live['db_ok'] is True

    def test_invalid_window_is_rejected(self, client, config_file):
        assert _overview(client, '42d').status_code == 400

    def test_tallies_are_cached_for_the_configured_ttl(self, client, config_file,
                                                       db_session, monkeypatch):
        import app.routers.admin as admin_router

        monkeypatch.setattr(settings, 'STATS_CACHE_SECONDS', 60)
        admin_router._stats_cache.clear()
        assert _overview(client).json()['live']['addresses_total'] == 0

        # A row added behind the cache's back stays invisible inside the TTL...
        client.post('/api/v1/addresses', json={})
        assert _overview(client).json()['live']['addresses_total'] == 0

        # ...and appears as soon as the cache is disabled (0 = no caching).
        monkeypatch.setattr(settings, 'STATS_CACHE_SECONDS', 0)
        admin_router._stats_cache.clear()
        assert _overview(client).json()['live']['addresses_total'] == 1

    def test_the_original_stats_endpoint_still_works(self, client, config_file, db_session):
        # Kept for compatibility: clients and docs referenced it.
        res = client.get('/api/v1/admin/stats', headers=admin_headers())
        assert res.status_code == 200
        assert 'emails_24h' in res.json()
