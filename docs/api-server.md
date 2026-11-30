# API Server

The Tempmail Server API is a FastAPI-based REST service for managing temporary email addresses and retrieving emails.

## Quick Start

Generate an address and retrieve emails:

```bash
# Generate random temporary email
curl -X POST http://localhost:8000/api/v1/addresses

# Generate with custom username
curl -X POST http://localhost:8000/api/v1/addresses \
  -H "Content-Type: application/json" \
  -d '{"username": "myemail"}'

# Generate with custom username and domain
curl -X POST http://localhost:8000/api/v1/addresses \
  -H "Content-Type: application/json" \
  -d '{"username": "myemail", "domain": "temp.example.com"}'

# List available domains
curl http://localhost:8000/api/v1/domains

# List emails (replace {token} with the token from above)
curl http://localhost:8000/api/v1/{token}/emails

# Get email details
curl http://localhost:8000/api/v1/{token}/emails/{email_id}
```

## Interactive Documentation

Full API documentation with interactive examples:

- **Swagger UI**: 部署实例自带的 `/docs`（如 https://mail.minecraft.fashion/docs）；关闭时设置 `server.docs_enabled: false`
- **Local**: http://localhost:8000/docs (when running locally)

## Key Features

- **Token-based auth** - No user registration required
- **Custom usernames** - Choose your own email username or use random generation
- **Multi-domain** - Configure and select from multiple domains
- **Scoped API tokens** - One token per project, limited to temporary and/or permanent creation; private domains are token-only
- **Auto-expiration** - Addresses expire after 24h (configurable)
- **Username reuse** - Expired usernames become available again
- **Full MIME support** - HTML, plain text, attachments
- **Email validation** - DKIM, SPF, DMARC results stored
- **Search & filter** - Find emails by subject, sender, content

## Creating Addresses

### Random Generation

The simplest way to create a temporary email address:

```bash
curl -X POST http://localhost:8000/api/v1/addresses
```

Returns a random 8-character username like `a8f3k9x2@tempmail.com`.

### Custom Username

Specify your own username (3-64 characters, alphanumeric + `.` `_` `-`):

```bash
curl -X POST http://localhost:8000/api/v1/addresses \
  -H "Content-Type: application/json" \
  -d '{"username": "john.doe"}'
```

Returns: `john.doe@tempmail.com`

**Username Rules:**
- Length: 3-64 characters
- Allowed characters: letters, numbers, `.` `_` `-`
- Reserved names blocked: `admin`, `postmaster`, `abuse`, etc.
- Case insensitive (converted to lowercase)
- Must be unique among active addresses

### Domain Selection

Choose from available domains (list with `GET /api/v1/domains`):

```bash
# With custom username and domain
curl -X POST http://localhost:8000/api/v1/addresses \
  -H "Content-Type: application/json" \
  -d '{"username": "myemail", "domain": "mail.example.org"}'

# Random username with specific domain
curl -X POST http://localhost:8000/api/v1/addresses \
  -H "Content-Type: application/json" \
  -d '{"domain": "mail.example.org"}'
```

### Private Domains and Scoped API Tokens

A domain can be marked **private** in the admin panel (域名管理 → 设为私密). Private
domains are omitted from `GET /api/v1/domains` and cannot be used anonymously: both
temporary and permanent mailboxes require a scoped API token in the `X-API-Key`
header.

Create one token per project under **Admin → API Tokens**. Each token gets one or
both scopes:

| Scope | Allows |
|---|---|
| `temp.create` | `POST /api/v1/api/temp-addresses` (optional on public domains, required for private ones), and `POST /api/v1/addresses` with `X-API-Key` |
| `permanent.create` | `POST /api/v1/api/addresses`, and `POST /api/v1/permanent-addresses` with `X-API-Key` |

The plaintext token is shown once at creation; only its SHA-256 hash is stored.
Disable or delete a token at any time - the next request using it fails with 401.

```bash
# Temporary address (token required only for private domains)
curl -X POST https://mail.example.com/api/v1/api/temp-addresses \
  -H "X-API-Key: tms_..." \
  -H "Content-Type: application/json" \
  -d '{"domain": "team.example.com"}'

# Permanent mailbox
curl -X POST https://mail.example.com/api/v1/api/addresses \
  -H "X-API-Key: tms_..." \
  -H "Content-Type: application/json" \
  -d '{"username": "project-mailbox", "domain": "team.example.com"}'
```

The `integration.api_key` in `config.yaml` is the **global API key**: it can call
all `/api/v1/admin/*` endpoints (as `Authorization: Bearer` or `X-API-Key`) and
create both temporary and permanent mailboxes. Project tokens are creation-only
and cannot access the admin API.

### Expired Username Reuse

When an address expires, its username becomes available:

1. Address `john@example.com` expires after 24h
2. Username `john` can be claimed again
3. New token and clean inbox for the new owner

## Configuration

Configure in `config.yaml`:

```yaml
server:
  api_host: 127.0.0.1
  api_port: 8000
  docs_enabled: true

cors:
  allow_origins:
    - "*"  # In production, specify your frontend domains
  allow_credentials: false
  allow_methods:
    - "*"
  allow_headers:
    - "*"

tempmail:
  address_lifetime_hours: 24
  max_emails_per_address: 100
  cleanup_interval_hours: 1

  # Custom username settings
  allow_custom_usernames: true
  min_username_length: 3
  max_username_length: 64
  reserved_usernames:
    - admin
    - postmaster
    - abuse
    # ... more reserved names
```

### CORS Configuration

Configure which origins can access your API to prevent unauthorized cross-origin requests.

**Development (allow all):**
```yaml
cors:
  allow_origins:
    - "*"
  allow_credentials: false
  allow_methods:
    - "*"
  allow_headers:
    - "*"
```

**Production (specific domains):**
```yaml
cors:
  allow_origins:
    - "https://yourapp.com"
    - "https://www.yourapp.com"
  allow_credentials: false
  allow_methods:
    - "*"
  allow_headers:
    - "*"
```

**Multiple frontends:**
```yaml
cors:
  allow_origins:
    - "https://app.example.com"
    - "https://admin.example.com"
    - "http://localhost:3000"  # For local development
  allow_credentials: false
  allow_methods:
    - "*"
  allow_headers:
    - "*"
```

**Security Note:** Using `"*"` for `allow_origins` permits any website to make requests to your API. For production deployments, always specify the exact domains of your frontend applications.

## Development

Run locally:

```bash
cd api
pip install -r requirements.txt
python -m app.main
```

Run tests:

```bash
cd api
pytest -v --cov=app tests/
```
