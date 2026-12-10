"""Domain enable/disable.

Disabling a domain must stop *new* addresses only: anything created earlier
keeps working and keeps receiving mail, so a domain can be retired without
cutting off its existing users.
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
        'domains': ['tempmail.example.com', 'second.example.com'],
        'admin': {'token': settings.ADMIN_TOKEN},
        'integration': {'api_key': settings.INTEGRATION_API_KEY},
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


@pytest.fixture
def two_domains():
    """settings is not reloaded under TESTING, so drive it directly.

    Production reaches the same state through reload_settings(), which the
    config write triggers.
    """
    domains, disabled = settings.DOMAINS, settings.DISABLED_DOMAINS
    settings.DOMAINS = ['tempmail.example.com', 'second.example.com']
    settings.DISABLED_DOMAINS = []
    yield settings
    settings.DOMAINS, settings.DISABLED_DOMAINS = domains, disabled


@pytest.fixture
def disabled_second(two_domains):
    """The state a toggle produces: second.example.com switched off."""
    settings.DISABLED_DOMAINS = ['second.example.com']
    return 'second.example.com'


def _toggle(client, domain, enabled):
    return client.patch(f'/api/v1/admin/domains/{domain}',
                        json={'enabled': enabled}, headers=admin_headers())


class TestCreationIsBlocked:
    def test_temporary_address_rejected(self, client, disabled_second):
        res = client.post('/api/v1/addresses', json={'domain': disabled_second})
        # Asked for without a token: the answer of any other unavailable name,
        # so that nobody can tell which names are switched off.
        assert res.status_code == 400
        assert 'not available' in res.json()['detail']

    def test_permanent_mailbox_rejected(self, client, disabled_second):
        res = client.post('/api/v1/permanent-addresses',
                          json={'username': 'somebody', 'domain': disabled_second})
        assert res.status_code == 400
        assert 'not available' in res.json()['detail']

    def test_api_key_creation_rejected(self, client, disabled_second):
        res = client.post('/api/v1/api/addresses',
                          json={'username': 'apiuser', 'domain': disabled_second},
                          headers={'X-API-Key': settings.INTEGRATION_API_KEY})
        assert res.status_code == 403

    def test_temp_api_key_route_rejected(self, client, disabled_second):
        res = client.post('/api/v1/api/temp-addresses',
                          json={'username': 'tempapi', 'domain': disabled_second},
                          headers={'X-API-Key': settings.INTEGRATION_API_KEY})
        assert res.status_code == 403
        assert 'disabled' in res.json()['detail']

    def test_admin_permanent_creation_rejected(self, client, disabled_second):
        # Full admin access does not override a disabled domain: even the panel
        # cannot create a permanent mailbox there.
        res = client.post('/api/v1/admin/permanent-addresses',
                          json={'username': 'adminuser', 'domain': disabled_second},
                          headers=admin_headers())
        assert res.status_code == 403
        assert 'disabled' in res.json()['detail']

    def test_disabled_beats_private(self, client, disabled_second, monkeypatch):
        # Disabled is checked before private, so even a valid token cannot
        # create on a domain that is both disabled and private.
        monkeypatch.setattr(settings, 'PRIVATE_DOMAINS', [disabled_second])
        res = client.post('/api/v1/permanent-addresses',
                          json={'username': 'privateuser', 'domain': disabled_second},
                          headers={'X-API-Key': settings.INTEGRATION_API_KEY})
        assert res.status_code == 403
        assert 'disabled' in res.json()['detail']

    def test_enabled_domain_still_works(self, client, disabled_second):
        res = client.post('/api/v1/addresses', json={'domain': 'tempmail.example.com'})
        assert res.status_code == 200

    def test_random_creation_skips_disabled_domains(self, client, two_domains):
        # The first configured domain is disabled: a request without a domain
        # must fall back to the next enabled one instead of failing.
        settings.DISABLED_DOMAINS = ['tempmail.example.com']
        res = client.post('/api/v1/addresses', json={})
        assert res.status_code == 200
        assert res.json()['email'].endswith('@second.example.com')

    def test_all_domains_disabled_is_a_clean_error(self, client, two_domains):
        settings.DISABLED_DOMAINS = list(settings.DOMAINS)
        res = client.post('/api/v1/addresses', json={})
        assert res.status_code == 503


class TestExistingAddressesKeepWorking:
    def test_existing_address_can_still_read_its_mail(self, client, two_domains):
        created = client.post('/api/v1/permanent-addresses',
                              json={'username': 'earlyuser', 'domain': 'second.example.com'})
        assert created.status_code == 200
        token = created.json()['token']

        settings.DISABLED_DOMAINS = ['second.example.com']
        # Reading the mailbox is token based and must not be gated on the
        # domain's creation state.
        assert client.get(f'/api/v1/{token}/emails').status_code == 200
        info = client.get(f'/api/v1/{token}/info')
        assert info.status_code == 200
        assert info.json()['email'].endswith('@second.example.com')

    def test_disabled_domain_is_hidden_from_the_public_list(self, client, disabled_second):
        body = client.get('/api/v1/domains').json()
        assert 'second.example.com' not in body['domains']
        assert 'tempmail.example.com' in body['domains']


class TestAdminToggle:
    def test_admin_list_reports_the_state(self, client, config_file, disabled_second):
        listing = client.get('/api/v1/admin/domains', headers=admin_headers()).json()
        states = {d['domain']: d['enabled'] for d in listing['domains']}
        assert states == {'tempmail.example.com': True, 'second.example.com': False}

    def test_toggle_persists_to_config(self, client, config_file, two_domains):
        assert _toggle(client, 'second.example.com', False).status_code == 200
        saved = yaml.safe_load(io.open(config_file, encoding='utf-8'))
        assert saved['disabled_domains'] == ['second.example.com']

        assert _toggle(client, 'second.example.com', True).status_code == 200
        saved = yaml.safe_load(io.open(config_file, encoding='utf-8'))
        assert saved['disabled_domains'] == []

    def test_response_reports_what_was_written(self, client, config_file, two_domains):
        body = _toggle(client, 'second.example.com', False).json()
        assert body == {
            'domain': 'second.example.com',
            'enabled': False,
            'private': False,
            'domains': ['tempmail.example.com', 'second.example.com'],
            'disabled_domains': ['second.example.com'],
            'private_domains': [],
        }

    def test_disabling_twice_does_not_duplicate(self, client, config_file, two_domains):
        _toggle(client, 'second.example.com', False)
        _toggle(client, 'second.example.com', False)
        saved = yaml.safe_load(io.open(config_file, encoding='utf-8'))
        assert saved['disabled_domains'] == ['second.example.com']

    def test_unknown_domain_is_rejected(self, client, config_file, two_domains):
        assert _toggle(client, 'nowhere.example.com', False).status_code == 404

    def test_invalid_domain_format_is_rejected(self, client, config_file, two_domains):
        assert _toggle(client, 'not-a-domain', False).status_code == 400

    def test_requires_admin_token(self, client, two_domains):
        assert client.patch('/api/v1/admin/domains/second.example.com',
                            json={'enabled': False}).status_code == 401

    def test_removing_a_domain_drops_it_from_the_disabled_list(self, client, config_file,
                                                              two_domains):
        _toggle(client, 'second.example.com', False)
        res = client.delete('/api/v1/admin/domains/second.example.com', headers=admin_headers())
        assert res.status_code == 200
        saved = yaml.safe_load(io.open(config_file, encoding='utf-8'))
        assert saved['domains'] == ['tempmail.example.com']
        assert saved['disabled_domains'] == []

    def test_readding_a_disabled_domain_comes_back_enabled(self, client, config_file,
                                                          two_domains):
        _toggle(client, 'second.example.com', False)
        client.delete('/api/v1/admin/domains/second.example.com', headers=admin_headers())
        res = client.post('/api/v1/admin/domains',
                          json={'domain': 'second.example.com'}, headers=admin_headers())
        assert res.status_code == 200
        saved = yaml.safe_load(io.open(config_file, encoding='utf-8'))
        assert saved['disabled_domains'] == []
        assert 'second.example.com' in saved['domains']

    def test_batch_import_comes_back_enabled(self, client, config_file, two_domains):
        res = client.post('/api/v1/admin/domains/batch',
                          json={'domains': 'fresh.example.com', 'check': False},
                          headers=admin_headers())
        assert res.status_code == 200
        saved = yaml.safe_load(io.open(config_file, encoding='utf-8'))
        assert saved['disabled_domains'] == []


class TestConfigRobustness:
    def test_disabled_entries_not_in_the_domain_list_are_ignored(self):
        # Exercise the parse reload_settings() would run: a disabled entry for
        # a domain that is no longer configured must not survive, and the names
        # are normalised. A throwaway instance keeps the global settings (and
        # every other test) untouched.
        from app.config import Config

        fresh = Config.__new__(Config)
        fresh._apply({
            'domains': ['tempmail.example.com', 'second.example.com'],
            'disabled_domains': ['SECOND.example.com ', 'stale.example.com'],
        })
        assert fresh.DISABLED_DOMAINS == ['second.example.com']
