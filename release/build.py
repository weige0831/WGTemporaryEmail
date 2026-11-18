#!/usr/bin/env python3
"""Build a sanitized source package for distribution.

Why this exists: the tracked tree is meant for development and is published on
GitHub, while a package handed to other operators must not carry the live
deployment's identifiers. Everything real (domains, hosts, credentials) is
replaced with examples, and the result is scanned - the build fails rather than
shipping something sensitive.

The package is built from HEAD with `git archive`, so:
  - uncommitted work is never included (the tree must be clean),
  - build artifacts (node_modules, out/, .venv, __pycache__, archives) are
    excluded by construction, because they are not tracked.

The live identifiers are supplied from OUTSIDE the repository, so neither this
script nor a package ever contains them:

    release/sensitive.txt            one per line (gitignored)
    RELEASE_SENSITIVE="a.com,b.com"  environment variable instead

Each entry is replaced with an example (domains -> example.com, IPs ->
203.0.113.10) before packaging, then scanned for; any survivor fails the build.

Usage:
    python release/build.py            # strict: requires a clean tree
    python release/build.py --dry-run  # build and scan, but write nothing
"""

import gzip
import hashlib
import io
import ipaddress
import os
import re
import subprocess
import sys
import tarfile
import tempfile
import zipfile
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, 'release')
SENSITIVE_FILE = os.path.join(OUT_DIR, 'sensitive.txt')

EXAMPLE_DOMAIN = 'example.com'
EXAMPLE_IP = '203.0.113.10'   # RFC 5737 documentation address

# Public IPs allowed in a package because they are third-party examples, not
# this deployment's hosts.
ALLOWED_IPS = {
    '54.240.26.0',   # an AWS SES sending range quoted in the changelog
    '1.2.3.4',       # placeholder fixture in the rate-limiter tests
}

# The bundled fallback certificate is public by design (it ships in the image),
# so its key block is expected in the package.
ALLOWED_KEY_FILES = {'web/placeholder/key.pem', 'web/placeholder/cert.pem'}

# Credential-shaped assignments. Placeholders and references are ignored.
SECRET_RE = re.compile(
    r'(?i)\b(token|password|passwd|secret|api[_-]?key|private[_-]?key)\b'
    r'\s*[:=]\s*["\']?([A-Za-z0-9_\-+/=]{16,})'
)
PLACEHOLDER_RE = re.compile(
    r'(?i)change[_-]?this|example|placeholder|your[_-]|xxxx|dummy|sample|todo'
    r'|^<|^\{|^\$|^test|^none$|^null$'
)
PRIVATE_KEY_RE = re.compile(r'-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----')
IPV4_RE = re.compile(r'\b(?:\d{1,3}\.){3}\d{1,3}\b')

IGNORED_DIRS = {'.git', 'node_modules', '__pycache__', '.venv', '.venv-test', 'out', '.next'}


def run(cmd, **kw):
    return subprocess.run(cmd, cwd=ROOT, check=True, capture_output=True, text=True, **kw).stdout


def git(*args) -> str:
    return run(['git', *args]).strip()


def version() -> str:
    text = open(os.path.join(ROOT, 'api', 'app', 'main.py'), encoding='utf-8').read()
    match = re.search(r'version="(\d+\.\d+\.\d+)"', text)
    if not match:
        sys.exit('could not read the version from api/app/main.py')
    return match.group(1)


def sensitive_entries() -> list:
    """Deployment identifiers to scrub, from the (untracked) local file or env."""
    entries = []
    if os.path.isfile(SENSITIVE_FILE):
        with open(SENSITIVE_FILE, encoding='utf-8') as f:
            entries += [line.strip() for line in f
                        if line.strip() and not line.strip().startswith('#')]
    env = os.environ.get('RELEASE_SENSITIVE', '')
    entries += [item.strip() for item in env.split(',') if item.strip()]
    return sorted(set(entries), key=len, reverse=True)


def replacement_for(entry: str) -> str:
    try:
        ipaddress.ip_address(entry)
        return EXAMPLE_IP
    except ValueError:
        return EXAMPLE_DOMAIN


def extract_head(tmp: str) -> None:
    """`git archive` piped through tar - only tracked files reach the package.

    core.autocrlf=false is deliberate: with the Windows default (true) `git
    archive` would convert every text file to CRLF, and the shell scripts
    (setup.sh, certbot/entry.sh) in the package would then fail on Linux.
    """
    archive = subprocess.run(
        ['git', '-c', 'core.autocrlf=false', 'archive', '--format=tar', 'HEAD'],
        cwd=ROOT, check=True, capture_output=True).stdout
    with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
        try:
            tar.extractall(tmp, filter='data')
        except TypeError:   # Python < 3.12
            tar.extractall(tmp)


def text_files(root: str):
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in IGNORED_DIRS]
        for name in filenames:
            path = os.path.join(dirpath, name)
            try:
                with open(path, encoding='utf-8') as f:
                    yield path, f.read()
            except (UnicodeDecodeError, OSError):
                continue


def sanitize(root: str, entries: list) -> int:
    changed = 0
    for path, text in text_files(root):
        new = text
        for entry in entries:
            new = new.replace(entry, replacement_for(entry))
        if new != text:
            with open(path, 'w', encoding='utf-8', newline='') as f:
                f.write(new)
            changed += 1
    return changed


def is_public_ip(value: str) -> bool:
    try:
        addr = ipaddress.ip_address(value)
    except ValueError:
        return False
    if addr.is_private or addr.is_loopback or addr.is_link_local:
        return False
    if addr.is_multicast or addr.is_unspecified or addr.is_reserved:
        return False
    return True


def scan(root: str, entries: list) -> list:
    """Return every finding that must stop the build."""
    findings = []
    for path, text in text_files(root):
        rel = os.path.relpath(path, root).replace(os.sep, '/')
        for line_no, line in enumerate(text.splitlines(), 1):
            for entry in entries:
                if entry.lower() in line.lower():
                    findings.append((rel, line_no, f'deployment identifier {entry}',
                                     line.strip()[:120]))

            for match in IPV4_RE.finditer(line):
                ip = match.group(0)
                if ip in ALLOWED_IPS:
                    continue
                if is_public_ip(ip):
                    findings.append((rel, line_no, f'public IP {ip}', line.strip()[:120]))

            match = SECRET_RE.search(line)
            # A value followed by "(" is a function call (e.g.
            # `token = generate_api_token()`), not a hardcoded credential.
            is_call = bool(match and re.match(r'\s*\(', line[match.end():]))
            if match and not is_call and not PLACEHOLDER_RE.search(match.group(2)):
                findings.append((rel, line_no, f'credential-looking {match.group(1)}',
                                 line.strip()[:120]))

            if PRIVATE_KEY_RE.search(line) and rel not in ALLOWED_KEY_FILES:
                findings.append((rel, line_no, 'private key material', line.strip()[:80]))
    return findings


def write_release_notes(root: str, name: str, ver: str, commit: str, date: str, files: int) -> None:
    text = f"""Tempmail Server - source package
================================

Version   : {ver}
Commit    : {commit}
Built     : {date}
Files     : {files} (tracked source only; no build artifacts, no .git)

This package is sanitized for distribution:
  - the deployment's own domains, hosts and addresses are replaced with
    examples (example.com / 203.0.113.10),
  - it contains no credentials, and no certificate other than the public
    self-signed placeholder used before a real certificate is issued,
  - it was built from a clean checkout and scanned; the build refuses to
    produce a package if any deployment identifier, public IP, private key or
    credential-shaped value survives.

Getting started
---------------
    cp .env.example .env                  # set the database password
    ./setup.sh                            # or follow docs/deployment.md
    docker compose up -d --build

Verify the archive
------------------
    sha256sum -c {name}.tar.gz.sha256                       # Linux / macOS
    certutil -hashfile {name}.zip SHA256                    # Windows

License: see LICENSE.
"""
    with open(os.path.join(root, 'RELEASE.txt'), 'w', encoding='utf-8', newline='\n') as f:
        f.write(text)


def make_archives(src_dir: str, name: str, epoch: int) -> tuple:
    tar_path = os.path.join(OUT_DIR, f'{name}.tar.gz')
    zip_path = os.path.join(OUT_DIR, f'{name}.zip')

    entries = []
    for dirpath, dirnames, filenames in os.walk(src_dir):
        dirnames.sort()
        for file_name in sorted(filenames):
            full = os.path.join(dirpath, file_name)
            entries.append((os.path.relpath(full, src_dir), full))

    # Deterministic tar: fixed mtime, sorted entries, gzip without timestamp.
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode='w', format=tarfile.PAX_FORMAT) as tar:
        for rel, full in entries:
            info = tar.gettarinfo(full, arcname=f'{name}/{rel}')
            info.mtime = epoch
            info.uid = info.gid = 0
            info.uname = info.gname = 'root'
            with open(full, 'rb') as f:
                tar.addfile(info, f)
    with open(tar_path, 'wb') as f:
        f.write(gzip.compress(buf.getvalue(), compresslevel=9, mtime=0))

    stamp = datetime.fromtimestamp(epoch, tz=timezone.utc).timetuple()[:6]
    with zipfile.ZipFile(zip_path, 'w', compression=zipfile.ZIP_DEFLATED) as zf:
        for rel, full in entries:
            info = zipfile.ZipInfo(f'{name}/{rel}', date_time=stamp)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            with open(full, 'rb') as f:
                zf.writestr(info, f.read())
    return tar_path, zip_path


def sha256(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            digest.update(chunk)
    return digest.hexdigest()


def main() -> int:
    dry_run = '--dry-run' in sys.argv[1:]

    if git('status', '--porcelain'):
        sys.exit('working tree is not clean - commit your changes before building a release')

    entries = sensitive_entries()
    if not entries:
        print('note: no sensitive identifiers configured '
              f'({os.path.relpath(SENSITIVE_FILE, ROOT)} or RELEASE_SENSITIVE)')

    ver = version()
    commit = git('rev-parse', '--short', 'HEAD')
    epoch = int(git('log', '-1', '--format=%ct'))
    date = datetime.fromtimestamp(epoch, tz=timezone.utc).strftime('%Y-%m-%d %H:%M UTC')
    name = f'tempmail-server-{ver}'

    with tempfile.TemporaryDirectory() as tmp:
        src = os.path.join(tmp, name)
        os.makedirs(src)
        extract_head(src)

        rewritten = sanitize(src, entries)
        print(f'sanitized {rewritten} file(s), {len(entries)} identifier(s) configured')

        findings = scan(src, entries)
        files = sum(len(fs) for _, _, fs in os.walk(src))
        if findings:
            print(f'\nrefusing to build: {len(findings)} sensitive finding(s)')
            for rel, line_no, label, snippet in findings[:20]:
                print(f'  {rel}:{line_no}  {label}  {snippet}')
            return 1

        write_release_notes(src, name, ver, commit, date, files)

        if dry_run:
            print(f'dry run: {files} file(s), version {ver}, scan clean')
            return 0

        os.makedirs(OUT_DIR, exist_ok=True)
        tar_path, zip_path = make_archives(src, name, epoch)

    for path in (tar_path, zip_path):
        digest = sha256(path)
        with open(path + '.sha256', 'w', encoding='utf-8', newline='\n') as f:
            f.write(f'{digest}  {os.path.basename(path)}\n')
        size = os.path.getsize(path) / 1024
        print(f'{os.path.relpath(path, ROOT)}  {size:.0f} KiB  sha256 {digest[:16]}...')

    print(f'built {name} from {commit} ({files} files, scan clean)')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
