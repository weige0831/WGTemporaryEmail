# WGTemporaryEmail

A privacy-first, self-hosted disposable temporary email service.

**Live demo: [https://mail.minecraft.fashion](https://mail.minecraft.fashion/)** · API reference: [https://mail.minecraft.fashion/api](https://mail.minecraft.fashion/api) · Admin panel: `https://mail.minecraft.fashion/admin`

WGTemporaryEmail is integrated from two excellent open source projects and extended into a complete, production-ready package:

| Source project | Role | Extensions in this project |
|---|---|---|
| [Lm36/tempmail-server](https://github.com/Lm36/tempmail-server) | Backend (FastAPI API + Go MX server + PostgreSQL) | Admin API (`/api/v1/admin/*`), first-run setup wizard, config hot-reload, permanent and short-domain mailboxes, API tokens, wildcard and private domains, rate limits with CPU-driven admission, maintenance mode, storage cap with auto-cleanup, security hardening |
| [Lm36/mailbucket](https://github.com/Lm36/mailbucket) | User frontend (Next.js 15) | Integrated into `web/`, same-origin API calls, static export served by nginx, admin panel `/admin` in 16 languages, first-run wizard `/setup`, XSS sanitization (DOMPurify), 16-language i18n |

All projects are MIT licensed; original copyright notices are preserved. Thanks to [Lm36](https://github.com/Lm36) for the great work.

## Features

- **RFC-compliant MX server** - receives mail from any provider on port 25
- **Temporary mailboxes** - an address without registration, custom usernames, inbox with attachments, raw email download, DKIM/SPF/DMARC badges, dark mode
- **Permanent mailboxes** - an address that stays; sign in with its token from any device
- **Short-domain mailbox pool** - up to half a million domains in one pool; a queue hands each new mailbox the least recently used one, and automatic MX checks switch broken domains off and on
- **Domains** - exact, wildcard (`*.example.com`) and private; disable a domain without cutting off its existing addresses; bulk import; MX record check
- **API and tokens** - scoped project tokens, a global API key, and a live API reference with one-click tests
- **Admin panel** (16 languages) - live and windowed statistics, host load, email/address/domain management, rate limits, hot config updates, manual cleanup
- **Rate limiting and load protection** - per-IP limits on their own page, CPU-driven admission and a multi-worker API keep the site responsive under load
- **First-run setup wizard** - configure domains, hostname, admin token and panel domain from the browser
- **Let's Encrypt automation** - one-click issuance from the admin panel, automatic renewal, MX and panel HTTPS share one certificate; renewed certs apply without restarting the MX
- **Storage control** - `max_storage_mb` cap, oldest emails are cleaned automatically; per-address email limit; the short-domain pool has a cap of its own
- **Access control** - bind a panel domain and block IP/other-domain access to the user site; admin panel & API always stay reachable
- **Maintenance mode** - one switch closes every page and API route for visitors with a notice in their language, while the admin panel and mail delivery stay up
- **Security** - rate limiting, XSS sanitization, SQL via ORM, constant-time token compare, non-root containers, mandatory DB password, no weak defaults
- **16 languages** - English, 简体中文, 繁體中文, 日本語, 한국어, Español, Français, Deutsch, Português, Русский, العربية (RTL), हिन्दी, Italiano, Türkçe, Bahasa Indonesia, Tiếng Việt

## Architecture

```
Internet
  │
  ├─ :25  ───────────────► mx     (Go SMTP, hot-reloads config.yaml every 5s)
  │
  └─ :80 / :443 ────────► web    (nginx: static frontend + reverse proxy)
       ├─ /                  user panel (mailbucket, 16 languages)
       ├─ /short             short-domain mailboxes
       ├─ /admin             admin panel (16 languages)
       ├─ /setup             first-run wizard
       ├─ /api/* ──────────► api    (FastAPI, internal network only)
       ├─ /docs, /openapi.json ──► api    (Swagger)
       └─ /.well-known/acme-challenge/  (served for the certbot sidecar)
            │
            └──► postgres (internal only)
```

- `api` and `postgres` are not published to the host; everything goes through nginx.
- `certbot` sidecar issues and renews certificates via HTTP-01 webroot; `web` hot-reloads nginx on cert/config changes.

## Deployment

### Requirements

- A domain with DNS access (MX record required to receive mail)
- A VPS with a public IP; ports **25** and **80** reachable (443 for panel HTTPS)
- Docker + Docker Compose, ~1 GB RAM (add swap on small VPS), a few GB of disk

### Option A: interactive setup script

```bash
git clone https://github.com/weige0831/WGTemporaryEmail.git
cd WGTemporaryEmail
./setup.sh
```

The script asks for your receive domains, mail hostname, web port, CORS origins, TLS options, then generates `config.yaml` (with a random admin token) and `.env`, prints the DNS records, and runs `docker compose up -d`.

### Option B: manual setup

```bash
git clone https://github.com/weige0831/WGTemporaryEmail.git
cd WGTemporaryEmail
cp config.yaml.example config.yaml
cp .env.example .env
# 1) edit config.yaml: domains, server.hostname, admin.token, database password
# 2) edit .env: DB_PASSWORD (mandatory), WEB_PORT (default 80)
mkdir -p certs
docker compose up -d --build
```

The first visit then opens the **setup wizard** at `/setup` (because `setup.initialized` is false by default in the example), where you fill the same values in the browser.

### DNS records

```
mail.your-domain.com.   IN  A    <server IP>      # mail hostname
your-domain.com.        IN  MX  10 mail.your-domain.com.
```

Also ask your VPS provider to set the reverse DNS (PTR) of the server IP to `mail.your-domain.com`.

### Enable TLS / panel HTTPS

1. Admin panel → System Configuration → **Panel access domain**: fill e.g. `mail.your-domain.com`, add its DNS A record to the server
2. **TLS Certificate (Let's Encrypt)** card → enter your email → **Issue / renew certificate** (the SAN cert covers both the mail hostname and the panel domain)
3. Toggle `tls.enabled` on. The panel then says that the MX container needs a restart to apply it; the certificate itself is picked up without one.
4. Panel HTTPS is served on 443 automatically; renewals are fully automatic

### Access control

Admin panel → Feature Toggles → **Allow accessing the user panel via IP / other domains**:
- ON (default): any host can reach the user panel
- OFF: non-official domains and IPs are redirected to the official panel domain; `/admin`, `/api/*`, `/docs` and the ACME challenge stay reachable from any address so you can never lock yourself out

### Behind a port forwarder (NAT, frp)

When ports 25, 80 and 443 reach the server through a port forwarder, every connection comes from the forwarder's address: the logs name one sender for all mail, and limits per IP (`max_messages_per_hour_per_ip`, `max_connections_per_ip`, the nginx buckets) count everyone as one client. If the forwarder can send the **PROXY protocol** header (frp: `transport.proxyProtocolVersion = "v1"`), set `PROXY_PROTOCOL=1` in `.env` and the `mx` and `web` containers take each client's own address from it. Set it only together with the forwarder: a connection without the header is closed. `server.max_connections_per_ip` (default 0 = off) is meant for exactly this case.

### Images in a mail

A mail is shown with its images from other servers left out, because loading one tells the sender that the mail was opened. The reader can show them for a single mail ("Show images" above it). To load them for every mail instead, set `REMOTE_IMAGES=true` in `.env` for the `web` container.

### Log & disk cleanup

- Mail data: expired addresses are removed automatically, and total storage is capped at `max_storage_mb` (1 GB by default) - oldest emails are cleaned first
- Container logs: every service rotates logs at 10 MB x 3 files (30 MB max per container)
- Build cache: `docker system prune` + `docker builder prune` run weekly (cron)
- apt cache: `apt-get autoclean` runs monthly (cron)
- journald is capped at 200 MB; `setup.sh` configures all of the above automatically

### Update

```bash
cd WGTemporaryEmail
git pull
# apply the database migrations in order (all of them is fine: each is idempotent;
# 006 and 007 use CONCURRENTLY / VACUUM, so do NOT use psql -1)
for f in db/migrations/*.sql; do
  docker compose exec -T postgres psql -U tempmail -d tempmail < "$f"
done
docker compose build
docker compose up -d --force-recreate
```

Migrations live in `db/migrations/`, are idempotent (safe to re-run) and only needed when upgrading an installation created before the matching feature; a fresh install gets the full schema from `db/init/schema.sql`. Two things to know:

- The API refuses to start if the 1.6 `domain`/`domain_rev` columns are missing (migration 007), instead of accepting mail that cannot be stored.
- The short-domain module needs migrations 009, 010, 011 and 012. Without them that module answers 503 and everything else keeps working; apply 010 before the 1.6.16 images, 011 before the 1.6.29 images and 012 before the 1.10.0 images, since the module's endpoints read the columns these add.

On a small VPS, build the frontend on your workstation (`cd web && npm run build`) and deploy `web/out` with the prebuilt override (`docker-compose.prebuilt.yml`); see [docs/deployment.md](docs/deployment.md#low-disk-deployments-prebuilt-frontend).

### Uninstall

```bash
docker compose down -v   # -v also deletes all mail data
```

## Domains

Domains are configured in `config.yaml` and managed on the admin panel's domain page (single add or bulk import, one per line).

- **Exact**: `your-domain.com` receives mail for `user@your-domain.com`.
- **Wildcard**: `*.example.com` receives mail for any sub-domain; an address is created on the concrete sub-domain. It needs its own MX record: `*.example.com. IN MX 10 <mail host>`.
- **Private**: a private domain is not listed by `GET /api/v1/domains`, and only a token with the matching scope can create addresses on it.
- **Disabled** (`disabled_domains`): stops the creation of new addresses; the ones that exist keep receiving mail, so a domain can be retired gradually.
- **MX check**: the panel looks up each domain's MX record through the server's own resolver and compares it with `server.hostname`, so a domain whose DNS is not set up yet is visible at a glance.

## Statistics, rate limits and load protection

- **Statistics**: the dashboard shows live numbers (active addresses, mail stored, mail of the last 24 hours) and windowed statistics for 1 day, 7 days, 30 days, a year or all time (`GET /api/v1/admin/stats/overview?window=7d`). The counters are written as events happen, so the figures survive cleanup.
- **Host load**: the dashboard shows the server's CPU and memory usage.
- **Rate limits**: six per-IP limits on their own page, `/admin/rate-limits` - address creation, permanent address creation, API creation, setup, admin and email read; 0 turns a limit off.
- **Load protection**: a background sampler reads the host CPU and adapts how many script requests the API admits (`adaptive.enabled`, `adaptive.start_cpu_percent`), so browsers keep getting answers when scripts are busy. The API runs two workers by default (`API_WORKERS`).

## Permanent mailboxes & integration API

Besides auto-expiring temporary addresses the service offers **permanent mailboxes**: the address is kept forever, while its emails are deleted after the retention period (`tempmail.permanent_email_retention_days`, default 30 days). The number of permanent mailboxes can be capped with `tempmail.max_permanent_addresses` (0 = unlimited).

- **Web**: `/mailbox` - pick a username, save the access token, then sign in with that token from any device. The inbox behaves like the temporary one (search, auto-refresh, HTML/plain, attachments, raw download).
- **API (authenticated)**: create a scoped token under admin panel -> **API Tokens** (`temp.create` / `permanent.create`) and send it as `X-API-Key`.
  - temporary: `POST /api/v1/api/temp-addresses`
  - permanent: `POST /api/v1/api/addresses` with body `{"username": "...", "domain": "..."}`
- **Global API key**: `integration.api_key` in config.yaml has full admin access (settings, domains, cleanup, ...) and can also create both mailbox types. Send it as `Authorization: Bearer` or `X-API-Key`. Project tokens are creation-only.
- Creating mailboxes on the website itself needs no key and is rate limited per IP.

### API creation switch

- `integration.allow_creation` (default true): turn it off to stop every API-key creation of temporary addresses.
- With the switch off the website keeps working: the bundled pages identify themselves, direct API calls do not. This keeps the site usable while scripts are kept out; it is not a security boundary.

## Short-domain mailboxes (短期域名邮箱)

A separate module for a pool of many domains (thousands). It is independent of the temporary and permanent mailboxes: its own tables, its own settings (`shortmail` in config.yaml, edited on its own page), and none of their endpoints list or serve it.

Every domain of the pool is a registrable domain of its own, with its suffix on the Public Suffix List (PSL). A mailbox here is therefore an address on an independent domain, not one more address on a domain that every user shares.

- An import is checked about a second after it lands, and the whole batch enters the pool together once checked.
- **Domains** are added under `/admin/short-domains` or with `POST /api/v1/short/domains` (body `{"domains": ["a.com", "b.com"]}`, up to 5,000 per request), using a token with the `short.domains.manage` scope. The pool holds up to 500,000 domains.
- **Categories**: `shortmail.categories` groups the domains by suffixes: a domain whose name ends with one of a category's suffixes belongs to it (on a dot boundary, so the same letters in the middle of a name do not count), and of several matching categories the first in the list wins. The list under `/admin/short-domains` is filtered by category, by a single suffix, by status, or by a search for part of a name, and a row can show its one domain alone. Creating a mailbox may narrow the pick the same way: `POST /api/v1/short/addresses` takes `category`, `suffix` or `uncategorized` in its body, one of the three. A saved list takes effect at once: the module files the whole pool under it again, and stores with every domain where it belongs (migration 011), so counting and filtering by category is an index look-up however large the pool. The page `/short` offers the same choice: the categories and suffixes that have a ready domain, the domains in no category (`GET /api/v1/short/status`), or any domain.
- **MX check**: every domain is checked every `shortmail.mx_check_minutes` (default 480 minutes) and is used only while every one of its MX records points at this server (`server.hostname`). The check works the switch: a domain whose records stop pointing here is switched off at once and looked at again three minutes later. If its records point here again by then it is switched back on at once; if not, it stays off and is looked at again only at its next regular check. A domain switched off by hand is never switched back on by the check. A large backlog is checked in slices of 5,000, never-checked domains first, so an import does not wait behind it. The resolvers the check asks are `shortmail.mx_nameservers` (up to three IP addresses; empty for the server's own): every check is a cold lookup, so with a large pool they decide how long a round takes, and the log warns when a round takes longer than the interval. A lookup that goes unanswered is tried again after 2, 8, 32 minutes, and so on up to the regular interval. A domain that can no longer receive mail here is counted: once `shortmail.mx_gone_disable_after` checks in a row (15 by default) each found no MX record or no such domain, the domain is disabled for good - it is listed with the domains switched off by hand and is not checked again until you switch it on by hand. A check that gets another answer (its records point here again, or somewhere else) starts the count over; an unanswered lookup neither counts nor starts it over. The list under `/admin/short-domains` says how far a domain is on its way ("No MX for 7 checks in a row; disabled for good at 15"), and a selection there can span the pages, so thousands of domains can be switched on or deleted in one go.
  - A broken domain is only noticed at its next check, so the interval is how long it can stay in use: up to 8 hours with the default.
- **Creating a mailbox**: `POST /api/v1/short/addresses` or the page `/short`. The body is empty, or names one of a `category`, a `suffix` (see Categories) and `uncategorized` (`true`: the domains in no category) to narrow the pick: a queue picks the least recently used domain, and each domain is handed out at most `shortmail.takes_per_domain_per_minute` times per minute. `429` with `Retry-After` once the minute's quota is used up; `503` when no domain is ready. Admission follows the regular creation routes, with the module's own switch `shortmail.allow_api_creation`.
- **Reading mail**: `GET /api/v1/short/{token}/emails`, `GET /api/v1/short/{token}/emails/{id}` (also `/raw` and `/attachments/{id}`), `GET /api/v1/short/{token}/info`, `DELETE /api/v1/short/{token}`. The responses have the same shape as the regular mailbox endpoints.
- Mailboxes expire after `shortmail.address_lifetime_hours` (default 12) and are deleted with their mail.
- **Statistics**: the dashboard counts these mailboxes and their mail like any other. Their storage has a cap of its own (`shortmail.max_storage_mb`, 50 GB by default).
- Needs `db/migrations/009_short_domains.sql`, `db/migrations/010_short_domain_auto_disable.sql`, `db/migrations/011_short_domain_scale.sql` and `db/migrations/012_short_domain_retire.sql`; see the Update section above.

## Maintenance mode

`maintenance.enabled` in config.yaml, or the switch at the top of the admin panel's settings page, closes the site for visitors without stopping anything. It takes effect at once and can be switched off the same way.

- **Pages** answer with a maintenance notice (HTTP 503 with `Retry-After`) in the visitor's language.
- **API**: every visitor request gets `503 {"detail": {"code": "maintenance", "message": "..."}}`; `/api/v1/health` still answers 200 and reports `"maintenance": true`.
- **Stays open**: the admin panel, the health checks and the setup wizard, so the mode can always be switched off again. The MX keeps accepting mail.

## Admin panel & API

- Admin token: `admin.token` in `config.yaml` (generated by `setup.sh` / the setup wizard)
- Global API key: `integration.api_key` in `config.yaml` (same full access as the admin token, plus mailbox creation; project tokens are creation-only)
- API reference with live one-click tests: `/api` (docs page), Swagger: `/docs`
- See [docs/admin-panel.md](docs/admin-panel.md) and [docs/security.md](docs/security.md)

## Backup & restore

- **Database** (all addresses, emails and attachments):
  ```bash
  docker exec tempmail_db pg_dump -U tempmail tempmail | gzip > backup-$(date +%F).sql.gz
  docker exec -i tempmail_db psql -U tempmail -d tempmail < backup.sql   # restore
  ```
- **Configuration**: `config.yaml` (admin token, DB password, global API key) and `.env`; keep copies somewhere safe - they are not in git.
- **TLS**: `certs/` (`cert.pem`, `key.pem`); reissuable from the panel if lost.

## Multi-language documentation

- [English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt.md) · [Русский](README.ru.md) · [العربية](README.ar.md) · [हिन्दी](README.hi.md) · [Italiano](README.it.md) · [Türkçe](README.tr.md) · [Bahasa Indonesia](README.id.md) · [Tiếng Việt](README.vi.md)
- [Deployment guide](docs/deployment.md) ([简体中文](docs/deployment.zh-CN.md)) · [Admin panel](docs/admin-panel.md) · [Security](docs/security.md)

## Changelog

See [CHANGELOG.md](CHANGELOG.md). The latest packages are on the [releases page](https://github.com/weige0831/WGTemporaryEmail/releases).

## License

[MIT](LICENSE) — based on [Lm36/tempmail-server](https://github.com/Lm36/tempmail-server) and [Lm36/mailbucket](https://github.com/Lm36/mailbucket) (both MIT).
