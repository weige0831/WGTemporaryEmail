"""Wildcard domains: "*.example.com" accepts any sub-domain.

A wildcard entry is configured like any other domain and then serves addresses
on arbitrary sub-domains (a.example.com, a.b.example.com). The MX applies the
same rule, so a unit test here plus the Go DomainSet tests keep both sides in
sync.
"""

import io
import os

import pytest
import yaml

from app import utils
from app.config import settings
from app.models import Address

from tests.test_hardening import admin_headers


@pytest.fixture
def config_file():
    path = settings.CONFIG_PATH
    directory = os.path.dirname(path)
    if directory:
        os.makedirs(directory, exist_ok=True)
    original = io.open(path, encoding='utf-8').read() if os.path.exists(path) else None
    data = {
        'domains': ['example.com'],
        'admin': {'token': settings.ADMIN_TOKEN},
        'server': {'hostname': 'mx.example.com', 'docs_enabled': True},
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
def wildcard_config():
    """*.jsip.us enabled, an exact domain too, nothing disabled."""
    domains, disabled = settings.DOMAINS, settings.DISABLED_DOMAINS
    settings.DOMAINS = ['example.com', '*.jsip.us']
    settings.DISABLED_DOMAINS = []
    yield settings
    settings.DOMAINS, settings.DISABLED_DOMAINS = domains, disabled


class TestMatching:
    def test_exact_and_wildcard_entries(self, wildcard_config):
        assert utils.domain_entry_for('example.com') == 'example.com'
        assert utils.domain_entry_for('abc.jsip.us') == '*.jsip.us'
        assert utils.domain_entry_for('a.b.jsip.us') == '*.jsip.us'
        assert utils.domain_entry_for('ABC.JSIP.US') == '*.jsip.us'

    def test_base_and_lookalikes_do_not_match(self, wildcard_config):
        # The wildcard covers sub-domains, not the base itself.
        assert utils.domain_entry_for('jsip.us') is None
        assert utils.domain_entry_for('xjsip.us') is None
        assert utils.domain_entry_for('abc.jsip.us.evil.com') is None
        assert utils.domain_entry_for('other.com') is None

    def test_longest_wildcard_wins(self):
        original = settings.DOMAINS
        settings.DOMAINS = ['*.example.com', '*.a.example.com']
        try:
            assert utils.domain_entry_for('x.a.example.com') == '*.a.example.com'
            assert utils.domain_entry_for('x.b.example.com') == '*.example.com'
        finally:
            settings.DOMAINS = original

    def test_syntax_check(self):
        assert utils.valid_domain_syntax('abc.jsip.us')
        assert not utils.valid_domain_syntax('*.jsip.us')
        assert not utils.valid_domain_syntax('a..b.com')
        assert not utils.valid_domain_syntax('')

    def test_default_domain_prefers_exact(self, wildcard_config):
        assert utils.default_domain() == 'example.com'

    def test_default_domain_generates_a_subdomain_for_wildcards_only(self):
        original = settings.DOMAINS
        settings.DOMAINS = ['*.jsip.us']
        try:
            domain = utils.default_domain()
            assert domain.endswith('.jsip.us')
            assert utils.valid_domain_syntax(domain)
        finally:
            settings.DOMAINS = original


class TestCreation:
    def test_temporary_address_on_a_subdomain(self, client, wildcard_config):
        res = client.post('/api/v1/addresses', json={'domain': 'team.jsip.us'})
        assert res.status_code == 200, res.text
        assert res.json()['email'].endswith('@team.jsip.us')

    def test_deep_subdomain(self, client, wildcard_config):
        res = client.post('/api/v1/addresses', json={'domain': 'a.b.jsip.us'})
        assert res.status_code == 200, res.text

    def test_permanent_mailbox_on_a_subdomain(self, client, wildcard_config):
        res = client.post('/api/v1/permanent-addresses',
                          json={'username': 'wilduser', 'domain': 'team.jsip.us'})
        assert res.status_code == 200, res.text
        assert res.json()['email'] == 'wilduser@team.jsip.us'

    def test_base_domain_is_still_rejected(self, client, wildcard_config):
        res = client.post('/api/v1/addresses', json={'domain': 'jsip.us'})
        assert res.status_code == 400

    def test_lookalike_domain_is_rejected(self, client, wildcard_config):
        res = client.post('/api/v1/addresses', json={'domain': 'abc.jsip.us.evil.com'})
        assert res.status_code == 400

    def test_disabled_wildcard_blocks_creation(self, client, wildcard_config):
        settings.DISABLED_DOMAINS = ['*.jsip.us']
        res = client.post('/api/v1/addresses', json={'domain': 'team.jsip.us'})
        # Without a token this reads like any other unavailable name, and
        # does not name the wildcard behind it.
        assert res.status_code == 400
        assert 'team.jsip.us' in res.json()['detail']
        assert '*.jsip.us' not in res.json()['detail']

    def test_public_domain_list_exposes_the_pattern(self, client, wildcard_config):
        body = client.get('/api/v1/domains').json()
        assert '*.jsip.us' in body['domains']

    def test_disabled_wildcard_disappears_from_the_public_list(self, client, wildcard_config):
        settings.DISABLED_DOMAINS = ['*.jsip.us']
        assert '*.jsip.us' not in client.get('/api/v1/domains').json()['domains']

    def test_existing_addresses_keep_working_when_the_wildcard_is_disabled(
            self, client, wildcard_config, db_session):
        created = client.post('/api/v1/permanent-addresses',
                              json={'username': 'keepwild', 'domain': 'team.jsip.us'})
        token = created.json()['token']
        settings.DISABLED_DOMAINS = ['*.jsip.us']
        assert client.get(f'/api/v1/{token}/emails').status_code == 200


class TestAdmin:
    def _add(self, client, domain):
        return client.post('/api/v1/admin/domains', json={'domain': domain},
                           headers=admin_headers())

    def test_add_wildcard(self, client, config_file, monkeypatch):
        import app.routers.admin as admin_router

        monkeypatch.setattr(admin_router, 'check_domain_mx',
                            lambda d: {'domain': d, 'expected': 'mx.example.com',
                                       'records': ['mx.example.com'], 'matches': True,
                                       'error': None, 'source': 'system'})
        res = self._add(client, '*.jsip.us')
        assert res.status_code == 200, res.text
        assert res.json()['added'] == '*.jsip.us'
        saved = yaml.safe_load(io.open(config_file, encoding='utf-8'))
        assert '*.jsip.us' in saved['domains']

    def test_duplicate_wildcard_is_rejected(self, client, config_file, monkeypatch):
        import app.routers.admin as admin_router

        monkeypatch.setattr(admin_router, 'check_domain_mx',
                            lambda d: {'domain': d, 'expected': '', 'records': [],
                                       'matches': False, 'error': None, 'source': None})
        assert self._add(client, '*.jsip.us').status_code == 200
        assert self._add(client, '*.jsip.us').status_code == 409

    def test_malformed_wildcard_is_rejected(self, client, config_file):
        assert self._add(client, '*.').status_code == 400
        assert self._add(client, '*.bad domain').status_code == 400

    def test_batch_import_keeps_the_wildcard_prefix(self, client, config_file, config_file_check=None):
        res = client.post('/api/v1/admin/domains/batch',
                          json={'domains': '*.jsip.us\nhttps://*.other.test\nplain.example.org',
                                'check': False},
                          headers=admin_headers())
        assert res.status_code == 200, res.text
        added = res.json()['added']
        assert '*.jsip.us' in added
        assert '*.other.test' in added
        assert 'plain.example.org' in added
        saved = yaml.safe_load(io.open(config_file, encoding='utf-8'))
        assert '*.jsip.us' in saved['domains']

    def test_list_counts_subdomain_addresses_under_the_wildcard(
            self, client, config_file, db_session, wildcard_config):
        client.post('/api/v1/addresses', json={'domain': 'team.jsip.us'})
        client.post('/api/v1/addresses', json={'domain': 'other.jsip.us'})
        client.post('/api/v1/addresses', json={'domain': 'example.com'})

        listing = client.get('/api/v1/admin/domains', headers=admin_headers()).json()
        counts = {row['domain']: row['address_count'] for row in listing['domains']}
        assert counts['*.jsip.us'] == 2
        assert counts['example.com'] == 1

    def test_remove_wildcard(self, client, config_file):
        assert self._add(client, '*.jsip.us').status_code in (200, 409)
        res = client.delete('/api/v1/admin/domains/*.jsip.us', headers=admin_headers())
        # Either it existed (200) or the previous call already left it there:
        # both end with the entry gone.
        assert res.status_code in (200, 404)
        saved = yaml.safe_load(io.open(config_file, encoding='utf-8'))
        assert '*.jsip.us' not in saved['domains']

    def test_toggle_wildcard(self, client, config_file):
        import app.routers.admin as admin_router
        assert admin_router._validate_domain_format('*.jsip.us') == '*.jsip.us'
        assert admin_router._validate_domain_format('*.JSIP.US.') == '*.jsip.us'
        # The API accepts the pattern as the path parameter.
        res = client.patch('/api/v1/admin/domains/*.jsip.us',
                           json={'enabled': False}, headers=admin_headers())
        assert res.status_code in (200, 404)

    def test_mx_check_probes_a_subdomain(self, monkeypatch, wildcard_config):
        import app.routers.admin as admin_router

        queried = []

        def fake_system(domain):
            queried.append(domain)
            return ['mx.example.com']

        monkeypatch.setattr(admin_router, '_mx_targets_via_system', fake_system)
        monkeypatch.setattr(settings, 'HOSTNAME', 'mx.example.com', raising=False)
        result = admin_router.check_domain_mx('*.jsip.us')
        assert result['matches'] is True
        assert queried and queried[0].endswith('.jsip.us')
        assert queried[0] != '*.jsip.us'


class TestSetupSchema:
    def test_wizard_accepts_wildcards(self):
        from app.schemas.setup import SetupCompleteRequest

        req = SetupCompleteRequest(
            domains=['example.com', '*.jsip.us'], hostname='mx.example.com',
            setup_key='k' * 20,
        )
        assert '*.jsip.us' in req.domains

    def test_wizard_rejects_a_bare_star(self):
        from app.schemas.setup import SetupCompleteRequest
        from pydantic import ValidationError

        with pytest.raises(ValidationError):
            SetupCompleteRequest(domains=['*.'], hostname='mx.example.com',
                                 setup_key='k' * 20)
