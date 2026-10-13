"""The nginx container must not force HTTPS onto a certificate nobody trusts.

nginx:alpine ships neither openssl nor python, so the api inspects the
certificate and publishes the verdict through the generated web config. These
tests cover that verdict and the file it is written into.
"""

import io
import os
import shutil
import subprocess

import pytest
import yaml

from app.config import settings
from app.runtime_config import certificate_is_self_signed, read_config, write_config, write_web_config

OPENSSL = shutil.which('openssl')
pytestmark = pytest.mark.skipif(OPENSSL is None, reason='openssl CLI not available')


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


def _run(*args: str) -> None:
    subprocess.run([OPENSSL, *args], check=True, capture_output=True)


@pytest.fixture
def self_signed_cert(tmp_path):
    cert = tmp_path / 'self-signed.pem'
    _run('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
         '-keyout', str(tmp_path / 'key.pem'), '-out', str(cert),
         '-subj', '/CN=localhost')
    return str(cert)


@pytest.fixture
def ca_signed_cert(tmp_path):
    ca_key = tmp_path / 'ca-key.pem'
    ca_cert = tmp_path / 'ca-cert.pem'
    _run('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
         '-keyout', str(ca_key), '-out', str(ca_cert), '-subj', '/CN=Test CA')
    leaf_key = tmp_path / 'leaf-key.pem'
    csr = tmp_path / 'leaf.csr'
    _run('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', str(leaf_key),
         '-out', str(csr), '-subj', '/CN=mail.example.com')
    leaf = tmp_path / 'leaf.pem'
    _run('x509', '-req', '-in', str(csr), '-CA', str(ca_cert), '-CAkey', str(ca_key),
         '-CAcreateserial', '-days', '1', '-out', str(leaf))
    return str(leaf)


class TestCertificateTrust:
    def test_self_signed_certificate_is_not_trusted(self, self_signed_cert):
        assert certificate_is_self_signed(self_signed_cert) is True

    def test_ca_issued_certificate_is_trusted(self, ca_signed_cert):
        assert certificate_is_self_signed(ca_signed_cert) is False

    def test_missing_file_is_not_trusted(self, tmp_path):
        assert certificate_is_self_signed(str(tmp_path / 'absent.pem')) is True

    def test_unparsable_file_is_not_trusted(self, tmp_path):
        broken = tmp_path / 'broken.pem'
        broken.write_text('not a certificate\n')
        # Being unable to read it must not lock the operator out of the panel.
        assert certificate_is_self_signed(str(broken)) is True


class TestWebConfig:
    def _write(self, tmp_path, monkeypatch, cert_file):
        import app.runtime_config as runtime_config

        config = read_config()
        config.setdefault('tls', {})['cert_file'] = cert_file
        write_config(config)

        out = tmp_path / 'web-config.env'
        monkeypatch.setattr(runtime_config, 'WEB_CONFIG_PATH', str(out))
        monkeypatch.setattr(settings, 'TLS_CERT_FILE', '/tmp/does-not-exist.pem')
        write_web_config()
        return io.open(out, encoding='utf-8').read()

    def test_self_signed_certificate_disables_forced_https(self, config_file, tmp_path,
                                                           monkeypatch, self_signed_cert):
        assert 'TLS_SELF_SIGNED=true' in self._write(tmp_path, monkeypatch, self_signed_cert)

    def test_trusted_certificate_enables_forced_https(self, config_file, tmp_path,
                                                      monkeypatch, ca_signed_cert):
        assert 'TLS_SELF_SIGNED=false' in self._write(tmp_path, monkeypatch, ca_signed_cert)
