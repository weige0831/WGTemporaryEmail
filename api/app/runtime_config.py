"""Runtime config.yaml read/write helpers for the admin API.

The admin panel edits a whitelisted subset of config.yaml at runtime. The
file is a single-file Docker bind mount, so writes are done in place
(truncate + rewrite) rather than by atomic rename, which would break the
mount. Note: rewriting drops YAML comments - values are the source of truth.
"""

import copy
import logging
import os
import re
import shutil
import ssl
import subprocess
import threading
from contextlib import contextmanager
from urllib.parse import urlsplit, urlunsplit

import yaml
from fastapi import HTTPException

from app.config import is_placeholder, settings

# The admin token rule, shared with the setup wizard that first sets it.
from app.schemas.setup import ADMIN_TOKEN_RE, ADMIN_TOKEN_RULE

logger = logging.getLogger(__name__)

# Serializes read-modify-write cycles for config.yaml inside this process.
_CONFIG_LOCK = threading.RLock()

# Every uvicorn worker has its own _CONFIG_LOCK, so a second process lock is
# needed to serialize config mutations across workers. /tmp is shared by all
# workers in the API container (and is the only writable location in the
# read-only image). The lock is advisory and lives on tmpfs; it is intentionally
# not stored next to config.yaml because /config is read-only except for the
# single-file bind mount.
_CONFIG_PROCESS_LOCK_PATH = '/tmp/tempmail-config.lock'


@contextmanager
def config_lock():
    """Serialize a full read-modify-write config transaction across workers.

    Callers must acquire this *before* read_config() and hold it through
    _commit_config(); otherwise two workers can both read the same base and the
    last writer silently discards the other's credential/domain change.
    """
    with _CONFIG_LOCK:
        handle = None
        try:
            import fcntl
            handle = open(_CONFIG_PROCESS_LOCK_PATH, 'a+')
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
        except (ImportError, OSError):
            # Windows development or a filesystem without flock: the thread
            # lock still serializes this process's mutations.
            if handle is not None:
                handle.close()
                handle = None
        try:
            yield
        finally:
            if handle is not None:
                try:
                    fcntl.flock(handle.fileno(), fcntl.LOCK_UN)  # type: ignore[name-defined]
                except Exception:
                    pass
                handle.close()

# Sections whose values are only applied at process start: changing them is
# persisted and picked up by nginx/the next boot, but the running API keeps the
# old values. The panel tells the operator instead of pretending otherwise.
RESTART_REQUIRED_KEYS = {
    ('cors', 'allow_origins'), ('cors', 'allow_credentials'),
    ('cors', 'allow_methods'), ('cors', 'allow_headers'),
    ('database', 'pool_size'), ('database', 'max_overflow'),
    ('server', 'max_message_size_mb'),
    # The MX wraps its listener with this cap once at startup; a reload cannot
    # change the listener limit, so tell the operator instead of claiming the
    # new value is live.
    ('server', 'max_connections'),
    # The validator is built from the startup config. Enabling/disabling a
    # check at runtime otherwise appears to work in the panel while the MX
    # keeps the old behavior.
    ('validation', 'check_dkim'),
    ('validation', 'check_spf'),
    ('validation', 'check_dmarc'),
    # The API exposes/withholds docs URLs at import time; nginx's generated
    # config updates immediately, but the API needs a restart to match it.
    ('server', 'docs_enabled'),
    # The MX reads its TLS configuration once at start: a certificate is
    # reloaded per handshake, but switching STARTTLS on/off needs a restart.
    # Leaving this out silently kept an MX plaintext while the panel said TLS
    # was on, and senders that require TLS then dropped their mail.
    ('tls', 'enabled'),
}

# Sections and keys the admin panel may update via PUT /admin/config.
# Everything else (domains, database.url, server.api_*, server.mx_port,
# setup.*) is managed elsewhere or intentionally read-only here.
ALLOWED_PATCH_SECTIONS = {
    'server': {
        'max_message_size_mb', 'docs_enabled', 'hostname',
        # MX abuse limits. Per-message/per-IP limits are read by new sessions
        # after the watcher reloads; max_connections is startup-only and is
        # listed in RESTART_REQUIRED_KEYS.
        'max_connections', 'max_messages_per_hour_per_ip', 'max_mime_parts',
    },
    'tempmail': {
        'address_lifetime_hours', 'max_emails_per_address',
        'cleanup_interval_hours', 'address_format',
        'allow_custom_usernames', 'min_username_length',
        'max_username_length', 'reserved_usernames', 'max_storage_mb',
        'permanent_email_retention_days', 'max_permanent_addresses',
    },
    'validation': {'check_dkim', 'check_spf', 'check_dmarc', 'store_results'},
    'cors': {'allow_origins', 'allow_credentials', 'allow_methods', 'allow_headers'},
    'database': {'pool_size', 'max_overflow'},
    'admin': {'token'},
    # Maintenance mode (app/maintenance.py): hot, so the site can be closed
    # and opened again from the panel without a restart.
    'maintenance': {'enabled'},
    # api_key itself is managed through the dedicated regenerate endpoint.
    'integration': {'allow_creation'},
    'tls': {'enabled'},
    'web': {'hostname', 'allow_ip_access'},
    # Per-IP requests per minute; 0 disables that limit.
    'rate_limits': {
        'address_create_per_minute', 'permanent_create_per_minute',
        'api_create_per_minute', 'setup_per_minute',
        'admin_per_minute', 'email_read_per_minute',
    },
    # CPU-aware global gate, layered on top of the per-IP limits.
    'adaptive': {'enabled', 'start_cpu_percent'},
    # Short-domain module: every setting it has, edited on its own page.
    # categories is the list of {name, keywords} the pool is classified by.
    'shortmail': {
        'address_lifetime_hours', 'mx_check_minutes', 'mx_gone_disable_after', 'mx_nameservers',
        'takes_per_domain_per_minute',
        'create_per_minute', 'read_per_minute', 'max_storage_mb', 'allow_api_creation',
        'categories',
    },
}

_INT_KEYS = {
    ('server', 'max_message_size_mb'),
    ('server', 'max_connections'),
    ('server', 'max_messages_per_hour_per_ip'),
    ('server', 'max_mime_parts'),
    ('tempmail', 'address_lifetime_hours'),
    ('tempmail', 'max_emails_per_address'),
    ('tempmail', 'cleanup_interval_hours'),
    ('tempmail', 'min_username_length'),
    ('tempmail', 'max_username_length'),
    ('tempmail', 'max_storage_mb'),
    ('tempmail', 'permanent_email_retention_days'),
    ('tempmail', 'max_permanent_addresses'),
    ('database', 'pool_size'),
    ('database', 'max_overflow'),
    ('rate_limits', 'address_create_per_minute'),
    ('rate_limits', 'permanent_create_per_minute'),
    ('rate_limits', 'api_create_per_minute'),
    ('rate_limits', 'setup_per_minute'),
    ('rate_limits', 'admin_per_minute'),
    ('rate_limits', 'email_read_per_minute'),
    ('adaptive', 'start_cpu_percent'),
    ('shortmail', 'address_lifetime_hours'),
    ('shortmail', 'mx_check_minutes'),
    ('shortmail', 'mx_gone_disable_after'),
    ('shortmail', 'takes_per_domain_per_minute'),
    ('shortmail', 'create_per_minute'),
    ('shortmail', 'read_per_minute'),
    ('shortmail', 'max_storage_mb'),
}

_BOOL_KEYS = {
    ('server', 'docs_enabled'),
    ('tempmail', 'allow_custom_usernames'),
    ('validation', 'check_dkim'),
    ('validation', 'check_spf'),
    ('validation', 'check_dmarc'),
    ('validation', 'store_results'),
    ('cors', 'allow_credentials'),
    ('integration', 'allow_creation'),
    ('tls', 'enabled'),
    ('web', 'allow_ip_access'),
    ('adaptive', 'enabled'),
    ('shortmail', 'allow_api_creation'),
    ('maintenance', 'enabled'),
}

_LIST_KEYS = {
    ('tempmail', 'reserved_usernames'),
    ('cors', 'allow_origins'),
    ('cors', 'allow_methods'),
    ('cors', 'allow_headers'),
}

# Where the value of a whitelisted boolean lives in the running settings
# (app/config.py) when config.yaml does not set it.
_BOOL_SETTING_ATTRS = {
    ('server', 'docs_enabled'): 'DOCS_ENABLED',
    ('tempmail', 'allow_custom_usernames'): 'ALLOW_CUSTOM_USERNAMES',
    ('validation', 'check_dkim'): 'CHECK_DKIM',
    ('validation', 'check_spf'): 'CHECK_SPF',
    ('validation', 'check_dmarc'): 'CHECK_DMARC',
    ('validation', 'store_results'): 'STORE_VALIDATION_RESULTS',
    ('cors', 'allow_credentials'): 'CORS_ALLOW_CREDENTIALS',
    ('integration', 'allow_creation'): 'ALLOW_API_CREATION',
    ('tls', 'enabled'): 'TLS_ENABLED',
    ('web', 'allow_ip_access'): 'WEB_ALLOW_IP_ACCESS',
    ('adaptive', 'enabled'): 'ADAPTIVE_ENABLED',
    ('shortmail', 'allow_api_creation'): 'SHORT_ALLOW_API_CREATION',
    ('maintenance', 'enabled'): 'MAINTENANCE_ENABLED',
}


def config_defaults(config: dict) -> dict:
    """The value in force for each whitelisted boolean that config.yaml does
    not set, by section: ``{'integration': {'allow_creation': True}}``.

    The panel is to show these for the keys the file leaves out, and to
    write nothing for them until the visitor turns one. Shown as "off"
    instead - as the panel did from the file alone - a save of anything else
    wrote every one of them as false: API creation, IP access to the panel
    and the DKIM/SPF/DMARC checks switched off by saving the lifetime of a
    mailbox; and without web.hostname the whole save was refused, since
    allow_ip_access may not be off then. A key whose value in the file is not
    a boolean ("allow_creation:" with nothing after it) counts as not set.
    """
    out: dict = {}
    for (section, key), attr in _BOOL_SETTING_ATTRS.items():
        target = config.get(section)
        if isinstance(target, dict) and isinstance(target.get(key), bool):
            continue
        value = getattr(settings, attr, None)
        if isinstance(value, bool):
            out.setdefault(section, {})[key] = value
    return out

# Minimum values for integer settings (must be >= 1). Keys where 0 means
# "unlimited" or "keep forever" are deliberately absent and validated below.
_POSITIVE_INT_KEYS = {
    ('server', 'max_message_size_mb'),
    ('server', 'max_connections'),
    ('tempmail', 'address_lifetime_hours'),
    ('tempmail', 'max_emails_per_address'),
    ('tempmail', 'cleanup_interval_hours'),
    ('tempmail', 'min_username_length'),
    ('tempmail', 'max_username_length'),
    ('database', 'pool_size'),
    ('database', 'max_overflow'),
    ('shortmail', 'address_lifetime_hours'),
    ('shortmail', 'mx_check_minutes'),
    ('shortmail', 'takes_per_domain_per_minute'),
}

# Ceilings for the integer settings. Some of them become a size the mail
# server or the database works with; none of them can sensibly be past these.
_MAX_INT = {
    ('server', 'max_message_size_mb'): 1024,
    ('server', 'max_connections'): 100000,
    ('server', 'max_messages_per_hour_per_ip'): 10000000,
    ('server', 'max_mime_parts'): 10000,
    ('tempmail', 'address_lifetime_hours'): 8760,
    ('tempmail', 'max_emails_per_address'): 1000000,
    ('tempmail', 'cleanup_interval_hours'): 720,
    ('tempmail', 'permanent_email_retention_days'): 36500,
    ('tempmail', 'max_permanent_addresses'): 10000000,
    ('tempmail', 'max_storage_mb'): 100000000,
    ('database', 'pool_size'): 1000,
    ('database', 'max_overflow'): 1000,
    ('shortmail', 'address_lifetime_hours'): 8760,
    ('shortmail', 'max_storage_mb'): 100000000,
}
_INT_CEILING = 1000000      # every other integer setting: rate limits and the like

# Hostname syntax accepted for server.hostname / web.hostname. Kept in sync
# with the validation in api/app/routers/admin.py; the values end up in the
# generated nginx config and in the certbot command line, so anything that is
# not a plain DNS name must be rejected here.
_HOSTNAME_RE = re.compile(
    r'^(?=.{1,253}$)([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$'
)

# Keys whose values are secrets: masked (and never logged) wherever the config
# is echoed back to a client. Matching is by key name so a new secret key is
# covered automatically.
_SECRET_KEY_RE = re.compile(
    r'(password|passwd|secret|token|api_?key|private_?key|(?:^|_)key$)', re.I
)


def _mask_secrets(node):
    """Recursively replace values of secret-looking keys with '***'."""
    if isinstance(node, dict):
        out = {}
        for key, value in node.items():
            if isinstance(key, str) and _SECRET_KEY_RE.search(key) and isinstance(value, (str, int, float)):
                out[key] = '***'
            else:
                out[key] = _mask_secrets(value)
        return out
    if isinstance(node, list):
        return [_mask_secrets(v) for v in node]
    return node


# The last configuration this process read in full. The directory of
# config.yaml is read-only in the compose deployment, so `config.yaml.bak`
# cannot be written there; when the file turns out unreadable or corrupt,
# this copy is what a read falls back on. Without it the read is empty, and
# the next change written on top of it would have replaced the file with
# that change alone.
_LAST_GOOD: dict = {}


def _file_is_broken() -> bool:
    """The file holds something, and none of it could be read as a configuration."""
    try:
        with open(settings.CONFIG_PATH, 'r') as f:
            text = f.read()
    except OSError:
        return False
    if not text.strip():
        return False
    try:
        parsed = yaml.safe_load(text)
    except yaml.YAMLError:
        return True
    return not (isinstance(parsed, dict) and parsed)


def read_config() -> dict:
    """Read the current config.yaml as a plain dict.

    Falls back to the previous good copy (`config.yaml.bak`) when the file is
    unreadable or corrupt, so a crash in the middle of a write cannot leave the
    service unable to start; then to the last configuration this process read.
    """
    with _CONFIG_LOCK:
        try:
            with open(settings.CONFIG_PATH, 'r') as f:
                parsed = yaml.safe_load(f)
            if isinstance(parsed, dict) and parsed:
                _LAST_GOOD.clear()
                _LAST_GOOD.update(parsed)
                return parsed
        except (OSError, yaml.YAMLError):
            pass

        # None stands for the copy in memory.
        for source in (settings.CONFIG_PATH + '.bak', None):
            try:
                if source is None:
                    parsed = dict(_LAST_GOOD)
                else:
                    with open(source, 'r') as f:
                        parsed = yaml.safe_load(f)
            except (OSError, yaml.YAMLError):
                continue
            if isinstance(parsed, dict) and parsed:
                return parsed
        return {}


def write_config(config: dict) -> None:
    """Rewrite config.yaml (truncate + write) with a backup of the previous content.

    The file is a single-file bind mount, so it cannot be replaced by rename -
    the mount would keep pointing at the old inode. A copy of the current
    content is kept next to it as `config.yaml.bak` so a failed write (or a
    crash mid-write) leaves something to recover from.
    """
    with _CONFIG_LOCK:
        path = settings.CONFIG_PATH
        backup = path + '.bak'
        if not _LAST_GOOD and _file_is_broken():
            # Nothing is known of the configuration and the file cannot be
            # read: what would be written is a change with nothing under it.
            raise HTTPException(
                status_code=503,
                detail='config.yaml could not be read as a configuration; repair the file, then save again',
            )
        try:
            if os.path.exists(path) and os.path.getsize(path) > 0:
                # Never overwrite a good recovery copy with a truncated or
                # corrupt file (the failure mode this backup exists to undo).
                with open(path, 'r') as current:
                    parsed_current = yaml.safe_load(current.read())
                if isinstance(parsed_current, dict) and parsed_current:
                    shutil.copyfile(path, backup)
                    # The backup contains the admin token, DB password and API
                    # keys. Refuse to leave it world-readable on non-Docker installs.
                    os.chmod(backup, 0o600)
        except (OSError, yaml.YAMLError) as exc:
            # In the compose deployment /config is read-only apart from the
            # single mounted file, so this is expected there. Log it instead of
            # silently pretending a recovery copy exists.
            logger.warning("Could not write config backup %s: %s", backup, exc)
        # Serialize fully before opening the target for truncation. If the
        # object contains something PyYAML cannot represent, the existing
        # config.yaml stays intact instead of being left half-written.
        serialized = yaml.safe_dump(config, sort_keys=False, default_flow_style=False)
        with open(path, 'w') as f:
            f.write(serialized)
            f.flush()
            os.fsync(f.fileno())


def mask_config(config: dict) -> dict:
    """Return a copy of the config with every secret value masked.

    Masks by key name (token/api_key/secret/password/...) so newly added
    secrets are covered without touching this function, and additionally
    rewrites the password inside database.url, whose value is a DSN rather
    than a bare secret.
    """
    masked = copy.deepcopy(config)

    # Mask the password inside database.url. Taken apart rather than cut at
    # the first "@": a password may contain one, and the rest of it would
    # then stay visible after the mask.
    database = masked.get('database')
    url = database.get('url') if isinstance(database, dict) else None
    if isinstance(url, str):
        masked['database']['url'] = _mask_url_password(url)

    return _mask_secrets(masked)


def _mask_url_password(url: str) -> str:
    try:
        parts = urlsplit(url)
        if parts.password is None:
            return url
        host = parts.hostname or ''
        if ':' in host:
            host = '[%s]' % host
        if parts.port is not None:
            host += ':%d' % parts.port
        userinfo = '' if parts.username is None else parts.username + ':'
        return urlunsplit((parts.scheme, userinfo + '***@' + host, parts.path, parts.query, parts.fragment))
    except ValueError:
        # Not a URL the parser understands: hide all of it rather than guess.
        return '***'


def apply_patch(config: dict, patch: dict) -> set:
    """Deep-merge whitelisted keys from `patch` into `config` in place.

    Returns the set of (section, key) pairs that actually changed. Raises
    ValueError with a human-readable message for invalid keys/values.
    """
    if not isinstance(patch, dict):
        raise ValueError('patch must be an object')

    changed: set = set()

    for section, values in patch.items():
        if section not in ALLOWED_PATCH_SECTIONS:
            raise ValueError(f'不允许修改的配置段: {section}')
        if not isinstance(values, dict):
            raise ValueError(f'配置段 {section} 必须是对象')

        for key, value in values.items():
            if key not in ALLOWED_PATCH_SECTIONS[section]:
                raise ValueError(f'不允许修改的配置项: {section}.{key}')

            k = (section, key)
            if k in _INT_KEYS:
                if isinstance(value, bool) or not isinstance(value, int):
                    raise ValueError(f'{section}.{key} 必须是整数')
                if k in _POSITIVE_INT_KEYS and value < 1:
                    raise ValueError(f'{section}.{key} 必须 >= 1')
                ceiling = _MAX_INT.get(k, _INT_CEILING)
                if value > ceiling:
                    raise ValueError(f'{section}.{key} 不能大于 {ceiling}')
                if section == 'rate_limits' and value < 0:
                    raise ValueError('限流值不能为负数（0 表示关闭该限制）')
                if section == 'shortmail' and key in (
                        'create_per_minute', 'read_per_minute', 'max_storage_mb') and value < 0:
                    raise ValueError(f'{section}.{key} 必须 >= 0（0 表示不限制）')
                if k == ('shortmail', 'mx_check_minutes') and not 5 <= value <= 1440:
                    raise ValueError('shortmail.mx_check_minutes 必须在 5-1440 之间')
                if k == ('shortmail', 'mx_gone_disable_after') and not 0 <= value <= 1000:
                    raise ValueError('shortmail.mx_gone_disable_after 必须在 0-1000 之间（0 表示不自动停用）')
                if k == ('shortmail', 'takes_per_domain_per_minute') and not 1 <= value <= 20:
                    raise ValueError('shortmail.takes_per_domain_per_minute 必须在 1-20 之间')
                if k == ('adaptive', 'start_cpu_percent') and not 50 <= value <= 90:
                    raise ValueError('adaptive.start_cpu_percent 必须在 50-90 之间')
                if k in {
                    ('tempmail', 'max_storage_mb'),
                    ('tempmail', 'permanent_email_retention_days'),
                    ('tempmail', 'max_permanent_addresses'),
                    ('server', 'max_messages_per_hour_per_ip'),
                    ('server', 'max_mime_parts'),
                } and value < 0:
                    raise ValueError(f'{section}.{key} 必须 >= 0（0 表示不限制/永久保留）')
                if section == 'database' and key in ('pool_size', 'max_overflow'):
                    pool = value if key == 'pool_size' else int(
                        (config.get('database') or {}).get('pool_size', 10)
                    )
                    overflow = value if key == 'max_overflow' else int(
                        (config.get('database') or {}).get('max_overflow', 20)
                    )
                    # Each API worker has pool_size + max_overflow slots; the
                    # MX uses the same pool_size. Keep 20 slots for
                    # admin/autovacuum. Validate against the PostgreSQL
                    # max_connections configured for this deployment, not a
                    # hard-coded 100 (the high-spec host runs 150).
                    workers = max(1, int(getattr(settings, 'API_WORKERS', 1)))
                    max_connections = max(1, int(getattr(settings, 'DB_MAX_CONNECTIONS', 100)))
                    projected = workers * (int(pool) + int(overflow)) + int(pool) + 20
                    if projected > max_connections:
                        raise ValueError(
                            '数据库连接池预算过大：API worker 数 × (pool_size + '
                            f'max_overflow) + MX pool_size + 20 不能超过 {max_connections}'
                        )
            if k in _BOOL_KEYS and not isinstance(value, bool):
                raise ValueError(f'{section}.{key} 必须是布尔值')
            if k in _LIST_KEYS and (
                not isinstance(value, list) or not all(isinstance(v, str) for v in value)
            ):
                raise ValueError(f'{section}.{key} 必须是字符串列表')
            if k == ('server', 'hostname') and (
                not isinstance(value, str) or not _HOSTNAME_RE.match(value.strip())
            ):
                raise ValueError('server.hostname 必须是合法主机名（如 mx.example.com）')
            if k == ('web', 'hostname') and (
                not isinstance(value, str)
                or (value.strip() and not _HOSTNAME_RE.match(value.strip()))
            ):
                raise ValueError('web.hostname 必须是合法主机名，或留空表示不单独配置面板域名')
            if k == ('admin', 'token'):
                # Stored exactly as it can be sent: whitespace around a pasted
                # token is dropped, and only header characters are taken.
                if isinstance(value, str):
                    value = value.strip()
                if not isinstance(value, str) or not ADMIN_TOKEN_RE.match(value):
                    raise ValueError('admin.token ' + ADMIN_TOKEN_RULE)
            if k == ('admin', 'token') and is_placeholder(value):
                raise ValueError('admin.token 不能使用示例占位符')
            if k == ('shortmail', 'categories'):
                # Checked by the module that reads the list; imported here so
                # this file does not pull in the models at load time.
                from app.short.categories import validate_categories

                value = validate_categories(value)
            if k == ('shortmail', 'mx_nameservers'):
                # Checked where the lookups are made, for the same reason.
                from app.short.mxcheck import validate_nameservers

                value = validate_nameservers(value, strict=True)

            # A section written as "web:" with nothing after the colon is None,
            # not a mapping; it is replaced rather than crashed on.
            target = config.get(section)
            if not isinstance(target, dict):
                target = {}
                config[section] = target

            if k in (('tempmail', 'min_username_length'), ('tempmail', 'max_username_length')):
                other = (config.get('tempmail') or {})
                if key == 'min_username_length' and value > other.get('max_username_length', 64):
                    raise ValueError('min_username_length 不能大于 max_username_length')
                if key == 'max_username_length' and value < other.get('min_username_length', 3):
                    raise ValueError('max_username_length 不能小于 min_username_length')

            if k in (('server', 'hostname'), ('web', 'hostname')) and isinstance(value, str):
                value = value.strip().lower()

            if target.get(key) != value:
                changed.add(k)
            target[key] = value

    # Consistency: the restricted-panel mode only means anything when a panel
    # hostname is configured. Without it nginx would serve every host (fail
    # open) while the panel claimed access was restricted.
    web = config.get('web') or {}
    if web.get('allow_ip_access') is False and not (web.get('hostname') or '').strip():
        raise ValueError(
            'web.allow_ip_access 不能在没有 web.hostname 时关闭（否则无法限制访问）'
        )

    # Credentialed CORS and a wildcard origin are mutually exclusive; storing
    # that pair would make the runtime silently disable credentials and leave
    # the panel claiming a setting that is not in effect.
    cors = config.get('cors') or {}
    if 'cors' in patch and cors.get('allow_credentials') and '*' in (cors.get('allow_origins') or []):
        raise ValueError('cors.allow_credentials 不能与通配符 origin (*) 同时启用')

    return changed


# Where nginx reads its settings from. Kept in a shared volume so the web
# container never needs the full config.yaml (DB password, admin token).
WEB_CONFIG_PATH = os.getenv('WEB_CONFIG_PATH', '/web-config/web-config.env')


def certificate_is_self_signed(path: str) -> bool:
    """True when nginx must not force HTTPS for the certificate at `path`.

    A self-signed certificate (or one that cannot be read) is trusted by no
    browser, so redirecting HTTP to it would leave the setup wizard and the
    admin panel stuck behind a certificate interstitial. The nginx container
    ships neither openssl nor python, so the judgement is made here and
    published through the generated web config.
    """
    if not path:
        return True

    try:
        os.stat(path)
    except FileNotFoundError:
        # No certificate at all: nginx falls back to its own placeholder.
        return True
    except PermissionError:
        # Common on hand-installed certificates: the file is there but the
        # non-root api user cannot traverse the directory. Say so instead of
        # silently serving HTTP because the certificate looked untrusted.
        logger.warning(
            "Certificate %s exists but is not readable by the api container; "
            "treating it as untrusted, so HTTPS is not enforced. Fix with "
            "'chown 1000:0 <certs dir> && chmod 750 <certs dir>'.", path,
        )
        return True
    except OSError:
        return True

    try:
        out = subprocess.run(
            ['openssl', 'x509', '-in', path, '-noout', '-subject', '-issuer'],
            capture_output=True, text=True, timeout=5,
        )
        if out.returncode == 0:
            subject = issuer = None
            for line in out.stdout.splitlines():
                if line.startswith('subject='):
                    subject = re.sub(r'\s+', '', line.split('=', 1)[1])
                elif line.startswith('issuer='):
                    issuer = re.sub(r'\s+', '', line.split('=', 1)[1])
            if subject and issuer:
                return subject == issuer
    except Exception:
        pass

    try:
        decoded = ssl._ssl._test_decode_cert(path)  # type: ignore[attr-defined]
        return decoded.get('subject') == decoded.get('issuer')
    except Exception:
        # Unreadable: assume untrusted. Being able to reach the panel matters
        # more than the redirect, and /admin/tls/status still shows the
        # operator what the certificate file contains.
        return True


def write_web_config() -> None:
    """Write the nginx-relevant subset of the config as KEY=value lines.

    Sourcing a tiny generated file is both safer (no secrets reach the web
    container) and more robust than the previous sed-based YAML scraping.
    """
    config = read_config()
    web = config.get('web', {}) or {}
    server = config.get('server', {}) or {}
    tls = config.get('tls', {}) or {}

    hostname = str(web.get('hostname', '') or '').strip()
    # This value is inserted into nginx's server_name and redirect target.
    # The admin/setup validators already enforce the same pattern, but config
    # files can also be edited by hand or restored from a backup; refusing an
    # invalid value here keeps a malformed line out of nginx's config.
    if hostname and not _HOSTNAME_RE.match(hostname):
        logger.warning('Ignoring invalid web.hostname for nginx config: %r', hostname)
        hostname = ''
    allow_ip = web.get('allow_ip_access', True)
    cert_file = str(tls.get('cert_file') or settings.TLS_CERT_FILE)
    lines = [
        '# Generated by the api container. Do not edit.',
        f'WEB_HOSTNAME={hostname}',
        f'ALLOW_IP={"true" if allow_ip is not False else "false"}',
        f'TLS_ENABLED={"true" if tls.get("enabled") else "false"}',
        f'TLS_SELF_SIGNED={"true" if certificate_is_self_signed(cert_file) else "false"}',
        f'DOCS_ENABLED={"true" if server.get("docs_enabled", True) else "false"}',
    ]

    directory = os.path.dirname(WEB_CONFIG_PATH)
    if directory:
        os.makedirs(directory, exist_ok=True)
    # Unique temp name per worker: two uvicorn workers start simultaneously
    # and the old shared '.tmp' made one of them fail after the other renamed it.
    tmp = f'{WEB_CONFIG_PATH}.{os.getpid()}.tmp'
    with open(tmp, 'w') as f:
        f.write(chr(10).join(lines) + chr(10))
        f.flush()
        os.fsync(f.fileno())
    try:
        os.replace(tmp, WEB_CONFIG_PATH)
    finally:
        try:
            if os.path.exists(tmp):
                os.remove(tmp)
        except OSError:
            pass
