# MX Server

The Tempmail Server MX server is an RFC-compliant SMTP server that receives emails and stores them in the database.

## Overview

- **Language**: Go 1.24+
- **Protocol**: SMTP (RFC 5321)
- **Port**: 25 (configurable)
- **Features**: DKIM, SPF, DMARC validation

## How It Works

1. Receives SMTP connections on port 25
2. Validates recipient addresses against configured domains
3. Accepts email if recipient exists in database
4. Parses MIME content (plain text, HTML, attachments)
5. Validates email authenticity (DKIM, SPF, DMARC)
6. Stores email and attachments in PostgreSQL

## Configuration

Configure in `config.yaml`:

```yaml
server:
  mx_port: 25
  hostname: mail.example.com
  max_message_size_mb: 10

tls:
  enabled: false
  cert_file: /config/certs/cert.pem
  key_file: /config/certs/key.pem

validation:
  check_dkim: true
  check_spf: true
  check_dmarc: true
  store_results: true
```

## Email Validation

The MX server performs authentication checks:

- **DKIM**: Verifies cryptographic signatures. A message without a signature
  is not handed to the verifier at all, and a header folded into very many
  short lines is left unchecked ("not checked" in the result): the verifier
  joins those lines one at a time, and its cost grew with the square of the
  header's size.
- **SPF**: Checks sender IP authorization (a simplified evaluation of the record)
- **DMARC**: Passes only when SPF or DKIM passed for the domain in the
  message's `From` field, or for an address of the same organisation (the
  relaxed alignment of RFC 7489). A signature made by another domain can be a
  valid signature; it says nothing about the `From` the reader sees.

Results are stored but not enforced (emails are accepted regardless). Behind
a port forwarder that does not pass the client addresses on, every client has
the forwarder's address, so SPF cannot pass for a legitimate sender; DMARC
then rests on DKIM alone.

## Session limits

An SMTP session is cut when its next byte does not arrive within the read
timeout, and in any case when it has lasted `server.max_session_seconds`
(1800 by default, 0 = no limit). The idle time follows every byte, so without
the second limit a connection that sent one byte now and then never ended,
and a few of them were enough to fill `max_connections`.

## Development

Run locally:

```bash
cd mx
go mod download
go run .
```

Run tests:

```bash
cd mx
go test -v -cover ./...
```

## Security Notes

- Runs on port 25 (requires root/CAP_NET_BIND_SERVICE)
- Only accepts mail for configured domains
- Stores validation results for spam analysis
- No relay support (inbound-only)
