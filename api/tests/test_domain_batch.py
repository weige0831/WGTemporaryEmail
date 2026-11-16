"""Bulk domain import: one domain per line, with messy real-world input.

The endpoint has to be forgiving (people paste URLs, wildcards, comma lists)
while never writing a half-applied config: everything is validated first and
the whole batch goes in as a single config update.
"""

import io
import os

import pytest
import yaml

from app.config import settings

from tests.test_hardening import admin_headers


@pytest.fixture
def config_file():
    """A writable config.yaml at settings.CONFIG_PATH (test mode points at /tmp)."""
    path = settings.CONFIG_PATH
    directory = os.path.dirname(path)
    if directory:
        os.makedirs(directory, exist_ok=True)
    original = io.open(path, encoding='utf-8').read() if os.path.exists(path) else None
    data = {
        'domains': ['tempmail.example.com'],
        'admin': {'token': settings.ADMIN_TOKEN},
        'integration': {'api_key': settings.INTEGRATION_API_KEY},
        'server': {'hostname': 'mx.tempmail.example.com', 'docs_enabled': True},
        'web': {'hostname': 'web.tempmail.example.com', 'allow_ip_access': True},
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


@pytest.fixture
def no_dns(monkeypatch):
    """Count MX checks instead of performing DNS lookups."""
    import app.routers.admin as admin_router

    calls = []

    def fake(domain):
        calls.append(domain)
        return {'domain': domain, 'expected': 'mx.tempmail.example.com',
                'records': [], 'matches': False, 'error': None}

    monkeypatch.setattr(admin_router, 'check_domain_mx', fake)
    return calls


def _saved(path):
    return yaml.safe_load(io.open(path, encoding='utf-8'))


def _post(client, domains, check=False):
    return client.post('/api/v1/admin/domains/batch',
                       json={'domains': domains, 'check': check},
                       headers=admin_headers())


class TestBulkImport:
    def test_one_domain_per_line(self, client, config_file, no_dns):
        res = _post(client, 'a.example.com\nb.example.com\nc.example.com')
        assert res.status_code == 200
        body = res.json()
        assert body['added'] == ['a.example.com', 'b.example.com', 'c.example.com']
        assert _saved(config_file)['domains'] == [
            'tempmail.example.com', 'a.example.com', 'b.example.com', 'c.example.com',
        ]

    def test_accepts_a_list_too(self, client, config_file, no_dns):
        res = _post(client, ['a.example.com', 'b.example.com'])
        assert res.json()['added'] == ['a.example.com', 'b.example.com']

    def test_forgiving_about_pasted_input(self, client, config_file, no_dns):
        res = _post(client, '\n'.join([
            '  HTTPS://Mail.Example.Org/path  ',
            '*.wild.example.com',
            'trailing.example.com.',
            'user@at.example.com',
            'comma.example.com, second.example.com',
            '# a comment',
            '',
        ]))
        assert res.json()['added'] == [
            # A leading "*." is kept: it now means "wildcard domain".
            'mail.example.org', '*.wild.example.com', 'trailing.example.com',
            'at.example.com', 'comma.example.com', 'second.example.com',
        ]

    def test_already_configured_is_skipped_not_an_error(self, client, config_file, no_dns):
        res = _post(client, 'tempmail.example.com\nnew.example.com')
        body = res.json()
        assert body['added'] == ['new.example.com']
        assert body['skipped'] == ['tempmail.example.com']

    def test_duplicates_inside_the_request_are_collapsed(self, client, config_file, no_dns):
        res = _post(client, 'dup.example.com\nDUP.example.com\ndup.example.com')
        body = res.json()
        assert body['added'] == ['dup.example.com']
        assert body['skipped'] == []

    def test_invalid_entries_are_reported_and_do_not_block_the_rest(
            self, client, config_file, no_dns):
        res = _post(client, 'ok.example.com\nnot a domain\n-bad.example.com\nok.example.com')
        body = res.json()
        assert body['added'] == ['ok.example.com']
        assert body['invalid'] == ['not a domain', '-bad.example.com']
        assert 'not a domain' not in _saved(config_file)['domains']

    def test_domain_cap_is_reported_as_limited(self, client, config_file, no_dns):
        import app.routers.admin as admin_router

        # Fill up to one below the cap, then import two more.
        config = yaml.safe_load(io.open(config_file, encoding='utf-8'))
        config['domains'] = ['d%d.example.com' % i for i in range(admin_router._MAX_DOMAINS - 1)]
        io.open(config_file, 'w', encoding='utf-8', newline=chr(10)).write(
            yaml.safe_dump(config, sort_keys=False))

        res = _post(client, 'last.example.com\noverflow.example.com')
        body = res.json()
        assert body['added'] == ['last.example.com']
        assert body['limited'] == ['overflow.example.com']
        assert len(_saved(config_file)['domains']) == admin_router._MAX_DOMAINS

    def test_too_many_lines_is_rejected(self, client, config_file, no_dns):
        import app.routers.admin as admin_router

        res = _post(client, '\n'.join('d%d.example.com' % i
                                      for i in range(admin_router._MAX_BATCH_LINES + 1)))
        assert res.status_code == 400

    def test_mx_checks_are_bounded(self, client, config_file, no_dns):
        import app.routers.admin as admin_router

        count = admin_router._MAX_BATCH_CHECKS + 5
        res = _post(client, '\n'.join('c%d.example.com' % i for i in range(count)), check=True)
        body = res.json()
        assert len(body['added']) == count
        assert len(body['checks']) == admin_router._MAX_BATCH_CHECKS
        assert len(no_dns) == admin_router._MAX_BATCH_CHECKS

    def test_check_can_be_skipped(self, client, config_file, no_dns):
        res = _post(client, 'nocheck.example.com', check=False)
        assert res.json()['added'] == ['nocheck.example.com']
        assert no_dns == []

    def test_empty_input_changes_nothing(self, client, config_file, no_dns):
        res = _post(client, '   \n\n# only comments\n')
        body = res.json()
        assert body['added'] == [] and body['invalid'] == []
        assert _saved(config_file)['domains'] == ['tempmail.example.com']
