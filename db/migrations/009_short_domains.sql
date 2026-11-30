-- Migration: short-domain temp mail module (domain pool + queue + mail)
-- Date: 2026-11-26
--
-- Four new tables for the short-domain module. They are independent of the
-- temp/permanent mailbox tables: no existing table is altered, and everything
-- below is IF NOT EXISTS, so this is safe to run on a live database:
--
--   docker compose exec -T postgres psql -U tempmail -d tempmail \
--     < db/migrations/009_short_domains.sql

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ============================================================================
-- Table: short_domains
-- Domains the short-domain module may hand out. A domain is "ready" (usable
-- by the creation queue) while enabled AND mx_ok, so a domain the operator
-- switched off is never switched back on by the automatic MX check.
-- ============================================================================
CREATE TABLE IF NOT EXISTS short_domains (
    id SERIAL PRIMARY KEY,
    domain VARCHAR(253) NOT NULL UNIQUE,
    -- Operator switch.
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    -- Verdict of the automatic MX check. New domains start FALSE and only
    -- enter the queue after a check has passed.
    mx_ok BOOLEAN NOT NULL DEFAULT FALSE,
    -- MX hosts seen at the last answered check (display only).
    mx_records TEXT NOT NULL DEFAULT '',
    -- Why the last check failed (wrong MX) or could not answer (resolver error).
    check_error VARCHAR(255) NOT NULL DEFAULT '',
    -- Time of the last check that returned a real answer.
    checked_at TIMESTAMP,
    next_check_at TIMESTAMP NOT NULL DEFAULT NOW(),
    -- Creation quota. take_minute is the natural minute (epoch / 60) of the
    -- most recent take and take_count how many happened in that minute; the
    -- quota resets on its own when the minute changes.
    take_minute BIGINT NOT NULL DEFAULT 0,
    take_count SMALLINT NOT NULL DEFAULT 0,
    taken_total INTEGER NOT NULL DEFAULT 0,
    -- Least-recently-taken order for the queue.
    last_taken_at TIMESTAMP NOT NULL DEFAULT NOW(),
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- The queue picks the least recently taken ready domain that still has quota.
-- INCLUDE lets that decision be made from the index alone.
CREATE INDEX IF NOT EXISTS idx_short_domains_queue
    ON short_domains (last_taken_at, id) INCLUDE (take_minute, take_count)
    WHERE enabled IS TRUE AND mx_ok IS TRUE;
CREATE INDEX IF NOT EXISTS idx_short_domains_next_check
    ON short_domains (next_check_at);

COMMENT ON TABLE short_domains IS 'Domain pool of the short-domain temp mail module (independent of config.yaml domains)';
COMMENT ON COLUMN short_domains.mx_ok IS 'TRUE when the last answered MX check found every MX pointing at this server';

-- ============================================================================
-- Table: short_addresses
-- Mailboxes created on short domains by the queue
-- ============================================================================
CREATE TABLE IF NOT EXISTS short_addresses (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    domain_id INTEGER NOT NULL REFERENCES short_domains(id) ON DELETE CASCADE,
    email VARCHAR(255) NOT NULL UNIQUE,
    domain VARCHAR(253) NOT NULL,
    token VARCHAR(64) NOT NULL UNIQUE,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMP NOT NULL,

    CONSTRAINT short_addresses_email_check CHECK (email ~ '^[^@]+@[^@]+$')
);

CREATE INDEX IF NOT EXISTS idx_short_addresses_domain ON short_addresses(domain_id);
CREATE INDEX IF NOT EXISTS idx_short_addresses_expires ON short_addresses(expires_at);

COMMENT ON TABLE short_addresses IS 'Mailboxes of the short-domain module; deleted with their mail when they expire';
COMMENT ON COLUMN short_addresses.token IS 'Access token for API authentication';

-- ============================================================================
-- Table: short_emails
-- Mail delivered to short_addresses (one row per message and recipient)
-- ============================================================================
CREATE TABLE IF NOT EXISTS short_emails (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    address_id UUID NOT NULL REFERENCES short_addresses(id) ON DELETE CASCADE,
    message_id VARCHAR(255),
    subject TEXT,
    from_address VARCHAR(255) NOT NULL,
    to_address VARCHAR(255) NOT NULL,
    raw_headers TEXT NOT NULL,
    body_plain TEXT,
    body_html TEXT,
    raw_message BYTEA NOT NULL,
    size_bytes BIGINT NOT NULL DEFAULT 0,

    dkim_valid BOOLEAN DEFAULT NULL,
    spf_result VARCHAR(20),
    dmarc_result VARCHAR(20),

    has_attachments BOOLEAN DEFAULT FALSE,
    is_read BOOLEAN NOT NULL DEFAULT FALSE,
    read_at TIMESTAMP,
    received_at TIMESTAMP NOT NULL DEFAULT NOW(),

    CONSTRAINT short_emails_size_check CHECK (size_bytes >= 0)
);

CREATE INDEX IF NOT EXISTS idx_short_emails_address ON short_emails (address_id, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_short_emails_received ON short_emails (received_at);

COMMENT ON TABLE short_emails IS 'Mail received by short-domain mailboxes';

-- ============================================================================
-- Table: short_attachments
-- ============================================================================
CREATE TABLE IF NOT EXISTS short_attachments (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    email_id UUID NOT NULL REFERENCES short_emails(id) ON DELETE CASCADE,
    filename VARCHAR(255) NOT NULL,
    content_type VARCHAR(127) NOT NULL,
    size_bytes BIGINT NOT NULL,
    data BYTEA NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),

    CONSTRAINT short_attachments_size_check CHECK (size_bytes >= 0)
);

CREATE INDEX IF NOT EXISTS idx_short_attachments_email ON short_attachments (email_id);

-- High-churn tables: vacuum/analyze more often than PostgreSQL's defaults.
ALTER TABLE short_addresses SET (
    autovacuum_vacuum_scale_factor = 0.02,
    autovacuum_analyze_scale_factor = 0.01
);
ALTER TABLE short_emails SET (
    autovacuum_vacuum_scale_factor = 0.02,
    autovacuum_analyze_scale_factor = 0.01
);
