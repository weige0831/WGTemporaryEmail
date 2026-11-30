# WGTemporaryEmail

A privacy-first, self-hosted disposable temporary email service.

**Live demo: [https://mail.twcdk.com](https://mail.twcdk.com/)** · API reference: [https://mail.twcdk.com/api](https://mail.twcdk.com/api) · Admin panel: `https://mail.twcdk.com/admin`

WGTemporaryEmail is integrated from two excellent open source projects and extended into a complete, production-ready package:

| Source project | Role | Extensions in this project |
|---|---|---|
| [Lm36/tempmail-server](https://github.com/Lm36/tempmail-server) | Backend (FastAPI API + Go MX server + PostgreSQL) | Admin API (`/api/v1/admin/*`) & admin panel, first-run setup wizard, config hot-reload, MX config hot-reload, storage cap with auto-cleanup, bug fixes (e.g. `max_emails_per_address` was hardcoded), security hardening |
| [Lm36/mailbucket](https://github.com/Lm36/mailbucket) | User frontend (Next.js 15) | Integrated into `web/`, same-origin API calls, static export served by nginx, Chinese admin panel `/admin`, first-run wizard `/setup`, XSS sanitization (DOMPurify), 16-language i18n |

All projects are MIT licensed; original copyright notices are preserved. Thanks to [Lm36](https://github.com/Lm36) for the great work.

## Features

- **RFC-compliant MX server** - receives mail from any provider on port 25
- **User frontend** - inbox, attachments, raw email download, DKIM/SPF/DMARC badges, dark mode
- **Admin panel** (16 languages) - statistics, email/address/domain management, hot config updates, manual cleanup
- **First-run setup wizard** - configure domains, hostname, admin token and panel domain from the browser
- **Let's Encrypt automation** - one-click issuance from the admin panel, automatic renewal, MX and panel HTTPS share one certificate; renewed certs apply without restarting the MX
- **Storage control** - `max_storage_mb` cap, oldest emails are cleaned automatically; per-address email limit
- **Access control** - bind a panel domain and block IP/other-domain access to the user site; admin panel & API always stay reachable
- **Maintenance mode** - one switch closes every page and API route for visitors with a notice in their language, while the admin panel and mail delivery stay up
- **Security** - rate limiting, XSS sanitization, SQL via ORM, constant-time token compare, non-root containers, mandatory DB password, no weak defaults
- **16 languages** - English, 简体中文, 繁體中文, 日本語, 한국어, Español, Français, Deutsch, Português, Русский, العربية (RTL), हिन्दी, Italiano, Türkçe, Bahasa Indonesia, Tiếng Việt

## Architecture

```
Internet
  │
  ├─ :25  ───────────────► mx     (Go SMTP, hot-reloads config.yaml every 15s)
  │
  └─ :80 / :443 ────────► web    (nginx: static frontend + reverse proxy)
       ├─ /                  user panel (mailbucket, 16 languages)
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

1. Admin panel → 系统配置 → 面板访问域名: fill e.g. `mail.your-domain.com`, add its DNS A record to the server
2. TLS card → enter your email → **签发 / 续期证书** (the SAN cert covers both the mail hostname and the panel domain)
3. Toggle `tls.enabled` on — the MX starts STARTTLS immediately (no restart)
4. Panel HTTPS is served on 443 automatically; renewals are fully automatic

### Access control

Admin panel → 功能开关 → **允许通过 IP / 其他域名访问用户面板**:
- ON (default): any host can reach the user panel
- OFF: non-official domains and IPs are redirected to the official panel domain; `/admin`, `/api/*`, `/docs` and the ACME challenge stay reachable from any address so you can never lock yourself out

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
# apply every migration newer than your installed version, in order
# (idempotent; 007 uses CREATE INDEX CONCURRENTLY/VACUUM, so do NOT use psql -1)
for f in db/migrations/006_drop_redundant_indexes.sql \
         db/migrations/007_domain_columns.sql \
         db/migrations/008_autovacuum_tuning.sql \
         db/migrations/009_short_domains.sql \
         db/migrations/010_short_domain_auto_disable.sql; do
  docker compose exec -T postgres psql -U tempmail -d tempmail < "$f"
done
docker compose build
docker compose up -d --force-recreate
```

Migrations live in `db/migrations/` and are idempotent (safe to re-run). They are only required when upgrading an installation created before the matching feature; a fresh install gets the full schema from `db/init/schema.sql`. The API now refuses to start if the 1.6 `domain`/`domain_rev` columns are missing, instead of accepting mail that cannot be stored. Migration 009 only adds four new tables for the short-domain module and 010 one column to it; without them that module answers 503 and everything else keeps working. Apply 010 before the 1.6.16 images, since the module's endpoints read that column.

On a small VPS, build the frontend on your workstation (`cd web && npm run build`) and deploy `web/out` with the prebuilt override (`docker-compose.prebuilt.yml`); see [docs/deployment.md](docs/deployment.md#low-disk-deployments-prebuilt-frontend).

### Uninstall

```bash
docker compose down -v   # -v also deletes all mail data
```

- The number of permanent mailboxes can be capped with `tempmail.max_permanent_addresses` (0 = unlimited).

## Permanent mailboxes & integration API

Besides auto-expiring temporary addresses the service offers **permanent mailboxes**: the address is kept forever, while its emails are deleted after the retention period (`tempmail.permanent_email_retention_days`, default 30 days).

- **Web**: `/mailbox` - pick a username, save the access token, then sign in with that token from any device. The inbox behaves like the temporary one (search, auto-refresh, HTML/plain, attachments, raw download).
- **API (authenticated)**: create a scoped token under admin panel -> **API Tokens** (`temp.create` / `permanent.create`) and send it as `X-API-Key`.
  - temporary: `POST /api/v1/api/temp-addresses`
  - permanent: `POST /api/v1/api/addresses` with body `{"username": "...", "domain": "..."}`
- **Private domains**: mark a domain private in 域名管理; it disappears from `/api/v1/domains` and both temporary and permanent creation require a token with the matching scope.
- **Global API key**: `integration.api_key` in config.yaml has full admin access (settings, domains, cleanup, ...) and can also create both mailbox types. Send it as `Authorization: Bearer` or `X-API-Key`. Project tokens are creation-only.
- Creating mailboxes on the website itself needs no key and is rate limited per IP.

## Backup & restore

- **Database** (all addresses, emails and attachments):
  ```bash
  docker exec tempmail_db pg_dump -U tempmail tempmail | gzip > backup-$(date +%F).sql.gz
  docker exec -i tempmail_db psql -U tempmail -d tempmail < backup.sql   # restore
  ```
- **Configuration**: `config.yaml` (admin token, DB password, global API key) and `.env`; keep copies somewhere safe - they are not in git.
- **TLS**: `certs/` (`cert.pem`, `key.pem`); reissuable from the panel if lost.

## Permanent mailboxes & integration API

Besides auto-expiring temporary addresses the service offers **permanent mailboxes**: the address is kept forever, while its emails are deleted after the retention period (`tempmail.permanent_email_retention_days`, default 30 days).

- **Web**: `/mailbox` - pick a username, save the access token, then sign in with that token from any device. The inbox behaves like the temporary one (search, auto-refresh, HTML/plain, attachments, raw download).
- **API (authenticated)**: create a scoped token under admin panel -> **API Tokens** (`temp.create` / `permanent.create`) and send it as `X-API-Key`.
  - temporary: `POST /api/v1/api/temp-addresses`
  - permanent: `POST /api/v1/api/addresses` with body `{"username": "...", "domain": "..."}`
- **Private domains**: mark a domain private in 域名管理; it disappears from `/api/v1/domains` and both temporary and permanent creation require a token with the matching scope.
- **Global API key**: `integration.api_key` in config.yaml has full admin access (settings, domains, cleanup, ...) and can also create both mailbox types. Send it as `Authorization: Bearer` or `X-API-Key`. Project tokens are creation-only.
- Creating mailboxes on the website itself needs no key and is rate limited per IP.

## Backup & restore

- **Database** (all addresses, emails and attachments):
  ```bash
  docker exec tempmail_db pg_dump -U tempmail tempmail | gzip > backup-$(date +%F).sql.gz
  docker exec -i tempmail_db psql -U tempmail -d tempmail < backup.sql   # restore
  ```
- **Configuration**: `config.yaml` (admin token, DB password, global API key) and `.env`; keep copies somewhere safe - they are not in git.
- **TLS**: `certs/` (`cert.pem`, `key.pem`); reissuable from the panel if lost.

## Short-domain mailboxes (短期域名邮箱)

A separate module for a pool of many domains (thousands). It is independent of the temporary and permanent mailboxes above: its own tables, its own settings (`shortmail` in config.yaml, edited on its own page), and none of their endpoints list or serve it.

- An import is checked about a second after it lands, and the whole batch enters the pool together once checked.
- **Domains** are added under `/admin/short-domains` or with `POST /api/v1/short/domains` (body `{"domains": ["a.com", "b.com"]}`, up to 5,000 per request) using an API token with the `short.domains.manage` scope.
- **MX check**: every domain is checked every `shortmail.mx_check_minutes` (default 480 minutes). A domain is used only while every one of its MX records points at this server (`server.hostname`). The check works the switch itself: a domain whose records no longer point here is switched off (the page shows it as "MX wrong", switched off automatically) and looked at again at least every 30 minutes; once its records point here again it is switched back on. A domain the operator switched off is never checked and so never switched back on by the check; switching a domain on by hand sends it through the check first, and one whose MX still does not point here is switched off again at once.
  - A domain that breaks is only noticed at its next check, so the interval is how long a dead domain can stay in use: with the default of 480 minutes that is up to 8 hours. A shorter interval (for example 60 minutes) costs one DNS lookup per domain per round.
- **Creating a mailbox**: `POST /api/v1/short/addresses` or the page `/short`. The body takes nothing - a queue picks the least recently used domain, and each domain is handed out at most `shortmail.takes_per_domain_per_minute` times per natural minute.
  - `429` with a `Retry-After` header once the quota of the current minute is used up (`{"detail": {"code": "quota_exhausted", "retry_after": N}}`); `503` when no domain is ready.
  - Admission follows the regular creation routes, with the module's own switch `shortmail.allow_api_creation`: a supplied `X-API-Key` needs `temp.create`; without a key the switch must be on or the request must come from the web page.
- **Reading mail** uses the returned mailbox token: `GET /api/v1/short/{token}/emails`, `GET /api/v1/short/{token}/emails/{id}` (also `/raw` and `/attachments/{id}`), `GET /api/v1/short/{token}/info`, `DELETE /api/v1/short/{token}`. The responses have the same shape as the regular mailbox endpoints.
- Mailboxes expire after `shortmail.address_lifetime_hours` (default 12) and are deleted with their mail.
- **Statistics**: the dashboard counts these mailboxes and their mail like any other (created, received, cleaned up), and shows their share next to the totals. Their storage is listed apart with the module's own cap (`shortmail.max_storage_mb`, 50 GB by default).
- Needs `db/migrations/009_short_domains.sql` and `db/migrations/010_short_domain_auto_disable.sql`; see the Update section above.

## Admin panel & API

- Admin token: `admin.token` in `config.yaml` (generated by `setup.sh` / the setup wizard)
- Global API key: `integration.api_key` in `config.yaml` (same full access as the admin token, plus mailbox creation; project tokens are creation-only)
- API reference with live one-click tests: `/api` (docs page), Swagger: `/docs`
- See [docs/admin-panel.md](docs/admin-panel.md) and [docs/security.md](docs/security.md)

### Maintenance mode

`maintenance.enabled` in config.yaml, or the switch at the top of the admin panel's settings page, closes the site for visitors without stopping anything. It takes effect at once and can be switched off the same way.

- **Pages** answer with a maintenance notice (HTTP 503 with `Retry-After`) in the visitor's language.
- **API**: every visitor request gets `503 {"detail": {"code": "maintenance", "message": "..."}}`; `/api/v1/health` still answers 200 and reports `"maintenance": true`.
- **Stays open**: the admin panel, the health checks and the setup wizard, so the mode can always be switched off again. The MX keeps accepting mail.

## Multi-language documentation

- [English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt.md) · [Русский](README.ru.md) · [العربية](README.ar.md) · [हिन्दी](README.hi.md) · [Italiano](README.it.md) · [Türkçe](README.tr.md) · [Bahasa Indonesia](README.id.md) · [Tiếng Việt](README.vi.md)
- [Deployment guide](docs/deployment.md) ([简体中文](docs/deployment.zh-CN.md)) · [Admin panel](docs/admin-panel.md) · [Security](docs/security.md)

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE) — based on [Lm36/tempmail-server](https://github.com/Lm36/tempmail-server) and [Lm36/mailbucket](https://github.com/Lm36/mailbucket) (both MIT).
