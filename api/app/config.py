"""Configuration management using YAML file"""

import logging
import os
from typing import List
import yaml

logger = logging.getLogger(__name__)

# Values copied from config.yaml.example / docs are public knowledge, not
# secrets. The reload path must apply the same policy as startup: otherwise a
# public placeholder becomes a live full-admin integration key after any save.
_PLACEHOLDER_MARKERS = (
    'CHANGE_THIS', 'change_this', 'CHANGE_ME', 'change_me',
    'REPLACE_ME', 'replace_me', 'YOUR_', 'your_',
    'EXAMPLE', 'example', 'PLACEHOLDER', 'placeholder',
    'SAMPLE', 'sample', 'DUMMY', 'dummy',
)

# The least a token or a key written by hand in config.yaml may be long. The
# wizard and the panel make one of 16 characters at least
# (schemas/setup.py, runtime_config.py); this is the same floor.
MIN_CREDENTIAL_LENGTH = 16

# Default categories of the short-domain pool (shortmail.categories). A domain
# belongs to the first category one of whose suffixes its name ends with.
DEFAULT_SHORT_CATEGORIES = [
    {'name': 'ipv64', 'suffixes': ['ipv64.net', 'home64.de', 'ipv64.de']},
    {
        'name': 'dnshe',
        'suffixes': ['us.ci', 'cc.cd', 'ccwu.cc', 'ddns.ge', 'kz.ci', 'xyz.ci', 'de5.net'],
    },
    {
        'name': 'Dynu',
        'suffixes': [
            'accesscam.org', 'camdvr.org', 'ddnsgeek.com', 'freeddns.org', 'gleeze.com', 'kozow.com', 'ooguy.com',
        ],
    },
    {'name': 'dynv6', 'suffixes': ['dynv6.net']},
]


def is_placeholder(value: str) -> bool:
    return any(marker in (value or '') for marker in _PLACEHOLDER_MARKERS)


def enforce_credential_policy(cfg) -> None:
    """Reject/disable example credentials in memory.

    Called by Config._apply so it also runs after every hot reload, not only at
    process start.
    """
    if is_placeholder(getattr(cfg, 'DATABASE_URL', '')):
        raise Exception(
            "Database password is still the example placeholder - set a real one in config.yaml / .env"
        )
    if is_placeholder(getattr(cfg, 'ADMIN_TOKEN', '')):
        if getattr(cfg, 'SETUP_INITIALIZED', False):
            raise Exception(
                "admin.token is still the example placeholder - run setup.sh or set a real token in config.yaml"
            )
        logger.warning(
            "admin.token is the example placeholder; the admin API stays disabled until the setup wizard completes"
        )
        cfg.ADMIN_TOKEN = ''
    if is_placeholder(getattr(cfg, 'INTEGRATION_API_KEY', '')):
        logger.warning(
            "integration.api_key is the example placeholder; the integration API is disabled until a real key is generated"
        )
        cfg.INTEGRATION_API_KEY = ''
    for setting, name, what in (
        ('ADMIN_TOKEN', 'admin.token', 'the admin API'),
        ('INTEGRATION_API_KEY', 'integration.api_key', 'the integration API'),
    ):
        value = getattr(cfg, setting, '')
        if value and len(value) < MIN_CREDENTIAL_LENGTH:
            # Neither the wizard nor the panel makes one that short, so it was
            # written by hand, and one that short is within reach of a search.
            # The API it opens stays closed until the file carries a longer one.
            logger.error(
                "%s is shorter than %d characters; %s is disabled until a longer one is set in config.yaml",
                name, MIN_CREDENTIAL_LENGTH, what,
            )
            setattr(cfg, setting, '')


class Config:
    """Application configuration loaded from YAML file"""

    def __init__(self, config_path: str):
        self.CONFIG_PATH: str = config_path
        with open(config_path, 'r') as f:
            config = yaml.safe_load(f) or {}
        self._apply(config)

    def _apply(self, config: dict) -> None:
        """Apply a parsed YAML dict onto this instance.

        Used both at startup and by reload_settings() for hot reload: the
        attributes are updated in place because other modules bind the
        instance via `from app.config import settings`.

        All or nothing. The values are assigned first and the credential
        policy reads them off the instance last, so when it raises the
        previous values are put back. Without that, a hand-edited file that
        brings back the example admin token left that public token in memory
        for good, because the config watcher only logs the rejected reload.
        """
        previous = dict(self.__dict__)
        try:
            self._assign(config)
        except Exception:
            self.__dict__.clear()
            self.__dict__.update(previous)
            raise

    def _assign(self, config: dict) -> None:
        # Domains
        domains = config.get('domains', [])
        # A single name where the list should be, or anything but names, is a
        # file that cannot be meant; it is refused like a placeholder token.
        if not isinstance(domains, list) or not all(isinstance(d, str) for d in domains):
            raise ValueError('domains must be a list of domain names')
        self.DOMAINS: List[str] = domains
        # Subset of DOMAINS that may not receive new addresses. Disabling a
        # domain only stops creation: existing (unexpired) addresses keep
        # working and the MX keeps accepting their mail, which is what makes a
        # domain safe to retire gradually.
        disabled = [str(d).strip().lower() for d in (config.get('disabled_domains') or [])]
        self.DISABLED_DOMAINS: List[str] = [d for d in disabled if d in self.DOMAINS]
        # Subset of DOMAINS that is not advertised publicly and only accepts
        # new addresses when a scoped API token is supplied. Existing addresses
        # keep receiving mail, like disabled domains.
        private = [str(d).strip().lower() for d in (config.get('private_domains') or [])]
        self.PRIVATE_DOMAINS: List[str] = [d for d in private if d in self.DOMAINS]

        # Admin
        admin_config = (config.get('admin') or {})
        self.ADMIN_TOKEN: str = admin_config.get('token', '')

        # First-run setup wizard flag
        setup_config = (config.get('setup') or {})
        self.SETUP_INITIALIZED: bool = setup_config.get('initialized', False)

        # Database
        db_config = (config.get('database') or {})
        self.DATABASE_URL: str = db_config.get('url', '')
        self.DB_POOL_SIZE: int = db_config.get('pool_size', 10)
        self.DB_MAX_OVERFLOW: int = db_config.get('max_overflow', 20)
        # PostgreSQL max_connections for this deployment. Kept in sync with
        # the postgres container command so the admin API can validate pool
        # changes against the real budget instead of a hard-coded 100.
        try:
            self.DB_MAX_CONNECTIONS: int = max(1, int(os.getenv('DB_MAX_CONNECTIONS', '100')))
        except ValueError:
            self.DB_MAX_CONNECTIONS = 100
        try:
            self.API_WORKERS: int = max(1, int(os.getenv('API_WORKERS', '1')))
        except ValueError:
            self.API_WORKERS = 1

        # Short-lived cache for the dashboard's table-wide tallies; 0 disables
        # it (tests need every request to see the current rows).
        try:
            self.STATS_CACHE_SECONDS: float = float(os.getenv('STATS_CACHE_SECONDS', '30'))
        except ValueError:
            self.STATS_CACHE_SECONDS = 30.0

        # Server
        server_config = (config.get('server') or {})
        self.API_HOST: str = server_config.get('api_host', '127.0.0.1')
        self.API_PORT: int = server_config.get('api_port', 8000)
        self.MX_PORT: int = server_config.get('mx_port', 25)
        self.MAX_MESSAGE_SIZE_MB: int = server_config.get('max_message_size_mb', 10)
        self.HOSTNAME: str = server_config.get('hostname', 'mail.tempmail.local')
        self.DOCS_ENABLED: bool = server_config.get('docs_enabled', False)

        # Tempmail settings
        tempmail_config = (config.get('tempmail') or {})
        self.ADDRESS_LIFETIME_HOURS: int = tempmail_config.get('address_lifetime_hours', 24)
        self.MAX_EMAILS_PER_ADDRESS: int = tempmail_config.get('max_emails_per_address', 100)
        self.CLEANUP_INTERVAL_HOURS: int = tempmail_config.get('cleanup_interval_hours', 1)
        self.ADDRESS_FORMAT: str = tempmail_config.get('address_format', 'random')
        self.ALLOW_CUSTOM_USERNAMES: bool = tempmail_config.get('allow_custom_usernames', True)
        self.MIN_USERNAME_LENGTH: int = tempmail_config.get('min_username_length', 3)
        self.MAX_USERNAME_LENGTH: int = tempmail_config.get('max_username_length', 64)
        # Global storage cap in MB (0 = unlimited). When total email size
        # exceeds this, the cleanup loop deletes oldest emails first.
        self.MAX_STORAGE_MB: int = tempmail_config.get('max_storage_mb', 1024)
        self.RESERVED_USERNAMES: List[str] = tempmail_config.get('reserved_usernames', [
            'admin', 'postmaster', 'abuse', 'noreply', 'no-reply',
            'root', 'webmaster', 'hostmaster', 'mailer-daemon',
            'info', 'support', 'security', 'sales', 'contact'
        ])

        # Validation
        validation_config = (config.get('validation') or {})
        self.CHECK_DKIM: bool = validation_config.get('check_dkim', True)
        self.CHECK_SPF: bool = validation_config.get('check_spf', True)
        self.CHECK_DMARC: bool = validation_config.get('check_dmarc', True)
        self.STORE_VALIDATION_RESULTS: bool = validation_config.get('store_results', True)

        # TLS
        tls_config = (config.get('tls') or {})
        self.TLS_ENABLED: bool = tls_config.get('enabled', False)
        self.TLS_CERT_FILE: str = tls_config.get('cert_file', '/config/certs/cert.pem')
        self.TLS_KEY_FILE: str = tls_config.get('key_file', '/config/certs/key.pem')

        # Web panel access domain (used for the panel HTTPS certificate)
        web_config = (config.get('web') or {})
        self.WEB_HOSTNAME: str = web_config.get('hostname', '')
        self.WEB_ALLOW_IP_ACCESS: bool = web_config.get('allow_ip_access', True)

        # Global API key: accepted as a Bearer token or X-API-Key on every
        # admin endpoint (full panel access) and on the mailbox-creation
        # endpoints. Scoped project tokens never get admin access.
        integration_config = (config.get('integration') or {})
        self.INTEGRATION_API_KEY: str = integration_config.get('api_key', '')
        # Master switch for programmatic mailbox creation. The public web
        # endpoints (anonymous, no API key) remain available when this is off;
        # the dedicated /api/v1/api/* endpoints and any creation request that
        # carries an API key are rejected.
        self.ALLOW_API_CREATION: bool = integration_config.get('allow_creation', True) is not False

        # Email retention for permanent mailboxes (days; address itself is kept forever)
        self.PERMANENT_EMAIL_RETENTION_DAYS: int = tempmail_config.get('permanent_email_retention_days', 30)
        # Cap on how many permanent mailboxes may exist (0 = unlimited). Keeps
        # the public creation endpoint from filling the database forever.
        self.MAX_PERMANENT_ADDRESSES: int = tempmail_config.get('max_permanent_addresses', 1000)

        # Short-domain temp mail module. Independent of the temp/permanent
        # mailbox settings above: its domains live in the database and every
        # knob of the module is in this one section.
        short_config = (config.get('shortmail') or {})
        # Mailbox lifetime in hours; an expired mailbox goes with its mail.
        self.SHORT_LIFETIME_HOURS: int = short_config.get('address_lifetime_hours', 12)
        # Minutes between two automatic MX checks of the same domain.
        self.SHORT_MX_CHECK_MINUTES: int = short_config.get('mx_check_minutes', 480)
        # Once this many checks in a row found no MX record (or no such
        # domain), the check disables the domain for good: it is then like a
        # domain the operator switched off. A check with another answer starts
        # the count over. 0 = never.
        self.SHORT_MX_GONE_DISABLE_AFTER: int = short_config.get('mx_gone_disable_after', 15)
        # The resolvers the MX check asks (IP addresses); empty for the
        # server's own. Each check is one cold lookup, so the round over a
        # large pool takes as long as the resolver takes to answer.
        self.SHORT_MX_NAMESERVERS: list = short_config.get('mx_nameservers', []) or []
        # How many mailboxes may be created on one domain per natural minute.
        self.SHORT_TAKES_PER_MINUTE: int = short_config.get('takes_per_domain_per_minute', 2)
        # Per-IP requests per minute on the module's own endpoints (0 = off).
        # On by default: the queue hands the pool out in order, so a script
        # that creates without a limit walks through every domain of the pool
        # and uses up the take quota meant for everyone.
        self.SHORT_CREATE_PER_MINUTE: int = short_config.get('create_per_minute', 20)
        self.SHORT_READ_PER_MINUTE: int = short_config.get('read_per_minute', 300)
        # Total size of the module's mail in MB (0 = unlimited); the oldest
        # mail is trimmed first. Deliberately not part of max_storage_mb, so
        # the two modules cannot push each other over a shared cap.
        self.SHORT_MAX_STORAGE_MB: int = short_config.get('max_storage_mb', 51200)
        # Whether mailbox creation is accepted from anywhere but the bundled
        # web panel: the module's own integration.allow_creation.
        self.SHORT_ALLOW_API_CREATION: bool = short_config.get('allow_api_creation', True) is not False
        # Categories of the pool: a name and the suffixes a domain name ends
        # with (app/short/categories.py). The list as written; the module
        # validates it on reading, so a hand-edited file cannot break startup.
        self.SHORT_CATEGORIES: list = short_config.get('categories', DEFAULT_SHORT_CATEGORIES)
        # Maintenance mode: pages and the API tell visitors the service is
        # down; the admin API, health checks and the MX stay in service
        # (app/maintenance.py).
        self.MAINTENANCE_ENABLED: bool = (config.get('maintenance') or {}).get('enabled', False) is True

        # Logging
        logging_config = (config.get('logging') or {})
        self.LOG_LEVEL: str = logging_config.get('level', 'info')
        self.LOG_FORMAT: str = logging_config.get('format', 'json')

        # CORS - safe by default: no cross-origin access unless the operator
        # opts in. A wildcard combined with credentials is never produced
        # (browsers reject that pair, and it would expose the API to any site).
        cors_config = (config.get('cors') or {})
        self.CORS_ALLOW_ORIGINS: List[str] = cors_config.get('allow_origins', [])
        self.CORS_ALLOW_CREDENTIALS: bool = cors_config.get('allow_credentials', False)
        self.CORS_ALLOW_METHODS: List[str] = cors_config.get('allow_methods', ['*'])
        self.CORS_ALLOW_HEADERS: List[str] = cors_config.get('allow_headers', ['*'])
        if '*' in self.CORS_ALLOW_ORIGINS and self.CORS_ALLOW_CREDENTIALS:
            # Refuse the unsafe combination instead of silently shipping it.
            self.CORS_ALLOW_CREDENTIALS = False

        # One-time key required by the setup wizard while the instance is
        # uninitialized. Generated by setup.sh / the first container start.
        self.SETUP_KEY: str = setup_config.get('key', '')

        # Rate limits, per client IP, in requests per minute (0 disables the
        # limit). Values are read on every request, so the admin panel can tune
        # them without a restart. Creation limits are deliberately roomy: they
        # are per IP, and several people can share one (office NAT, mobile
        # carrier), while abuse is already bounded by the mailbox/address caps.
        rl = (config.get('rate_limits') or {})
        self.RL_ADDRESS_CREATE: int = rl.get('address_create_per_minute', 50)
        self.RL_PERMANENT_CREATE: int = rl.get('permanent_create_per_minute', 20)
        # 0 = no API-side limit: the API key is the credential and the nginx
        # `api_create` edge bucket (1200 r/min per IP) remains the backstop.
        self.RL_API_CREATE: int = rl.get('api_create_per_minute', 0)
        self.RL_SETUP: int = rl.get('setup_per_minute', 5)
        self.RL_ADMIN: int = rl.get('admin_per_minute', 120)
        self.RL_EMAIL_READ: int = rl.get('email_read_per_minute', 300)

        # Global CPU-aware admission control. It is layered on top of the
        # per-IP limits above: below start_cpu_percent it adds nothing, then
        # enters light/medium/strict stages at start, start+5 and start+10.
        adaptive_config = (config.get('adaptive') or {})
        self.ADAPTIVE_ENABLED: bool = adaptive_config.get('enabled', True) is not False
        try:
            self.ADAPTIVE_START_CPU: int = int(adaptive_config.get('start_cpu_percent', 80))
        except (TypeError, ValueError):
            self.ADAPTIVE_START_CPU = 80
        self.ADAPTIVE_START_CPU = max(50, min(90, self.ADAPTIVE_START_CPU))

        # Apply on every construction/reload, not only in main.py's startup
        # hook. A hot reload otherwise turns a public example key back into a
        # live full-admin credential.
        enforce_credential_policy(self)


def load_config() -> Config:
    """Load configuration from YAML file"""
    # In test mode, return a minimal test configuration
    if os.getenv('TESTING'):
        return create_test_config()

    config_path = os.getenv('CONFIG_PATH', '/config/config.yaml')

    # For local development, try relative path
    if not os.path.exists(config_path):
        config_path = os.path.join(os.path.dirname(__file__), '..', '..', 'config.yaml')

    if not os.path.exists(config_path):
        raise FileNotFoundError(f"Configuration file not found: {config_path}")

    return Config(config_path)


def reload_settings() -> Config:
    """Re-read config.yaml and update the global settings singleton in place.

    Raises ValueError if the file is missing or the parsed config is invalid.
    """
    if os.getenv('TESTING'):
        return settings

    # Use the runtime reader rather than opening the file directly: it takes
    # the shared config lock and falls back to config.yaml.bak, so a watcher
    # cannot apply a partially-written file (or wipe live settings when a
    # writer has just truncated it).
    from app.runtime_config import read_config

    config = read_config()

    if not isinstance(config, dict) or not config:
        raise ValueError('config.yaml is empty or must be a YAML mapping')

    if not config.get('domains'):
        # A brand-new instance may legitimately have no domains yet (the first-run
        # wizard or the admin panel adds them). Keep running: address creation
        # fails with a clear error until then, and the MX refuses all recipients.
        import logging as _logging

        _logging.getLogger(__name__).warning(
            'config.yaml has no domains yet - addresses cannot be created until one is added'
        )

    settings._apply(config)

    # The pages nginx serves follow the same switch (app/maintenance.py).
    from app.maintenance import sync_flag
    sync_flag()
    return settings


def create_test_config() -> Config:
    """Create a minimal configuration for testing"""
    # Create a mock config object without requiring a file
    config = Config.__new__(Config)

    config.CONFIG_PATH = '/tmp/test-config.yaml'

    # Set minimal test values
    config.DOMAINS = ['tempmail.example.com']
    config.DISABLED_DOMAINS = []
    config.PRIVATE_DOMAINS = []
    config.STATS_CACHE_SECONDS = 0
    config.ADMIN_TOKEN = 'test-admin-token'
    config.SETUP_INITIALIZED = True
    config.SETUP_KEY = ''
    config.RL_ADDRESS_CREATE = 50
    config.RL_PERMANENT_CREATE = 20
    config.RL_API_CREATE = 0
    config.RL_SETUP = 5
    config.RL_ADMIN = 120
    config.RL_EMAIL_READ = 300
    config.ALLOW_API_CREATION = True
    config.ADAPTIVE_ENABLED = True
    config.ADAPTIVE_START_CPU = 80
    config.DATABASE_URL = 'sqlite:///:memory:'
    config.DB_POOL_SIZE = 5
    config.DB_MAX_OVERFLOW = 10
    config.DB_MAX_CONNECTIONS = 100
    config.API_WORKERS = 1
    config.API_HOST = '127.0.0.1'
    config.API_PORT = 8000
    config.MX_PORT = 25
    config.MAX_MESSAGE_SIZE_MB = 10
    config.HOSTNAME = 'mail.test.local'
    config.DOCS_ENABLED = True
    config.ADDRESS_LIFETIME_HOURS = 24
    config.MAX_EMAILS_PER_ADDRESS = 100
    config.CLEANUP_INTERVAL_HOURS = 1
    config.ADDRESS_FORMAT = 'random'
    config.ALLOW_CUSTOM_USERNAMES = True
    config.MIN_USERNAME_LENGTH = 3
    config.MAX_USERNAME_LENGTH = 64
    config.MAX_STORAGE_MB = 0
    config.RESERVED_USERNAMES = [
        'admin', 'postmaster', 'abuse', 'noreply', 'no-reply',
        'root', 'webmaster', 'hostmaster', 'mailer-daemon',
        'info', 'support', 'security', 'sales', 'contact'
    ]
    config.CHECK_DKIM = False
    config.CHECK_SPF = False
    config.CHECK_DMARC = False
    config.STORE_VALIDATION_RESULTS = False
    config.TLS_ENABLED = False
    config.TLS_CERT_FILE = '/tmp/nonexistent-cert.pem'
    config.TLS_KEY_FILE = '/tmp/nonexistent-key.pem'
    config.WEB_HOSTNAME = ''
    config.WEB_ALLOW_IP_ACCESS = True
    config.INTEGRATION_API_KEY = 'test-integration-key'
    config.PERMANENT_EMAIL_RETENTION_DAYS = 30
    config.MAX_PERMANENT_ADDRESSES = 0
    config.SHORT_LIFETIME_HOURS = 12
    config.SHORT_MX_CHECK_MINUTES = 480
    config.SHORT_MX_GONE_DISABLE_AFTER = 15
    config.SHORT_MX_NAMESERVERS = []
    config.SHORT_TAKES_PER_MINUTE = 2
    config.SHORT_CREATE_PER_MINUTE = 0
    config.SHORT_READ_PER_MINUTE = 300
    config.SHORT_MAX_STORAGE_MB = 0
    config.SHORT_ALLOW_API_CREATION = True
    config.SHORT_CATEGORIES = DEFAULT_SHORT_CATEGORIES
    config.MAINTENANCE_ENABLED = False
    config.LOG_LEVEL = 'info'
    config.LOG_FORMAT = 'json'
    config.CORS_ALLOW_ORIGINS = ['*']
    config.CORS_ALLOW_CREDENTIALS = True
    config.CORS_ALLOW_METHODS = ['*']
    config.CORS_ALLOW_HEADERS = ['*']

    return config


# Global config instance
settings = load_config()
