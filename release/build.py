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
203.0.113.10) before packaging. The package is then scanned for what is left
and for what no list knows about - public addresses, private keys, credentials
in assignments and in URLs, tokens of well-known services; any finding fails
the build, and the report names the file and the line, never the value.

Every file is scanned: a file that is not UTF-8 text, or an archive, cannot be
scanned and is refused as well. File modes come from git, so the package does
not depend on the platform it was built on: setup.sh is executable, the rest
is readable only.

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

# A secret-bearing name followed by a value. The name may carry whatever
# precedes it (ADMIN_TOKEN=..., db-password: ...): the longer alternatives come
# first so that "secret_key" is seen whole. "key" or "auth" alone also name
# harmless things and are only believed with a longer value (MIN_VALUE_WEAK).
SECRET_RE = re.compile(
    r'(?i)(?P<name>password|passwd|pwd|secret[_-]?key|private[_-]?key|api[_-]?key|apikey|'
    r'access[_-]?key|secret|token|passphrase|credentials?|key|auth|bearer)'
    r'\s*[:=]>?\s*["\']?(?P<value>[A-Za-z0-9_\-+/=$!@%^*~&]{12,})'
)
STRONG_NAME_RE = re.compile(
    r'(?i)password|passwd|pwd|secret|token|passphrase|credential|api[_-]?key|apikey|'
    r'private[_-]?key|access[_-]?key'
)
MIN_VALUE_STRONG = 12
MIN_VALUE_WEAK = 20
# A password in a URL: postgresql://user:password@host, https://user:pass@host
URL_CRED_RE = re.compile(
    r'(?i)\b[a-z][a-z0-9+.\-]{1,24}://[^\s/:@"\'<>]{1,64}:(?P<value>[^\s@/:"\'<>]{3,})@'
)
PLACEHOLDER_RE = re.compile(
    r'(?i)change[_-]?this|change[_-]?me|^replace|^insert|example|placeholder|your[_-]|xxxx|'
    r'dummy|sample|todo|^fake|^<|^\{|^\$|^\*{3,}|^x{4,}|^test|^none$|^null$|^true$|^false$|'
    # a value that names what it stands in for ("expired_token", "real-password")
    r'password|passwd|secret|token|credential|api[_-]?key|private[_-]?key'
)
# A name like "key" or "auth" also names harmless things, so its value is only
# believed when it looks generated: with a digit, or with both cases.
SECRET_LOOKING_RE = re.compile(r'[0-9]|[a-z].*[A-Z]|[A-Z].*[a-z]')
# A type in an annotation or a cast: token: ApiTokenSummary
TYPE_NAME_RE = re.compile(r'^[A-Z][A-Za-z]*$')
# Private keys of every kind, and tokens that a service hands out in a format
# of its own - found without a name next to them.
PRIVATE_KEY_RE = re.compile(r'-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----')
TOKEN_FORMAT_RE = re.compile(
    r'\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,}|AKIA[0-9A-Z]{16}|'
    r'xox[baprs]-[A-Za-z0-9-]{10,}|sk-(?:proj-)?[A-Za-z0-9_\-]{32,}|AIza[0-9A-Za-z_\-]{35})'
    r'|hooks\.slack\.com/services/T[A-Za-z0-9_]+/B[A-Za-z0-9_]+/[A-Za-z0-9]+'
)
IPV4_RE = re.compile(r'\b(?:\d{1,3}\.){3}\d{1,3}\b')

ARCHIVE_SUFFIXES = ('.zip', '.tar', '.gz', '.tgz', '.7z', '.rar', '.jar', '.xz', '.bz2')
# Characters that do not print: a domain or a credential split by them would
# not match otherwise.
UNSEEN_RE = re.compile(r'[\u200b-\u200f\u2060\ufeff]')
DEFANGED_DOT_RE = re.compile(r'[\[(\{]\.[\])\}]')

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


def executable_paths() -> set:
    """The tracked files git holds as executable."""
    paths = set()
    for line in git('ls-tree', '-r', 'HEAD').splitlines():
        meta, path = line.split('\t', 1)
        if meta.startswith('100755'):
            paths.add(path.strip())
    return paths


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


def package_files(root: str):
    """(relative path, bytes) of every file of the package, in a stable order."""
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d not in IGNORED_DIRS)
        for name in sorted(filenames):
            path = os.path.join(dirpath, name)
            with open(path, 'rb') as f:
                yield os.path.relpath(path, root).replace(os.sep, '/'), f.read()


def unscannable(rel: str, data: bytes) -> str:
    """Why a file cannot be searched, or an empty string when it can."""
    if rel.lower().endswith(ARCHIVE_SUFFIXES):
        return 'archive file (its contents cannot be scanned)'
    if b'\0' in data:
        return 'binary file (cannot be scanned)'
    try:
        data.decode('utf-8')
    except UnicodeDecodeError:
        return 'not UTF-8 text (cannot be scanned)'
    return ''


def sanitize(root: str, entries: list) -> int:
    """Replace every identifier, in whatever case it is written."""
    changed = 0
    for rel, data in list(package_files(root)):
        if unscannable(rel, data):
            continue    # the scan refuses the file
        path = os.path.join(root, rel.replace('/', os.sep))
        with open(path, encoding='utf-8', newline='') as f:
            text = f.read()
        new = text
        for entry in entries:
            new = re.sub(re.escape(entry), replacement_for(entry), new, flags=re.IGNORECASE)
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


def credential_value(value: str) -> bool:
    """Whether a value could be a real credential rather than a placeholder."""
    return not PLACEHOLDER_RE.search(value)


def scan(root: str, entries: list) -> list:
    """Return every finding that must stop the build: (file, line, what)."""
    findings = []
    for rel, data in package_files(root):
        problem = unscannable(rel, data)
        if problem:
            findings.append((rel, 0, problem))
            continue
        for line_no, line in enumerate(data.decode('utf-8').splitlines(), 1):
            line = UNSEEN_RE.sub('', line)
            # "mail[.]example[.]com" is the identifier as surely as the domain.
            lowered = DEFANGED_DOT_RE.sub('.', line.lower())
            for entry in entries:
                if entry.lower() in lowered:
                    findings.append((rel, line_no, f'deployment identifier {entry}'))

            for match in IPV4_RE.finditer(line):
                ip = match.group(0)
                if ip not in ALLOWED_IPS and is_public_ip(ip):
                    findings.append((rel, line_no, f'public IP {ip}'))

            for match in SECRET_RE.finditer(line):
                # A value followed by "(" is a call (token = generate_api_token()),
                # one followed by "." or "[" a reference (settings.X, os["x"]).
                rest = line[match.end():]
                if re.match(r'\s*[.(\[]', rest):
                    continue
                value = match.group('value')
                strong = STRONG_NAME_RE.search(match.group('name'))
                floor = MIN_VALUE_STRONG if strong else MIN_VALUE_WEAK
                if (len(value) >= floor and credential_value(value)
                        and not TYPE_NAME_RE.match(value)
                        and (strong or SECRET_LOOKING_RE.search(value))):
                    findings.append((rel, line_no, 'credential in an assignment'))

            for match in URL_CRED_RE.finditer(line):
                if credential_value(match.group('value')) and not re.fullmatch(r'(?i)pass(word)?|pwd|secret', match.group('value')):
                    findings.append((rel, line_no, 'password in a URL'))

            if PRIVATE_KEY_RE.search(line) and rel not in ALLOWED_KEY_FILES:
                findings.append((rel, line_no, 'private key material'))
            if TOKEN_FORMAT_RE.search(line):
                findings.append((rel, line_no, 'token of a known format'))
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
    credential survives, or if a file cannot be scanned at all.

File modes are those of the repository: setup.sh is executable, every other
file is readable only.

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


def make_archives(src_dir: str, name: str, epoch: int, executables: set) -> tuple:
    tar_path = os.path.join(OUT_DIR, f'{name}.tar.gz')
    zip_path = os.path.join(OUT_DIR, f'{name}.zip')

    entries = []
    for rel, data in package_files(src_dir):
        # From git, not from the file on disk: on Windows every extracted
        # file reports 0666, which made the whole package world-writable and
        # setup.sh unexecutable.
        mode = 0o755 if rel in executables else 0o644
        entries.append((rel, data, mode))

    # Deterministic tar: fixed mtime, sorted entries, gzip without timestamp.
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode='w', format=tarfile.PAX_FORMAT) as tar:
        for rel, data, mode in entries:
            info = tarfile.TarInfo(f'{name}/{rel}')
            info.size = len(data)
            info.mtime = epoch
            info.mode = mode
            info.type = tarfile.REGTYPE
            info.uid = info.gid = 0
            info.uname = info.gname = 'root'
            tar.addfile(info, io.BytesIO(data))
    with open(tar_path, 'wb') as f:
        f.write(gzip.compress(buf.getvalue(), compresslevel=9, mtime=0))

    stamp = datetime.fromtimestamp(epoch, tz=timezone.utc).timetuple()[:6]
    with zipfile.ZipFile(zip_path, 'w', compression=zipfile.ZIP_DEFLATED) as zf:
        for rel, data, mode in entries:
            info = zipfile.ZipInfo(f'{name}/{rel}', date_time=stamp)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = (0o40000 | mode) << 16    # a regular file with that mode
            zf.writestr(info, data)
    return tar_path, zip_path


def check_modes(tar_path: str, zip_path: str, executables: set) -> None:
    """Refuse a package whose modes are not the repository's."""
    wrong = []
    with tarfile.open(tar_path, 'r:gz') as tar:
        for member in tar.getmembers():
            rel = member.name.split('/', 1)[1]
            if member.mode & 0o022 or (rel in executables) != bool(member.mode & 0o111):
                wrong.append(f'tar: {rel} {member.mode:o}')
    with zipfile.ZipFile(zip_path) as zf:
        for info in zf.infolist():
            rel = info.filename.split('/', 1)[1]
            mode = info.external_attr >> 16
            if mode & 0o022 or (rel in executables) != bool(mode & 0o111):
                wrong.append(f'zip: {rel} {mode:o}')
    if wrong:
        sys.exit('file modes are wrong in the package:\n  ' + '\n  '.join(wrong[:10]))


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
    executables = executable_paths()

    with tempfile.TemporaryDirectory() as tmp:
        src = os.path.join(tmp, name)
        os.makedirs(src)
        extract_head(src)

        rewritten = sanitize(src, entries)
        print(f'sanitized {rewritten} file(s), {len(entries)} identifier(s) configured')

        files = list(package_files(src))
        findings = scan(src, entries)
        if findings:
            # What was found and where - never the line itself, which holds the
            # secret this build is refusing to ship.
            print(f'\nrefusing to build: {len(findings)} sensitive finding(s)')
            for rel, line_no, label in findings[:30]:
                print(f'  {rel}:{line_no}  {label}')
            return 1

        write_release_notes(src, name, ver, commit, date, len(files))

        if dry_run:
            print(f'dry run: {len(files)} file(s), version {ver}, scan clean')
            return 0

        os.makedirs(OUT_DIR, exist_ok=True)
        tar_path, zip_path = make_archives(src, name, epoch, executables)
        check_modes(tar_path, zip_path, executables)

    for path in (tar_path, zip_path):
        digest = sha256(path)
        with open(path + '.sha256', 'w', encoding='utf-8', newline='\n') as f:
            f.write(f'{digest}  {os.path.basename(path)}\n')
        size = os.path.getsize(path) / 1024
        print(f'{os.path.relpath(path, ROOT)}  {size:.0f} KiB  sha256 {digest[:16]}...')

    print(f'built {name} from {commit} ({len(files)} files, scan clean)')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
