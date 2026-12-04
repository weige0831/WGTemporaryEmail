"""Tests for the third audit pass.

What a rejected configuration reload leaves behind, the limiter's buckets,
the config patch, the bounds of list requests and of the pool import.
"""

import time

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from starlette.requests import Request

from app import rate_limit
from app.config import Config, settings
from app.rate_limit import _WINDOWS, _client_key, _is_allowed
from app.runtime_config import apply_patch, mask_config

ADMIN = {"Authorization": "Bearer {}".format(settings.ADMIN_TOKEN)}
WEB = {"X-Web-Client": "1"}

LIVE = {
    'domains': ['tempmail.example.com'],
    'admin': {'token': 'a-real-admin-token-value'},
    'integration': {'api_key': 'a-real-integration-key-value'},
    'database': {'url': 'postgresql://tempmail:a-real-password@postgres:5432/tempmail'},
    'setup': {'initialized': True},
}


def _configured(**changes):
    """A settings object loaded as a live, initialised instance holds it."""
    config = Config.__new__(Config)
    loaded = dict(LIVE)
    loaded.update(changes)
    config._apply(loaded)
    return config


# ---------------------------------------------------------------------------
# configuration reload
# ---------------------------------------------------------------------------

class TestRejectedReload:
    def test_the_example_admin_token_cannot_be_reloaded_into_a_live_instance(self):
        config = _configured()
        before = (config.ADMIN_TOKEN, config.INTEGRATION_API_KEY, config.DATABASE_URL)
        # The watcher calls the same method for a hand-edited file.
        with pytest.raises(Exception):
            config._apply(admin={'token': 'CHANGE_THIS_TO_A_STRONG_ADMIN_TOKEN'})
        # It raised - and the public placeholder is not what the admin API
        # accepts now. Everything is as it was.
        assert (config.ADMIN_TOKEN, config.INTEGRATION_API_KEY, config.DATABASE_URL) == before

    def test_the_example_database_url_cannot_be_reloaded_either(self):
        config = _configured()
        with pytest.raises(Exception):
            config._apply(database={'url': 'postgresql://tempmail:CHANGE_ME@postgres:5432/tempmail'})
        assert config.DATABASE_URL == LIVE['database']['url']

    def test_a_file_that_cannot_be_read_leaves_everything_as_it_was(self):
        config = _configured()
        before = dict(config.__dict__)
        # A list where a mapping should be, a single name where the list of
        # domains should be: none of it can be applied.
        for broken in (
            {'server': ['not', 'a', 'mapping']}, {'admin': ['not', 'a', 'mapping']},
            {'domains': 'one.example'}, {'domains': ['one.example', 2]},
        ):
            with pytest.raises(Exception):
                config._apply(broken)
            assert config.__dict__ == before

    def test_a_section_written_empty_is_read_as_empty(self):
        config = _configured(cors=None, logging=None)
        assert config.CORS_ALLOW_ORIGINS == [] and config.LOG_LEVEL == 'info'


# ---------------------------------------------------------------------------
# the limiter's buckets
# ---------------------------------------------------------------------------

class TestClientBuckets:
    @pytest.fixture(autouse=True)
    def clean(self):
        _WINDOWS.clear()
        rate_limit._LAST_SWEEP = 0.0
        yield
        _WINDOWS.clear()

    def test_one_ipv6_block_counts_as_one_client(self):
        first = _client_key('2001:db8:1:2::1')
        assert first == '2001:db8:1:2::'
        # A host has a whole /64 to itself: every address of it is that client.
        assert _client_key('2001:db8:1:2:ffff:ffff:ffff:ffff') == first
        assert _client_key('2001:db8:1:3::1') != first

    def test_an_ipv4_address_mapped_into_ipv6_is_that_ipv4(self):
        assert _client_key('::ffff:203.0.113.7') == _client_key('203.0.113.7') == '203.0.113.7'

    def test_what_is_not_an_address_counts_as_itself(self):
        assert _client_key('unknown') == 'unknown' and _client_key('') == ''

    def test_buckets_go_after_a_window_without_a_request(self):
        for index in range(600):
            _WINDOWS['old:%d' % index].append(time.monotonic() - 120)
        assert _is_allowed('fresh:1', 5, 60)
        assert list(_WINDOWS) == ['fresh:1']

    def test_a_bucket_stays_while_its_client_keeps_coming(self):
        for index in range(600):
            _WINDOWS['busy:%d' % index].append(time.monotonic() - 30)
        rate_limit._LAST_SWEEP = 0.0
        assert _is_allowed('fresh:1', 5, 60)
        assert len(_WINDOWS) == 601

    def test_the_table_cannot_grow_past_its_cap(self, monkeypatch):
        monkeypatch.setattr(rate_limit, '_MAX_KEYS', 50)
        for index in range(50):
            assert _is_allowed('s:%d' % index, 1000, 60)
        # Clients past the cap do not get a bucket each: they share one.
        assert _is_allowed('s:new-1', 3, 60)
        assert _is_allowed('s:new-2', 3, 60)
        assert _is_allowed('s:new-3', 3, 60)
        assert _is_allowed('s:new-4', 3, 60) is False
        assert len(_WINDOWS) == 51 and 's:overflow' in _WINDOWS

    def test_the_dependency_counts_a_block_as_one_client(self, monkeypatch):
        monkeypatch.delenv('TESTING')
        limit = rate_limit.ip_rate_limit(2, 60, scope='t')

        def request(ip):
            scope = {'type': 'http', 'method': 'GET', 'path': '/', 'headers': [], 'client': (ip, 4321)}
            return Request(scope)

        limit(request('2001:db8::1'))
        limit(request('2001:db8::2'))
        with pytest.raises(HTTPException) as refused:
            limit(request('2001:db8::3'))
        assert refused.value.status_code == 429
        limit(request('2001:db8:1::1'))            # another block: its own budget

    def test_the_address_is_taken_from_what_nginx_sends(self, monkeypatch):
        monkeypatch.delenv('TESTING')
        scope = {
            'type': 'http', 'method': 'GET', 'path': '/', 'client': ('172.19.0.1', 4321),
            'headers': [(b'x-forwarded-for', b'203.0.113.9, 127.0.0.1')],
        }
        assert rate_limit.client_bucket(Request(scope)) == '203.0.113.9'


# ---------------------------------------------------------------------------
# the config patch and what it shows
# ---------------------------------------------------------------------------

class TestConfigPatch:
    def test_a_section_written_empty_does_not_break_the_save(self):
        config = {'web': None, 'tempmail': None, 'cors': None}
        changed = apply_patch(config, {'tempmail': {'address_lifetime_hours': 48}})
        assert config['tempmail'] == {'address_lifetime_hours': 48}
        assert changed == {('tempmail', 'address_lifetime_hours')}

    def test_the_admin_token_is_stored_as_it_can_be_sent(self):
        config = {'admin': {'token': 'old-token-value-000000'}}
        apply_patch(config, {'admin': {'token': '  ' + 'n' * 24 + '  '}})
        assert config['admin']['token'] == 'n' * 24

    @pytest.mark.parametrize('token', [
        'a token with spaces', 'a\ttoken\twith\ttabs', '令牌' * 10, 'a"quoted"token-value',
        'a\\token\\value', 'too-short', 'x' * 129,
    ])
    def test_a_token_that_no_browser_could_send_is_refused(self, token):
        with pytest.raises(ValueError):
            apply_patch({'admin': {}}, {'admin': {'token': token}})

    @pytest.mark.parametrize('section, key, value', [
        ('tempmail', 'max_storage_mb', 10 ** 30),
        ('server', 'max_message_size_mb', 10 ** 12),
        ('server', 'max_mime_parts', 10 ** 9),
        ('rate_limits', 'admin_per_minute', 10 ** 9),
    ])
    def test_numbers_have_ceilings(self, section, key, value):
        with pytest.raises(ValueError):
            apply_patch({}, {section: {key: value}})

    def test_a_password_with_an_at_sign_is_masked_whole(self):
        shown = mask_config({'database': {'url': 'postgresql://tempmail:p@ssw0rd@postgres:5432/tempmail'}})
        assert shown['database']['url'] == 'postgresql://tempmail:***@postgres:5432/tempmail'

    def test_the_rest_of_the_url_survives_the_mask(self):
        shown = mask_config({'database': {'url': 'postgresql://u:p@[::1]:5432/db?sslmode=disable'}})
        assert shown['database']['url'] == 'postgresql://u:***@[::1]:5432/db?sslmode=disable'
        plain = 'postgresql://u@postgres:5432/db'
        assert mask_config({'database': {'url': plain}})['database']['url'] == plain


# ---------------------------------------------------------------------------
# bounds of what a request may ask for
# ---------------------------------------------------------------------------

class TestRequestBounds:
    def test_an_absurd_page_number_is_a_422_not_a_500(self, client):
        token = client.post('/api/v1/addresses', json={}, headers=WEB).json()['token']
        assert client.get('/api/v1/%s/emails' % token, params={'page': 10 ** 20}).status_code == 422
        assert client.get('/api/v1/admin/addresses', params={'page': 10 ** 20}, headers=ADMIN).status_code == 422
        assert client.get('/api/v1/admin/short/domains', params={'page': 10 ** 20}, headers=ADMIN).status_code == 422

    def test_the_import_limit_is_on_names_not_on_list_items(self, client):
        names = ' '.join('n%d.example' % index for index in range(5001))
        res = client.post('/api/v1/admin/short/domains', json={'domains': [names]}, headers=ADMIN)
        assert res.status_code == 422 and '5000 domain names at most' in res.text
        # Nothing of it was added.
        assert client.get('/api/v1/admin/short/stats', headers=ADMIN).json()['domains_total'] == 0

    def test_five_thousand_names_in_one_item_are_still_one_import(self, client):
        names = ' '.join('n%d.example' % index for index in range(5000))
        res = client.post('/api/v1/admin/short/domains', json={'domains': [names]}, headers=ADMIN)
        assert res.status_code == 200 and res.json()['added'] == 5000

    def test_the_wizard_refuses_a_token_that_could_not_be_sent(self):
        from app.schemas.setup import SetupCompleteRequest

        with pytest.raises(ValidationError):
            SetupCompleteRequest(
                domains=['tempmail.example.com'], hostname='mx.tempmail.example.com',
                setup_key='expected-key', admin_token='令牌' * 10,
            )
