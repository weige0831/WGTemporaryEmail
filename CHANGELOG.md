# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the
project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.6.7] - 2026-11-24

### Performance

- **Multi-worker API**: compose now starts two uvicorn workers by default
  (`API_WORKERS`); per-worker DB pools use LIFO reuse and the connection-budget
  check accounts for worker count, MX and reserve connections.
- **Single cleanup leader**: a cross-process lock prevents every worker from
  running the large cleanup/storage jobs.
- **Cross-worker config reload**: each worker watches config.yaml so an admin
  change applies everywhere within a few seconds.
- **Multi-worker safety**: setup-key generation and `web-config.env` writes are
  cross-process/PID safe; only one worker owns the cleanup loop; the DB pool
  defaults to pool_size 10 + max_overflow 10 per worker.
- **Async cheap endpoints**: `/api/v1/live`, `/api/v1/domains` and
  `/api/v1/setup/status` no longer occupy the sync thread pool; the container
  healthcheck uses the DB-free `/live` endpoint. Database queries remain sync
  for now (full async SQLAlchemy migration is a separate, riskier change).

## [1.6.6] - 2026-11-24

### Changed

- **Browser-first adaptive lanes**: browser User-Agent requests now have a
  separate, much larger reservation than batch/script clients. At critical CPU
  the batch lane remains 2 req/s / 8 in flight, while browsers get 15 req/s /
  20 in flight; at high load browsers get 40 req/s. Token buckets start with
  their burst available, so opening a mailbox does not immediately 429 while a
  batch job is pushing the host to the threshold.

## [1.6.5] - 2026-11-24

### Fixed

- **Admin pages redirecting to `/setup` under load**: the admin layout fetched
  `/api/v1/setup/status`; a 429/5xx response has no `initialized` field and was
  mistaken for an uninitialized instance. The adaptive gate now exempts this
  cheap status endpoint, and the layout/setup page only redirect on an explicit
  `initialized: false/true` response. Transient backend errors no longer eject
  an authenticated admin session.

## [1.6.4] - 2026-11-24

### Added

- **Admin overview usage panel**: the dashboard now shows live host CPU,
  memory, disk and load, the adaptive admission level, API process CPU/RSS/
  threads/uptime, database size/connections, and current mailbox/email/
  attachment/storage usage. The panel refreshes every 15 seconds.
- `GET /api/v1/admin/system` returns the same data for monitoring.

## [1.6.3] - 2026-11-24

### Added

- **CPU-driven adaptive admission**: a background sampler reads host CPU from
  `/proc/stat` and applies a global budget only when the server is loaded.
  Normal (<65%) has no global limit; elevated (65-80%) allows 50 req/s / 80 in
  flight; high (80-90%) 15 req/s / 30; critical (>=90%) 2 req/s / 8. Recovery
  uses lower thresholds and three consecutive samples to avoid flapping.
  Health and admin routes are exempt; per-IP anti-abuse rules remain.
- `GET /api/v1/admin/load` exposes the current CPU, level, policy and active
  request count.

### Changed

- Removed the fixed nginx global creation bucket; the dynamic API gate now
  owns load-based global limiting. The temporary scripted-client UA filter was
  also removed: batch clients using `python-requests`/curl and browser clients
  are all allowed through to the API, which decides based on current CPU load.
  Per-IP limits remain as basic anti-abuse controls.

## [1.6.2] - 2026-11-24

### Security and hardening

- **Emergency edge flood controls**: nginx worker fd/connection ceilings are
  raised and proxy/keepalive timeouts shortened; temporary fixed global caps
  and a scripted-client UA filter were introduced during the incident. They
  were superseded in 1.6.3 by the CPU-driven adaptive gate.
- **Credential policy on hot reload**: example `admin.token`/`integration.api_key`
  values are rejected/cleared after every config save, not only at process start.
  Placeholder admin tokens and setup values are rejected by the API and wizard.
- **Dependency updates**: FastAPI/Starlette/pydantic/uvicorn/python-multipart/
  requests/dnspython, Next.js 16.4.6, DOMPurify 3.5.0, PostCSS 8.5.33 and the
  Go SMTP stack (`go-smtp` 0.25.1, `x/net` 0.62.0, Go 1.26.11) contain the
  current 2026 security fixes. `npm audit`, `pip-audit` and `govulncheck` are clean.
- **MX DoS limits**: concurrent MIME parsing is bounded; storage-cap and
  per-IP caches are bounded; oversized/zero-limit MIME settings no longer
  reject legitimate mail; DATA without recipients is rejected instead of
  silently acknowledged.
- **API memory limits**: detail endpoints defer `raw_message` and load only
  attachment metadata; storage accounting includes attachment bytes; cleanup
  never deletes permanent addresses.
- **Nginx**: redacted access log on every server block (including plain HTTP
  redirects), bare-token redaction, web-config parsed as data instead of
  sourced, stricter API-create/connection limits, and security headers on the
  docs/API static locations.
- **Frontend**: form controls stripped from email HTML; permanent-mailbox 404s
  no longer delete the saved token; stale-search polling fixed; admin 401
  leaves stale pages; polling resumes on tab return; admin token/API-create
  rate limiting order corrected.
- **Input validation**: local parts reject leading/trailing/consecutive dots
  (previously committed a row, then failed response validation); admin token
  and setup field bounds enforced.

### Fixed

- Schema startup check rejects missing `domain`/`domain_rev` columns with an
  actionable migration message.
- Migration/update instructions now include 006–008 and warn against
  `psql -1` for concurrent indexes.

## [1.6.1] - 2026-11-24

### Fixed

- **MX delivery regression from 1.6.0**: the new email INSERT reused the
  recipient placeholder for the `domain`/`domain_rev` expressions without a
  cast. PostgreSQL rejected every message with
  `inconsistent types deduced for parameter $4`, so mail was accepted over SMTP
  but not stored. The placeholder is now explicitly `text`; delivery and the
  new domain columns were verified live.
- **Migration 007 cold counts**: it now runs `VACUUM (ANALYZE)` after creating
  the prefix indexes. Without visibility-map bits PostgreSQL may choose a
  sequential scan for the first wildcard count even though the index is usable.

## [1.6.0] - 2026-11-24

### Performance - P1 safe batch (no quota or domain-policy changes)

- **Fast domain counters**: `addresses`/`emails` now store the concrete
  `domain` and its reverse (`domain_rev`), with btree/prefix indexes
  (migration 007). Exact counts use `domain =`, wildcard counts use a
  `domain_rev LIKE 'suffix.%'` prefix scan instead of `ILIKE '%.base'` scans.
  Existing rows are backfilled; the admin API shapes are unchanged.
- **Batched daily counters**: API counters are accumulated in memory and
  flushed every `STATS_BATCH_SECONDS` (default 5) in one upsert; the MX batches
  `stats_daily` writes the same way and flushes on shutdown. `TESTING=1` and
  `STATS_BATCH_SECONDS=0` keep the old immediate behaviour.
- **Batched cleanup**: expired addresses are deleted in `CLEANUP_BATCH_SIZE`
  chunks (default 5000) instead of one large DELETE; migration 008 tunes
  autovacuum for the high-churn tables.
- **Incremental mailbox polling**: `GET /{token}/emails` accepts `since=<ISO>`;
  the home/mailbox pages merge only new messages during silent refreshes.
  Full loads and search keep the existing behaviour.
- **Slow request logging**: requests over 1 second are logged with the route
  template (mailbox tokens are never written to the log).

No changes to rate limits, quota settings, domain enable/private rules, or API
token scopes.

Tests: 270 backend tests, full Go suite, static frontend build.

## [1.5.3] - 2026-11-23

### Performance - P0 items from the wildcard/creation review

- **Connection budget guard**: the API refuses to start when
  `2*pool_size + max_overflow + 20` exceeds PostgreSQL's `max_connections`
  (MX uses the same pool_size). The admin config endpoint caps the budget at
  70. The live 20/80 setting allowed 120 connections on a 100-connection
  database and produced `FATAL: sorry, too many clients already`.
- **Login no longer runs wildcard counts**: new `GET /admin/ping` is used for
  the panel login. Domain counts are loaded from the separate
  `GET /admin/domains/counts` endpoint after the page renders; the domain page
  no longer calls the list twice or runs MX lookups for every domain on mount.
- **Email lists fetch summary columns only** (`load_only`), avoiding
  raw_message/body detoasting on every 15-second poll (about 30x less work per
  request on the live data).
- **Creation path**: no `db.refresh()`, random usernames no longer do a
  pre-INSERT SELECT (unique violation retries), and the daily counter is
  written in a background task after the response.
- **Index cleanup**: dropped duplicate non-unique indexes on
  `addresses.token`/`addresses.email` (unique indexes remain) and the unused
  `email_recipients.is_read` index; migration `006_drop_redundant_indexes.sql`.
- **Polling**: home/mailbox auto-refresh skips ticks while the tab is hidden.

Tests: 269 backend tests, full Go suite, static frontend build.

## [1.5.2] - 2026-11-18

### Fixed

- `POST /api/v1/api/temp-addresses` no longer requires an API key on public
  domains. The token is optional there and required only for private domains;
  when supplied it is still validated against the `temp.create` scope.
  `POST /api/v1/addresses` already behaved this way.

### Changed

- All 16 languages now contain the full API-token page, private-domain labels
  and global-key wording; those screens no longer fall back to English.
- The i18n checker understands `DeepPartial` dictionaries again and skips
  by-design identical technical strings.

### Deployment

- The frontend is built locally (`npm run build`) and shipped as a prebuilt
  static bundle; servers use `Dockerfile.runtime` through
  `docker-compose.prebuilt.yml`, so no Next.js build runs on the VPS. The API
  image is still built on the server (cached, ~40 s) because Docker is not
  available on the build workstation.

Tests: 266 backend tests, full Go suite, static frontend build, i18n check.

## [1.5.1] - 2026-11-18

### Changed - the integration key is now the global API key

- `integration.api_key` is accepted as `Authorization: Bearer` and `X-API-Key`
  on every `/api/v1/admin/*` endpoint, so it has the same full access as
  `admin.token` (settings, domains, cleanup, TLS, ...) in addition to creating
  temporary and permanent mailboxes. It can also be used to sign in to the admin
  panel.
- Scoped project tokens (`api_tokens`) remain **creation-only**. They are
  rejected by every admin endpoint on both headers.
- UI and documentation labels updated: "Integration API Key" → "Global API Key"
  (全局 API Key).

Tests: 263 backend tests (including global-key admin access and project-token
admin rejection), full Go suite, static frontend build.

## [1.5.0] - 2026-11-18

### Added - per-project API tokens and private domains

- **Multiple scoped API tokens** (admin panel → API Tokens). Each token belongs to
  one project and allows only `temp.create` and/or `permanent.create`. Tokens are
  stored as SHA-256 hashes, shown once on creation, and can be disabled or
  deleted individually; changes take effect on the next request.
- **Token-authenticated temporary creation**: `POST /api/v1/api/temp-addresses`
  (`X-API-Key`, `temp.create`). `POST /api/v1/addresses` also accepts
  `X-API-Key` and requires it on private domains.
- **Permanent creation tokens**: `POST /api/v1/api/addresses` now accepts any
  token with `permanent.create`. The legacy `integration.api_key` still works
  with both scopes and is shown as the legacy integration key.
- **Private domains**: toggle 私密/公开 in Domain Management. Private domains
  are excluded from the public `GET /api/v1/domains` list; temporary and
  permanent creation require a token with the matching scope. Enabled/disabled
  and private are independent.
- New admin endpoints: `GET/POST /api/v1/admin/tokens` and
  `PATCH/DELETE /api/v1/admin/tokens/{id}`.
- Migration `005_api_tokens.sql` (also in `db/init/schema.sql`).

### Changed

- The admin config page still manages the legacy integration key; new projects
  should use the API Tokens page.
- The built-in API documentation includes the new temporary endpoint and token
  management endpoints.
- Extra i18n dictionaries use a deep-partial type, so a newly added English key
  falls back to English in languages that have not translated it yet.

Tests: 258 backend tests, full Go suite, and the static frontend export build.

## [1.4.1] - 2026-11-17

### Security - fixes from the project audit

- **Example placeholder credentials are no longer trusted.** With
  `setup.initialized: true`, an admin token or integration key still containing
  `CHANGE_THIS...` stops the API at startup. While the setup wizard is pending,
  the placeholder admin token is ignored in memory (admin endpoints answer 503)
  and the integration key is disabled until the panel generates a real one.
- **`setup.key` is masked** in `GET /admin/config` and dropped from `config.yaml`
  once the wizard completes; startup clears it on instances initialized by older
  builds.
- **MX re-reads `config.yaml` at most once per 2 s** when an unknown recipient
  domain is rejected, so unauthenticated RCPT loops can no longer cause
  unbounded config file reads under a global lock.
- **Message-ID and attachment filenames are sanitized** before being written to
  the MX log (a decoded filename could contain CR/LF and forge log lines).
- `config.yaml.example`: the per-IP delivery cap now defaults to 300/hour
  (was 0 = unlimited) and the API docs default to off.
- `setup.sh` writes the self-signed private key as mode 640 (owned by the
  container uid 1000) instead of 644; the setup wizard now requires an
  operator-supplied admin token to be at least 16 characters.
- Release archives are now built with `core.autocrlf=false`, so shell scripts
  keep LF endings when packaged from a Windows checkout.

Tests: 242 Python (including startup credential-policy tests) and the full Go
suite (including a new throttle test).

## [1.4.0] - 2026-11-16

### Changed - the P1 items from the performance review

Measured before: `/admin/stats` took ~290 ms (and would grow with the mail
table), the wildcard domain counters were a 220 ms sequential scan, and the MX
did 3-6 uncached DNS lookups per message.

- **Dashboard tallies are cached for 30 s** (`STATS_CACHE_SECONDS`, 0 disables;
  the series in `/admin/stats/overview` still comes from the daily counters).
  Uptime/db status stay live. The admin login check now calls
  `/admin/domains` instead of `/admin/stats`. The per-entry counts on the
  domain page use the same cache: with a wildcard entry the pattern matches
  most of the table, so counting it per visit was a 780 ms full scan.
- **Trigram indexes** on `addresses.email` and `emails.to_address`
  (migration 004, also in `db/init/schema.sql`): the wildcard counters and the
  admin address/email search become index scans instead of sequential scans.
- **MX caches TXT answers** (SPF, DKIM selector, DMARC) for 10 minutes, failures
  for 30 s, capped at 4096 names: a burst of mail from one provider now does a
  handful of lookups instead of one per message, and a resolver hiccup cannot
  stall every delivery.
- **`countMIMEParts` walks the message once** instead of `bytes.Split`-ing it:
  per-line slice headers are gone, which also removes the newline-flood memory
  amplification found during the security review (10 MB of newlines used to
  allocate ~240 MB).

Tests: 236 Python (one new cache test) and new Go tests for the counter and the
cache.


### Changed - a first visit transfers about a third of what it did

Measured against the live site: the first load pulled ~480 KB (gzipped) over
HTTP/1.1 on a 1-2 Mbps uplink, and the single largest file was the translation
bundle - all sixteen languages in one 444 KB chunk.

- The dictionaries are split: English (the prerender/fallback language) and
  Simplified Chinese ship in the bundle, the other fourteen load on demand
  (~25-40 KB each, cached immutably afterwards). A non-English/Chinese visitor
  sees one short English frame the first time and then their language; the
  language switcher applies the same way.
- nginx now enables HTTP/2 (`http2 on`), so the ~13 first-load files are
  multiplexed over one connection instead of queuing six at a time, and gzip
  runs at level 6 with `gzip_vary` (level 1 was leaving ~15% on the table).
- Verified after deploying: ALPN negotiates h2 on both servers, first load is
  **215.7 KB including a 39 KB `nomodule` polyfill that modern browsers skip**
  (≈176 KB effective, down from ~480 KB), and switching zh-CN -> ja -> ru ->
  zh-CN on both `/` and `/api` renders the right language every time.

## [1.3.2] - 2026-11-16

### Fixed - some languages displayed another language's text

The translation helper scripts assigned text by block index, and two of them
were off by one (or used one value for the whole file), so several blocks
carried their neighbour's language:

- zh-CN showed Traditional Chinese for the API descriptions; ja showed Korean,
  es showed French, de showed Portuguese, ru showed Arabic, hi showed Italian,
  tr showed Indonesian and id showed Vietnamese.
- The dashboard's "busiest day" line was worse: every extra block inherited the
  first language of its file (Korean block in Japanese, Arabic block in
  Russian, Indonesian/Vietnamese in Turkish).
- A script-level audit now runs over all 536 keys: it flags Traditional
  characters in zh-CN (and vice versa), Hangul in Japanese, kana in Korean,
  Latin text in Arabic/Hindi/Russian, and identical long sentences in two
  languages. The remaining identical strings are genuine ("Certificado TLS" in
  es/pt, "Panel HTTPS: ..." in several languages).

## [1.3.1] - 2026-11-16

### Docs - the /api page explains wildcard domains

The wildcard feature worked but the built-in API reference did not mention it:
the create-address entries only said "domain (optional)".

- The create-address and create-permanent descriptions now explain that a
  wildcard entry appears as `*.example.com` in `GET /api/v1/domains` and that
  the request must carry the concrete sub-domain (`team.example.com`).
- The admin add-domain entry documents the `*.example.com` form, and the
  parameter placeholders show it too.
- All 16 languages updated.

## [1.3.0] - 2026-11-16

### Added - wildcard domains ("*.example.com")

Every configured domain was exact, so a mail operation that wanted per-team or
per-customer addresses had to add each sub-domain separately.

- A `domains` entry may now be a wildcard: `*.example.com` accepts any
  sub-domain at any depth (`team.example.com`, `a.b.example.com`). The base
  domain itself stays separate - add `example.com` too if it should work.
- Creating an address takes the concrete sub-domain
  (`POST /addresses {"domain": "team.example.com"}`); the user panel grows a
  sub-domain field (with a generated suggestion) when a wildcard is selected.
  With only wildcards configured, requests without a domain get a generated
  sub-domain instead of failing.
- The MX applies the same rule (DomainSet: exact names + wildcard suffixes), so
  mail for any sub-domain is accepted and stored. Lookalikes are still refused
  ("abc.example.com.evil.net" does not match) and the base does not match.
- Admin: wildcards can be added (single or batch - a leading `*.` is kept now),
  enabled/disabled, removed; the usage counts include the sub-domain addresses;
  the MX check probes a random sub-domain, because that is the name senders
  actually resolve.
- Disabling a wildcard stops new addresses under it while existing ones keep
  receiving, exactly like an exact domain.

DNS: a wildcard entry needs `*.example.com. IN MX 10 <mail host>.` - documented
in `config.yaml.example` and both deployment guides.

Tests: 25 new (235 total) plus Go DomainSet tests.


### Added - sanitized source packages for distribution

Handing someone the repository means handing them the deployment's own domains
and (if a local config ever slipped in) credentials. Each release now produces
a clean source package instead:

- `python release/build.py` builds `release/tempmail-server-<version>-src.tar.gz`
  and `.zip` with per-file SHA-256 checksums, from a clean checkout via
  `git archive` - so build artifacts, local configs and `.git` never enter the
  package.
- The tree is sanitized on the way out (production domains become
  `mail.example.com` / `example.com`) and then scanned: the build refuses to
  produce a package if a production domain, a public IP (third-party examples
  allowlisted), private key material or a credential-shaped assignment
  survives. `--dry-run` runs the same steps without writing anything.
- `release/README.md` documents the process, the allowlisted exceptions and how
  to verify the archive.

## [1.2.10] - 2026-10-14

### Changed - received and created are separate charts

One chart with two stacked bars shared a single scale, and the two series differ
by an order of magnitude: the creation bar was a sliver next to a busy day of
mail and effectively unreadable.

- The activity card is now two charts, each with its own scale, legend and
  busiest-day line: "mail received" (received, of which to permanent mailboxes)
  and "addresses created" (temporary, permanent). Both keep the pointer
  tracking, column highlight and the tooltip with all four numbers.
- The tooltip now stays inside the chart area instead of floating up over the
  KPI cards, and the busiest-day line no longer carries a unit that was wrong
  on the created chart.
- 4 new strings in all 16 languages.

## [1.2.9] - 2026-10-14

### Fixed - the activity chart now really shows its numbers on hover

The bars carried a native `title` tooltip, which only appeared when the pointer
was over the bar itself - a few pixels tall for a quiet day, and absent
entirely for a day with no activity, so most of the chart was not hoverable.

- The whole chart area now tracks the pointer and resolves it to the nearest
  day (or bucket), highlights that column and shows a real tooltip with the
  day's numbers: received, of which to permanent mailboxes, created and what
  cleanup removed. Zero-activity days read as zeros instead of being dead
  space. Tooltip strings added in all 16 languages.

## [1.2.8] - 2026-10-14

### Added - windowed statistics that survive cleanup

The dashboard could only show what still existed: cleanup deletes addresses and
emails, so "how many were created or received last month" had no answer, and
the 24-hour figure silently dropped off a cliff at the retention boundary.

- New `stats_daily` table (migration `003_stats_daily.sql`, also in
  `db/init/schema.sql`) holding per-day counters: addresses and permanent
  mailboxes created, emails received, deliveries to permanent mailboxes,
  bytes, addresses deleted by cleanup, emails purged.
- Counters are written as the events happen: the MX increments on delivery
  (and when the per-address limit purges mail), the API on address/mailbox
  creation and on every cleanup pass. Counter writes are best effort - a
  failure loses one increment and never affects the mail or the request.
- `GET /api/v1/admin/stats/overview?window=1d|7d|30d|365d|all` returns window
  totals, per-day (or weekly/monthly for long windows) series, averages, the
  busiest day, and the live counts (addresses, permanent mailboxes, stored
  mail, unread, storage, uptime, domains with their enabled state).
- The dashboard is rewritten around it: a window selector, six KPI cards
  (created with temporary/permanent split, received with permanent split,
  permanent mailboxes, mail to permanent boxes, cleaned up, daily averages),
  a daily activity chart, and the previous 24-hour/storage/uptime figures kept
  in a "current state" card. `GET /admin/stats` is unchanged for compatibility.
- The migration backfills today's counters from the rows that still exist;
  history is complete from this version on.

Tests: 18 new cases (210 total).
Version 1.2.8.

## [1.2.7] - 2026-10-14

### Fixed - the panel now says that changing TLS needs an MX restart

The MX reads its TLS configuration once at startup (the certificate itself is
reloaded per handshake, but turning STARTTLS on or off is not applied by the
config reload - it is logged as "restart the mx container to apply it").

Toggling `tls.enabled` in the panel therefore took effect in the file while the
running MX kept serving plaintext, with nothing in the UI to say so. Steam's
delivery servers connected, got through MAIL FROM and then quit without ever
sending a recipient - consistent with a sender that requires TLS - and the MX
that had this state was reachable only through its container log.

- `tls.enabled` is now in `RESTART_REQUIRED_KEYS`, so saving it makes the panel
  report that a restart is required.

## [1.2.6] - 2026-10-13

### Added - domains can be disabled without cutting off their users

A domain used to be either configured or gone. Retiring one therefore meant
deleting it, which also stopped mail for the addresses already living on it.

- `config.yaml` gains `disabled_domains: []`, and the admin panel's domain page
  has a state column with enable/disable actions
  (`PATCH /api/v1/admin/domains/{domain}`).
- Disabling blocks only *creation*: the temporary, permanent and API-key
  endpoints reject new addresses on that domain (403), while existing
  addresses keep receiving and keep their mailboxes readable until they expire
  on their own.
- The MX is untouched by design: it still accepts mail for the domain, which is
  what keeps existing addresses alive.
- Disabled domains disappear from the public `GET /api/v1/domains` list, so the
  user panel never offers one it would then reject; a request without a domain
  falls back to the first enabled one, and with every domain disabled the API
  answers 503 with a clear message.
- Adding, bulk-importing or re-adding a domain always lands it enabled, and
  removing one drops it from the disabled list.

Tests: 19 new cases (192 total).

## [1.2.5] - 2026-10-13

### Fixed - the domain check works from networks where dns.google is blocked

The MX check behind the panel's domain page queried dns.google over HTTPS,
which is unreachable from mainland China: every row showed a
`HTTPSConnectionPool(...)` failure and an import reported no DNS result at all.

- The lookup now goes through the container's own resolver first (dnspython,
  so it uses the host's DNS configuration and works wherever the host does),
  falling back to DNS-over-HTTPS with the domestic endpoints first
  (dns.alidns.com, doh.pub, then dns.google).
- Failures report one short line instead of a requests traceback, the full
  detail goes to the log, and the answer carries `source` so an operator can
  see which path resolved it.
- A null MX (RFC 7505, "example.com MX 0 .") is reported as "no records"
  rather than a record with an empty name.

### Fixed - a missing translation key on the bulk-import button

The panel asked for `admin.bulkImporting` while the dictionaries defined
`bulkImportImporting`, so the button showed the raw key while an import ran.
Renamed in all 16 languages.

### Changed - the web image no longer accumulates stale bundles

`web/out` was extracted over the previous export, so chunks from older builds
stayed in the image (and in the grep used to verify a deploy). The export
directory is removed before extraction now.

## [1.2.4] - 2026-10-13

### Added - bulk domain import

Adding a domain one field at a time does not scale when a deployment serves a
dozen of them, so the admin panel's domain page now takes a list, one domain
per line:

- `POST /api/v1/admin/domains/batch` validates the whole list first and writes
  it in a single config update, so a typo half way down cannot leave the file
  half-applied. Already-configured domains, malformed lines and entries beyond
  the 100-domain cap are reported back (`skipped` / `invalid` / `limited`)
  instead of failing the request.
- Pasted input is normalised: `https://` prefixes, paths, `user@domain`,
  `*.example.com`, a trailing dot, comma/space separated lists and `#` comment
  lines all work.
- MX records of the new domains are checked in parallel (off by default in the
  API, on by default in the panel) and the panel reports how many of them do
  not point here yet - the failure mode where mail silently never arrives.

### Changed - the build no longer needs Docker Hub, a fast apt mirror or much disk

- Certificates: unchanged when they are valid; a self-signed one no longer
  keeps the panel behind a browser warning (see 1.2.3).

## [1.2.3] - 2026-10-13

### Fixed - a fresh instance is no longer locked behind a certificate warning

The site redirected HTTP to HTTPS whenever a certificate file existed, and the
installer's own self-signed certificate counts as one. Every visitor - the setup
wizard and the admin panel included - therefore landed on a browser certificate
interstitial before a real certificate had ever been issued, and HSTS was sent
at the same time, pinning that certificate for a year.

- The api now inspects the certificate (`openssl x509 ... -subject -issuer`,
  falling back to CPython's decoder) and publishes `TLS_SELF_SIGNED` into the
  generated `web-config.env`.
- nginx forces HTTPS and sends HSTS only for a certificate browsers actually
  trust. A self-signed certificate, the bundled placeholder or an unreadable
  file leaves plain HTTP working, so the pages that issue a real certificate
  stay reachable.
- The api watches the certificate file and republishes `web-config.env` when it
  changes (issuance, renewal), and the web container regenerates its config on
  both the certificate and that file, so HTTPS enforcement and HSTS switch on
  automatically about 20 seconds after a real certificate lands - no restart.
  The nginx entrypoint also moves the placeholder out of the way by itself:
  it re-resolves the certificate on every regeneration instead of only at boot.
- A certificate the non-root api user cannot read (a hand-installed one in a
  directory it cannot traverse) now logs a warning naming the fix instead of
  silently serving plain HTTP.

### Changed - builds on small and network-restricted hosts

- `api/Dockerfile`: the runtime user is created before the application is
  copied in and `COPY --chown` is used, so the old `chown -R /app` layer - a
  full second copy of site-packages that needed that much free scratch space -
  is gone.
- `APT_MIRROR` build arg (wired to `.env`, alongside the existing `GOPROXY`
  and `PIP_INDEX_URL`) rewrites the Debian sources in the api image; a
  mainland-China host spent 30+ minutes on the single apt step without it.
- `docs/deployment.md`: how to rebuild on a host with very little free disk by
  building elsewhere and piping `docker save | docker load` over ssh.

### Changed - the UI no longer shows the production host

- The setup wizard's IP example and the admin config form's hostname example
  used the live deployment's own address and domain. Every language now shows
  an RFC 5737 documentation address (`203.0.113.10`) and `mail.example.com`.
- Both web Dockerfiles no longer run `apk add openssl` to create a fallback
  certificate: a placeholder certificate (CN=localhost, 10 years) ships in the
  image, which also removes a slow package download on restricted networks.

## [1.2.2] - 2026-10-13

### Changed - a fresh instance may start without domains

A brand-new deployment has no domains until the first-run wizard (or the admin
panel) adds them, and both the MX and the API used to treat an empty domain list
as a fatal configuration error:

- **MX**: `domains: []` no longer refuses to start. It logs a warning and
  refuses every recipient until a domain is configured, then picks the new
  domain up on the next message (v1.2.0's immediate reload) - verified: a
  recipient on a domain added through the wizard is accepted (HTTP-equivalent
  `550 5.1.1 mailbox unavailable`, i.e. the domain is known) within seconds.
- **API**: `reload_settings()` logs a warning instead of raising, so config
  writes are possible before the first domain exists.
- The setup wizard no longer advertises `setup_key_required` once the instance
  is initialized.

## [1.2.1] - 2026-09-28

### Changed - deployment on networks without direct access to Docker Hub / Go / PyPI

- **Prebuilt frontend flow is now a supported option**:
  `docker-compose.prebuilt.yml` builds the web image from an already-exported
  `web/out/` via `web/Dockerfile.runtime`, so the server never runs `npm ci` +
  `next build` (~1 GB of scratch space, and it needs a Node toolchain). Use:
  `docker compose -f docker-compose.yml -f docker-compose.prebuilt.yml up -d --build`.
  `web/.dockerignore` no longer excludes `out/` (2 MB) so the override can see it.
- **Build-time mirrors are configurable**: `api/Dockerfile` takes a
  `PIP_INDEX_URL` build arg and `mx/Dockerfile` a `GOPROXY` one, both wired to
  `.env` (`PIP_INDEX_URL`, `GOPROXY`). On a mainland-China host:
  `GOPROXY=https://goproxy.cn,direct` and
  `PIP_INDEX_URL=https://mirrors.aliyun.com/pypi/simple/` - without them the
  builds fail on `proxy.golang.org`/`pypi.org` timeouts.
- `.env.example` documents both, and `docs/deployment.md` covers the prebuilt
  path.

Everything is opt-in: defaults keep the previous behaviour, so existing
deployments are unaffected.

## [1.2.0] - 2026-09-25

### Fixed - adding a domain could silently lose mail

- **The MX now accepts a domain added seconds ago.** When a recipient domain is
  unknown, the MX re-reads `config.yaml` before answering instead of replying
  `550 5.7.1 relay access denied` from a stale in-memory snapshot. A domain added
  in the panel is therefore live for the very next message; previously mail that
  arrived inside the reload interval was rejected **permanently** (the sender
  bounces it, so it is lost rather than retried).
- The periodic reload interval dropped from 15s to 5s, so removals (and other
  config edits) propagate faster too.

### Added - the domain flow now tells the operator what is wrong

- **MX record check**: `GET /api/v1/admin/domains/check?domain=...` looks the MX
  records up over DNS-over-HTTPS (no new dependency, `requests` was already
  there) and compares them with `server.hostname`.
- **`POST /api/v1/admin/domains` returns that check** in its response, and the
  admin panel shows the result per domain: green when MX points here, amber with
  the found/expected values when it does not, plus a "check again" action. A
  domain added without a correct MX record would otherwise receive nothing while
  looking perfectly configured - exactly the confusing case an operator hits
  when adding a domain by hand.
- 7 new UI strings in all 16 languages; 3 new tests (147 backend tests).

## [1.1.9] - 2026-09-23

### Changed

- **`server.max_messages_per_hour_per_ip: 0` now really means "no limit".**
  Previously a 0 in the config fell back to the 300/hour default (the getter
  could not tell "unset" from "zero"), so an operator could not switch the guard
  off. The key is now optional: absent -> 300 (defensive default), present and
  0/negative -> unlimited. `server.max_mime_parts` follows the same rule.
- The MX logs the effective values at startup
  (`Per-IP message limit: 300/hour` or `unlimited`) so the setting is verifiable
  from `docker compose logs mx`.

### Why

A large sender pool (AWS SES, used by Twitch: 55 source IPs in 54.240.26.0/24)
delivering ~17k mails/hour saturates a per-IP cap: each IP reached 300 in the
hour and the overflow was rejected with "per-IP message rate limit exceeded"
(1500 rejections observed). The guard is advisory infrastructure, not a spam
filter - DKIM/SPF/DMARC results are still recorded only and never cause a
rejection.

## [1.1.8] - 2026-09-23

### Fixed

- **Service hang caused by database connection-pool exhaustion.** The pool was
  small (5 + 10 overflow) and saturation left the API unable to serve requests:
  creations timed out and `pg_stat_activity` showed the pooled sessions held
  while requests could not proceed. Recovery only needed the pool to be freed,
  so the surrounding safeguards are now in place:

  - **capacity raised to 100** (`pool_size: 20` kept warm + `max_overflow: 80`),
    and Postgres `max_connections` raised to 200 so 100 API connections plus the
    MX's pool actually fit.
  - **Postgres reaps leaked transactions**: `idle_in_transaction_session_timeout
    = 60s` (plus TCP keepalives), so a transaction left open by a hung request
    can never hold a slot forever again.
  - **Fail fast instead of queuing**: `pool_timeout` 30s -> 10s, and
    `pool_reset_on_return: rollback` is now explicit.
  - **Pool watchdog**: a background thread warns (and dumps every thread stack)
    once 80% of the pool is in use, and logs when it recovers.
  - **Stack dumps on demand**: `FAULTHANDLER_SECONDS` (default 120 in compose)
    makes Python print all thread stacks to the container log periodically, so a
    future hang can be diagnosed from `docker compose logs api` instead of
    guesswork.

### Verified

- After the change: 30 concurrent mailbox reads and repeated creations all
  succeed; pooled sessions return to zero checked out; the idle-in-transaction
  count observed during traffic consists of sub-second, in-request states.
- End-to-end re-check: permanent mailbox creation, token login, inbox read,
  temporary address creation, admin stats and the permanent-address page all
  work.

## [1.1.7] - 2026-09-23

### Changed

- **Temporary address creation: 50 per minute per IP** (was 30, originally 10).
- **API-key authenticated permanent-mailbox creation is no longer rate limited
  by default** (`rate_limits.api_create_per_minute: 0`). The key is the
  credential and total growth is bounded by `tempmail.max_permanent_addresses`;
  set a positive value to re-enable a limit, or 0 to disable it again.
- The nginx edge limit is bypassed for that path too (`/api/v1/api/` gets its
  own location without `limit_req`), otherwise the 120/min edge bucket would
  still cap API-key creation.
- Docs, config example and the admin panel hint reflect both values; 4 new tests
  pin the defaults (144 total).

## [1.1.6] - 2026-09-23

### Changed

- **Rate limits are now configurable and less strict for creation.** The old
  fixed values (10 address creations/min, 5 permanent mailbox creations/min per
  IP) were easy to hit in normal use - especially behind a shared NAT, or when
  the operator tests alongside automation on the same public IP. New defaults:
  30/min for temporary addresses, 20/min for permanent mailboxes, 60/min for the
  API-key route, 120/min for the admin API and 300/min for mailbox reads.
- All limits live in `config.yaml` under `rate_limits:` (0 disables one) and are
  editable in the admin panel (**System config -> Rate limits**) with immediate
  effect - the limiter reads the value on every request, no restart needed.
- The temp-mailbox and permanent-mailbox pages now explain a 429 clearly
  ("the limit is per IP address, please wait about a minute") instead of showing
  a generic failure, in all 16 languages.

## [1.1.5] - 2026-09-23

### Added

- **Dedicated permanent-address management page in the admin panel**
  (`/admin/mailboxes`, nav entry "永久地址"): overview cards (mailbox count,
  emails and unread count, storage, retention window with a "run cleanup now"
  button), a creation form that returns the access token once, and a list with
  per-mailbox email count, unread count, storage, creation and last-delivery
  time plus search and paging.
- Per-mailbox actions: **purge emails** (keep the address) and **delete
  mailbox** (address and all emails, with confirmation).
- Five new admin endpoints backing the page: `GET/POST
  /api/v1/admin/permanent-addresses`, `GET .../stats`,
  `POST .../{id}/purge-emails`, `POST .../run-retention` - all authenticated and
  documented on the `/api` docs page (which now covers 37 endpoints).
- Localized page and API descriptions in all 16 languages.

### Fixed

- The new permanent-address list applied its filters only to the count query,
  so the page body listed every address; caught by the new tests.
- Tests: 10 new cases for the management endpoints (136 total).

## [1.1.4] - 2026-09-22

### Fixed

- **React hydration error #418 ("hydration failed because the server rendered
  text didn't match the client")** on every page for non-English visitors: the
  statically exported HTML is built with the default language (the build cannot
  read localStorage), while the client rendered the stored language on its very
  first pass, so every translated string mismatched. The provider now renders
  the default language first and applies the stored one in a layout effect,
  which runs after hydration but **before the browser paints** - the mismatch is
  gone and the chosen language still appears without an English flash.
- Time-dependent text (the "last refreshed HH:MM:SS" line on the permanent
  mailbox page) is no longer part of the prerendered HTML, which was a second
  hydration mismatch source.
- Home page search now searches on Enter, matching the permanent mailbox page
  (previously it waited for the next 15 s auto-refresh).

### Verified

Full functional sweep against the live deployment: temp mailbox (create, copy,
inbox, search hit/miss, reader with HTML/plain toggle, DKIM/SPF/DMARC badges,
delete, new-address dialog), permanent mailbox (create, token panel, show/hide
token, inbox, reader, logout, token login, invalid token rejected), admin panel
(dashboard, emails, addresses with permanent badge, domains, config with masked
secrets, cleanup overview + manual run), API docs page (all 32 endpoints listed,
one-click test returning HTTP 200), 16-language switching incl. RTL Arabic,
theme toggle, MX delivery to both mailbox types, and the public/admin API
surface.

## [1.1.3] - 2026-09-21

### Fixed

- **"Application error: a client-side exception" on the first visit to a page,
  gone after a refresh.** The static HTML was served without any `Cache-Control`,
  so browsers cached it heuristically; every rebuild renames the JS chunk files,
  and the cached HTML then referenced chunks that no longer exist. Filenames are
  now served with an explicit policy:
  - documents (`/`, `/mailbox`, ...): `Cache-Control: no-cache` (revalidate every
    load, 304 when unchanged)
  - `/_next/static/*` (content-hashed): `public, max-age=31536000, immutable`
  - `/admin` and `/api/*` responses: `no-store`
- Security headers moved into a shared include (`/etc/nginx/security-headers.conf`)
  because nginx drops inherited `add_header` directives in any location that
  defines its own - the new cache headers would otherwise have silently removed
  HSTS/CSP/X-Frame-Options from those locations. Verified 5/5 headers on `/`,
  `/admin` and `/api/*`.

## [1.1.2] - 2026-09-21

Second audit pass: closes the items that were still open after 1.1.1. Everything
below was verified on a live deployment.

### Security

- **The web container no longer holds `config.yaml`** (and therefore no database
  password or admin token): the API publishes just `WEB_HOSTNAME`, `ALLOW_IP`,
  `TLS_ENABLED` and `DOCS_ENABLED` into a shared volume that nginx reads.
- **Mailbox tokens are gone from nginx error logs too**: per-request error lines
  ("connect() failed ... /api/v1/<token>/...") used to leak the token even
  though access logs were redacted; the error log now records critical events only.
- **`web.allow_ip_access: false` without `web.hostname` is rejected** instead of
  silently serving every host (fail-open) while the panel claimed otherwise.
- **Public permanent-mailbox creation can be capped** with
  `tempmail.max_permanent_addresses` (0 = unlimited), limiting how far the
  unauthenticated endpoint can grow the database.
- **MX abuse limits**: `server.max_connections` (default 200) caps concurrent
  SMTP sessions, `server.max_messages_per_hour_per_ip` (default 300) caps mail
  floods from one address, and `server.max_mime_parts` (default 100) bounds
  parser work for messages built from thousands of tiny parts.
- **Placeholder database password is refused at startup** by both the API and
  the MX instead of running with a publicly known credential.
- The admin panel is excluded from search engines (`robots.txt` plus an
  `X-Robots-Tag: noindex` and `Cache-Control: no-store` on `/admin`).

### Fixed

- Deleting a mailbox's copy of a message can no longer remove another mailbox's
  copy through the MX per-address quota (recipient-level delete, orphan cleanup
  afterwards).
- MIME fields longer than their database columns (or containing NUL/invalid
  UTF-8) used to make the whole INSERT fail, bouncing legitimate mail with a
  permanent 554; they are now sanitized and truncated on a rune boundary.
- A transient 404 no longer discards the user's temporary address: the page
  confirms with `/info` before rotating, so mail is not lost to a proxy hiccup.
- Config writes are serialized, keep a `config.yaml.bak`, and the API falls back
  to it if the file is unreadable, so a crash mid-write cannot brick startup.
- Changes to CORS, the DB pool size and the max message size are reported as
  `restart_required` and surfaced in the panel (they are read at startup only).
- `cleanup_interval_hours` is re-read every round, so the panel value applies
  without a restart; username length bounds come from the config.
- TLS status uses the `openssl` CLI first and still degrades gracefully.
- Container base images are pinned (`alpine:3.21`, `certbot/certbot:v5.8.0`);
  web and certbot now have healthchecks; `setup.sh` validates domains,
  hostnames and numeric answers before writing YAML, and its weekly maintenance
  cron only prunes dangling images (no longer touching other projects).

### Testing

- 15 new tests (126 total) cover the mailbox cap, safe CORS defaults, rate-limit
  eviction, non-ASCII and quote-containing attachment filenames, the
  restart-required signal, the IP-access guard, config backup/recovery and
  configurable username bounds.

## [1.1.1] - 2026-09-21

Security and completeness release: fixes every issue raised by a full
project-wide audit (backend, SMTP server, frontend, deployment, documentation).

### Security

- **Integration API key is no longer exposed**: `GET /api/v1/admin/config` masks
  every secret-looking key (token/api_key/secret/password) instead of only the
  database password and admin token, and the admin panel redacts secret fields a
  second time before rendering the raw config.
- **HTTPS is enforced** when TLS is enabled (HTTP requests are 301-redirected,
  Let's Encrypt challenge paths excluded) and the generated nginx config now sets
  HSTS, `X-Frame-Options: DENY`, a CSP, `Referrer-Policy` and
  `X-Content-Type-Options: nosniff`, plus `server_tokens off`.
- **Mailbox tokens no longer reach the logs**: nginx logs a redacted request URI
  (`/api/v1/<token>/...`) and the API container runs uvicorn with `--no-access-log`.
- **First-run takeover closed**: while an instance is uninitialized the setup
  wizard additionally requires a one-time setup key that the server prints at
  startup (`docker compose logs api | grep 'Setup key'`).
- **Certificate job injection fixed**: hostnames are validated against a strict
  DNS pattern and passed to certbot as separate arguments instead of being
  word-split into the command line; the certbot job directory is no longer
  world-writable.
- **File permissions**: `config.yaml` 640 (never 666), `.env` 600, `certs/` 750,
  TLS private keys 640; `certs/` and `generated_dns.txt` are now gitignored, and
  the previously committed `api/.coverage` was removed.
- **SMTP hardening**: DKIM verification is capped (`MaxVerifications`) and every
  DNS lookup runs under a timeout, so one message can no longer spawn unbounded
  goroutines and lookups; duplicate `RCPT TO` addresses are stored once; mail to
  an expired address is rejected; permanent/transient failures now return correct
  5xx/4xx SMTP codes instead of misleading replies.
- **Rate limiting**: the in-memory limiter now evicts stale keys, read endpoints
  (`/{token}/*`) are limited too, and nginx adds edge limits for `/api/`,
  `/api/v1/setup/` and `/api/v1/admin/`.
- **Safer defaults**: CORS defaults to no origins and `allow_credentials: false`
  (a wildcard combined with credentials is refused); the public health endpoint
  no longer lists configured domains; addresses are only generated with a CSPRNG.
- **Containers**: two networks split the frontend from the database, `api` and
  `mx` run read-only with `cap_drop: ALL` and `no-new-privileges`, and every
  service has memory/pid limits. The web container mounts `certs/` read-only and
  keeps its self-signed placeholder inside the image.
- **Attachment downloads**: filenames are emitted per RFC 6266 (non-ASCII names
  used to return HTTP 500, a quote could break the header), the MIME type is only
  honoured for render-inert types, and `nosniff` is always sent.

### Fixed

- Deleting an email removed the shared message row for every recipient; it now
  deletes only that mailbox's copy and drops the message once unreferenced
  (same for the permanent-mailbox retention cleanup and the MX per-address
  quota).
- `db/migrations/002_permanent_addresses.sql` now also creates the
  `addresses_type_check` constraint, so an upgraded database matches a fresh
  install; the two migration files no longer share the number `001`.
- Health check in `api/Dockerfile` probed a non-existent path.
- `setup.sh` reported the Let's Encrypt failure branch as dead code under `set -e`
  and left certificates without a renewal job - both fixed (renewal cron is
  installed, certificate files are republished after renewal).
- Version numbers in `package.json`/`main.py` were still 1.0.0 while tags were at
  v1.1.0.

### Documentation

- All 16 READMEs document permanent mailboxes, the integration API key, the
  retention setting, database migrations and backup/restore.
- The `/api` docs page covers all 32 endpoints (was 22) and can send the
  `X-API-Key` header; `server.docs_enabled: false` now really disables
  `/docs`, `/redoc` and `/openapi.json` at the edge.
- `docs/security.md`, `docs/api-server.md`, `docs/mx-server.md` and
  `docs/deployment*.md` were corrected where they contradicted the code.
- The privacy page mentions permanent mailboxes; the panel's remaining hardcoded
  Chinese/English strings (error messages, relative times, uptime) are localized.

### Testing

- 21 new backend tests cover the admin API, the integration key, the setup
  wizard, the permanent-mailbox lifecycle and shared-message deletion (111 total).

## [1.1.0] - 2026-09-21

### Added

- **Permanent mailboxes**: addresses kept forever, emails removed after
  `tempmail.permanent_email_retention_days` (default 30 days).
  - `/mailbox` page: create by username, save the access token, sign in with it;
    inbox/reader layout identical to the temporary mailbox.
  - `POST /api/v1/permanent-addresses` (public, rate limited) and
    `POST /api/v1/api/addresses` (requires `X-API-Key`).
  - Admin panel card to view/regenerate the integration API key.
- **Disk auto-cleanup**: container log rotation (10 MB x 3), journald capped at
  200 MB, weekly Docker prune, monthly apt autoclean - documented in every README.

### Fixed

- Admin address list returned 500 when a permanent mailbox was present.
- Active-address statistics excluded permanent mailboxes.
- Wrong admin token reported "session expired" instead of an invalid-token error.

## [1.0.0] - 2026-09-05

First stable release: tempmail-server + mailbucket integrated with a multilingual
admin panel, setup wizard, TLS automation, access control and security hardening.
