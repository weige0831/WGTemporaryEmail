"""MX lookups behind the domain check.

The check runs from the server, so it must work from networks where
dns.google is unreachable (mainland China): the container's own resolver is
tried first, and domestic DNS-over-HTTPS endpoints come before the global one.
"""

import io
import os

import pytest
import yaml

from app.config import settings

from tests.test_hardening import admin_headers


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


class _FakeAnswer:
    def __init__(self, exchange):
        self.exchange = exchange


class _FakeResolver:
    """Stand-in for the dnspython module surface the code uses."""

    class NoAnswer(Exception):
        pass

    class NXDOMAIN(Exception):
        pass

    def __init__(self, answers=None, error=None):
        self._answers = answers or []
        self._error = error
        self.queries = []

    def resolve(self, domain, rtype, lifetime=None):
        self.queries.append((domain, rtype))
        if self._error:
            raise self._error
        return [_FakeAnswer(a) for a in self._answers]


@pytest.fixture
def admin_router():
    import app.routers.admin as module
    return module


@pytest.fixture
def expected_hostname(monkeypatch):
    """settings.HOSTNAME is not reloaded under TESTING, so set it directly."""
    monkeypatch.setattr(settings, 'HOSTNAME', 'mx.tempmail.example.com')
    return 'mx.tempmail.example.com'


class TestSystemResolver:
    def test_uses_the_containers_own_resolver(self, admin_router, monkeypatch, expected_hostname):
        fake = _FakeResolver(answers=['MX.Tempmail.Example.COM.'])
        monkeypatch.setattr(admin_router, '_dns_resolver', fake)

        result = admin_router.check_domain_mx('example.com')

        assert result['records'] == ['mx.tempmail.example.com']
        assert result['matches'] is True
        assert result['source'] == 'system'
        assert result['error'] is None
        assert fake.queries == [('example.com', 'MX')]

    def test_missing_mx_is_not_an_error(self, admin_router, monkeypatch):
        fake = _FakeResolver(error=_FakeResolver.NoAnswer())
        monkeypatch.setattr(admin_router, '_dns_resolver', fake)

        result = admin_router.check_domain_mx('example.com')

        assert result['records'] == []
        assert result['matches'] is False
        assert result['error'] is None    # a real answer: no MX configured
        assert result['source'] == 'system'

    def test_null_mx_is_reported_as_no_records(self, admin_router, monkeypatch,
                                               expected_hostname):
        # RFC 7505: "example.com. MX 0 ." means the domain accepts no mail.
        fake = _FakeResolver(answers=['.'])
        monkeypatch.setattr(admin_router, '_dns_resolver', fake)

        result = admin_router.check_domain_mx('example.com')

        assert result['records'] == []
        assert result['matches'] is False
        assert result['error'] is None

    def test_nonexistent_domain_is_not_an_error(self, admin_router, monkeypatch):
        fake = _FakeResolver(error=_FakeResolver.NXDOMAIN())
        monkeypatch.setattr(admin_router, '_dns_resolver', fake)

        result = admin_router.check_domain_mx('does-not-exist.example.com')
        assert result['records'] == []
        assert result['error'] is None


class TestDohFallback:
    def _patch_requests(self, monkeypatch, admin_router, failing=(), payload=None):
        """Record endpoint order; fail for hosts listed in `failing`."""
        calls = []

        class _Response:
            def __init__(self, data):
                self._data = data

            def raise_for_status(self):
                pass

            def json(self):
                return self._data

        def fake_get(url, params=None, headers=None, timeout=None):
            calls.append(url)
            for host in failing:
                if host in url:
                    raise OSError(f'connection to {host} failed')
            return _Response(payload or {})

        monkeypatch.setattr(admin_router.requests, 'get', fake_get)
        return calls

    def test_falls_back_to_doh_when_the_resolver_fails(self, admin_router, monkeypatch,
                                                       expected_hostname):
        monkeypatch.setattr(admin_router, '_dns_resolver',
                            _FakeResolver(error=OSError('no resolver')))
        calls = self._patch_requests(monkeypatch, admin_router, payload={
            'Answer': [{'type': 15, 'data': '10 mx.tempmail.example.com.'}],
        })

        result = admin_router.check_domain_mx('example.com')

        assert result['records'] == ['mx.tempmail.example.com']
        assert result['matches'] is True
        assert result['source'] == admin_router._DOH_ENDPOINTS[0]
        assert len(calls) == 1

    def test_domestic_endpoints_come_first(self, admin_router, monkeypatch):
        # dns.google is unreachable from mainland China, so it must not be the
        # endpoint the panel depends on.
        first = admin_router._DOH_ENDPOINTS[0]
        assert 'dns.google' not in first

    def test_tries_the_next_endpoint_when_one_is_blocked(self, admin_router, monkeypatch,
                                                        expected_hostname):
        monkeypatch.setattr(admin_router, '_dns_resolver',
                            _FakeResolver(error=OSError('no resolver')))
        calls = self._patch_requests(monkeypatch, admin_router,
                                     failing=('alidns',), payload={
            'Answer': [{'type': 15, 'data': '10 mx.tempmail.example.com.'}],
        })

        result = admin_router.check_domain_mx('example.com')

        assert len(calls) == 2
        assert 'alidns' in calls[0] and 'doh.pub' in calls[1]
        assert result['records'] == ['mx.tempmail.example.com']

    def test_all_paths_failing_reports_a_short_message(self, admin_router, monkeypatch):
        monkeypatch.setattr(admin_router, '_dns_resolver',
                            _FakeResolver(error=OSError('no resolver')))
        self._patch_requests(monkeypatch, admin_router,
                             failing=('alidns', 'doh.pub', 'dns.google'))

        result = admin_router.check_domain_mx('example.com')

        assert result['matches'] is False
        assert result['source'] is None
        # The panel renders this in a table cell: no traceback-sized text.
        assert result['error'] and len(result['error']) < 80
        assert 'HTTPSConnectionPool' not in result['error']


class TestEndpoints:
    def test_check_endpoint_reports_the_source(self, client, config_file, admin_router,
                                               monkeypatch, expected_hostname):
        monkeypatch.setattr(admin_router, '_dns_resolver',
                            _FakeResolver(answers=['mx.tempmail.example.com.']))
        res = client.get('/api/v1/admin/domains/check',
                         params={'domain': 'example.com'}, headers=admin_headers())
        body = res.json()
        assert res.status_code == 200
        assert body['matches'] is True
        assert body['source'] == 'system'
