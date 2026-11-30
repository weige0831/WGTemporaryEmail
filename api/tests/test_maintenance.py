"""Maintenance mode: visitors are told the service is down, the operator stays in.

Switched by ``maintenance.enabled``. While it is on every visitor request
gets the same 503 notice; the admin API, the health checks and the setup
wizard keep working, so the mode can always be switched off again.
"""
import io
import os
import stat
import sys

import pytest
import yaml

import app.main
from app import maintenance
from app.config import settings

ADMIN = {"Authorization": f"Bearer {settings.ADMIN_TOKEN}"}
NOTICE = {'detail': {'code': 'maintenance', 'message': 'Service is under maintenance. Please try again later.'}}


@pytest.fixture(autouse=True)
def switch():
    """Off unless a test turns it on, and off again afterwards."""
    previous = settings.MAINTENANCE_ENABLED
    settings.MAINTENANCE_ENABLED = False
    yield
    settings.MAINTENANCE_ENABLED = previous


@pytest.fixture
def config_file():
    """A writable config.yaml at settings.CONFIG_PATH (test mode points at /tmp)."""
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
        "tempmail": {"address_lifetime_hours": 24, "permanent_email_retention_days": 30},
        "cors": {"allow_origins": [], "allow_credentials": False},
        "web": {"hostname": "web.tempmail.example.com", "allow_ip_access": True},
        "setup": {"initialized": True, "key": "expected-key"},
    }
    with io.open(path, "w", encoding="utf-8", newline=chr(10)) as handle:
        yaml.safe_dump(data, handle, sort_keys=False)
    yield path
    if original is None:
        for leftover in (path, path + ".bak"):
            if os.path.exists(leftover):
                os.remove(leftover)
    else:
        with io.open(path, "w", encoding="utf-8", newline=chr(10)) as handle:
            handle.write(original)


def health(client):
    app.main._last_health_check['time'] = 0      # the check caches its answer for 5 s
    return client.get('/api/v1/health')


class TestOff:
    def test_off_by_default(self, client, db_session):
        assert settings.MAINTENANCE_ENABLED is False
        assert client.get('/api/v1/domains').status_code == 200
        body = health(client).json()
        assert body['status'] == 'healthy' and 'maintenance' not in body


class TestOn:
    def test_every_visitor_request_gets_the_notice(self, client, db_session, monkeypatch):
        monkeypatch.setattr(settings, 'MAINTENANCE_ENABLED', True)
        for response in (
            client.get('/api/v1/domains'),
            client.post('/api/v1/addresses', headers={'X-Web-Client': '1'}),
            client.post('/api/v1/addresses', headers={'X-API-Key': settings.INTEGRATION_API_KEY}),
            client.get('/api/v1/some-mailbox-token/emails'),
            client.get('/api/v1/short/status'),
            client.get('/api/v1/short/addresses'),
            client.get('/openapi.json'),
            client.get('/docs'),
            client.get('/redoc'),
        ):
            assert response.status_code == 503, response.request.url.path
            assert response.json() == NOTICE
            assert response.headers['retry-after'] == '300'
            assert response.headers['cache-control'] == 'no-store'
            assert response.headers['x-maintenance-mode'] == '1'

    def test_the_operator_stays_in(self, client, db_session, monkeypatch):
        monkeypatch.setattr(settings, 'MAINTENANCE_ENABLED', True)
        assert client.get('/api/v1/admin/stats', headers=ADMIN).status_code == 200
        assert client.get('/api/v1/admin/config', headers=ADMIN).status_code == 200
        assert client.get('/api/v1/admin/short/stats', headers=ADMIN).status_code == 200
        # Staying in does not mean anyone may come in.
        assert client.get('/api/v1/admin/stats', headers={'Authorization': 'Bearer wrong'}).status_code == 401
        assert client.get('/api/v1/live').json() == {'status': 'alive'}
        assert client.get('/api/v1/setup/status').status_code == 200

    def test_health_says_so_and_stays_healthy(self, client, db_session, monkeypatch):
        monkeypatch.setattr(settings, 'MAINTENANCE_ENABLED', True)
        response = health(client)
        assert response.status_code == 200
        assert response.json() == {'status': 'healthy', 'database': 'connected', 'maintenance': True}

    def test_a_page_outside_the_api_is_not_touched(self, client, db_session, monkeypatch):
        """The pages are nginx's business (it reads the flag file); the API only
        speaks for its own paths."""
        assert maintenance.closed('/admin/dashboard') is False
        assert maintenance.closed('/maintenance.html') is False
        assert maintenance.closed('/api/v1/anything') is True
        assert maintenance.closed('/api/v1/admin/stats') is False
        assert maintenance.closed('/api/v1/administered-by-someone') is True
        assert maintenance.closed('/api/v1/healthy-looking-token') is True
        assert maintenance.closed('/api/v1/live-music') is True
        assert maintenance.closed('/setup') is False


class TestSwitch:
    def test_switched_from_the_panel_and_back(self, client, db_session, config_file):
        response = client.put('/api/v1/admin/config', json={'maintenance': {'enabled': True}}, headers=ADMIN)
        assert response.status_code == 200, response.text
        assert response.json()['config']['maintenance'] == {'enabled': True}
        assert response.json()['restart_required'] is False, 'the switch is hot: no restart to close or open the site'
        assert yaml.safe_load(io.open(config_file, encoding='utf-8'))['maintenance'] == {'enabled': True}

        response = client.put('/api/v1/admin/config', json={'maintenance': {'enabled': False}}, headers=ADMIN)
        assert response.status_code == 200
        assert response.json()['config']['maintenance'] == {'enabled': False}

    def test_only_a_real_switch_is_accepted(self, client, db_session, config_file):
        for patch in ({'maintenance': {'enabled': 'yes'}}, {'maintenance': {'enabled': 1}},
                      {'maintenance': {'banner': 'down'}}, {'maintenance': False}):
            response = client.put('/api/v1/admin/config', json=patch, headers=ADMIN)
            assert response.status_code == 400, patch
        assert 'maintenance' not in (yaml.safe_load(io.open(config_file, encoding='utf-8')) or {})

    def test_it_needs_the_admin(self, client, db_session, config_file):
        response = client.put('/api/v1/admin/config', json={'maintenance': {'enabled': True}})
        assert response.status_code == 401


class TestFlag:
    def test_follows_the_setting(self, tmp_path, monkeypatch):
        flag = tmp_path / 'web-config' / 'maintenance.on'
        monkeypatch.setattr(maintenance, 'FLAG_PATH', str(flag))
        monkeypatch.setattr(settings, 'MAINTENANCE_ENABLED', True)
        maintenance.sync_flag()
        assert flag.exists()
        maintenance.sync_flag()                      # every worker does this; it must be harmless to repeat
        assert flag.exists()
        monkeypatch.setattr(settings, 'MAINTENANCE_ENABLED', False)
        maintenance.sync_flag()
        assert not flag.exists()
        maintenance.sync_flag()                      # nothing to remove is not an error

    @pytest.mark.skipif(sys.platform == 'win32', reason='directory permissions are a POSIX thing')
    def test_the_nginx_user_can_look_into_the_directory(self, tmp_path, monkeypatch):
        """nginx workers run as their own user: a directory the API made for
        itself alone (0770) would hide the flag from them."""
        flag = tmp_path / 'web-config'
        flag.mkdir(mode=0o770)
        monkeypatch.setattr(maintenance, 'FLAG_PATH', str(flag / 'maintenance.on'))
        monkeypatch.setattr(settings, 'MAINTENANCE_ENABLED', True)
        maintenance.sync_flag()
        assert stat.S_IMODE(flag.stat().st_mode) == 0o755
        assert stat.S_IMODE((flag / 'maintenance.on').stat().st_mode) & 0o004, 'the file itself is readable'

    def test_an_unwritable_volume_is_a_warning_not_an_outage(self, tmp_path, monkeypatch):
        monkeypatch.setattr(maintenance, 'FLAG_PATH', str(tmp_path / 'missing' / 'maintenance.on'))
        monkeypatch.setattr(settings, 'MAINTENANCE_ENABLED', True)
        maintenance.sync_flag()

    def test_loaded_with_the_configuration(self, client, db_session, config_file, tmp_path, monkeypatch):
        """A reload (a panel save, or a hand edit picked up by the file watcher)
        brings the flag in line; nothing else has to remember to."""
        flag = tmp_path / 'maintenance.on'
        monkeypatch.setattr(maintenance, 'FLAG_PATH', str(flag))
        saved = dict(vars(settings))          # the reload replaces every setting; the other tests keep theirs
        data = yaml.safe_load(io.open(config_file, encoding='utf-8'))
        from app.config import reload_settings
        try:
            monkeypatch.delenv('TESTING')    # outside tests a reload reads the file; in tests it is a no-op
            data['maintenance'] = {'enabled': True}
            with io.open(config_file, 'w', encoding='utf-8') as handle:
                yaml.safe_dump(data, handle)
            reload_settings()
            assert settings.MAINTENANCE_ENABLED is True and flag.exists()
            assert client.get('/api/v1/domains').status_code == 503

            del data['maintenance']
            with io.open(config_file, 'w', encoding='utf-8') as handle:
                yaml.safe_dump(data, handle)
            reload_settings()
            assert settings.MAINTENANCE_ENABLED is False and not flag.exists()
            assert client.get('/api/v1/domains').status_code == 200
        finally:
            monkeypatch.undo()
            vars(settings).clear()
            vars(settings).update(saved)
