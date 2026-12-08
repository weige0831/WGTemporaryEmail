-- Tempmail Server Database Schema
-- PostgreSQL 15+

-- Enable required extensions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pg_trgm";  -- For text search

-- ============================================================================
-- Table: addresses
-- Stores temporary email addresses with expiration
-- ============================================================================
CREATE TABLE addresses (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    email VARCHAR(255) NOT NULL UNIQUE,
    domain VARCHAR(253),
    domain_rev VARCHAR(253),
    token VARCHAR(64) NOT NULL UNIQUE,
    address_type VARCHAR(10) NOT NULL DEFAULT 'temp',
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    -- NULL for permanent addresses (never expires)
    expires_at TIMESTAMP,
    CONSTRAINT addresses_email_check CHECK (email ~ '^[^@]+@[^@]+$'),
    CONSTRAINT addresses_type_check CHECK (address_type IN ('temp', 'permanent'))
);

CREATE INDEX idx_addresses_expires_at ON addresses(expires_at);
CREATE INDEX idx_addresses_type ON addresses(address_type);
-- Admin domain counters: exact counts use domain, wildcard counts use the
-- reversed form with a prefix index (no ILIKE '%.base' scans).
CREATE INDEX idx_addresses_domain ON addresses(domain);
CREATE INDEX idx_addresses_domain_rev ON addresses(domain_rev text_pattern_ops);

-- Trigram indexes: the admin search and the wildcard-domain counters use
-- ILIKE '%...%', which a btree cannot serve. pg_trgm is enabled at the top of
-- this file for exactly this.
CREATE INDEX idx_addresses_email_trgm ON addresses USING gin (email gin_trgm_ops);

COMMENT ON TABLE addresses IS 'Temporary email addresses (auto-expiring) and permanent mailboxes';
COMMENT ON COLUMN addresses.token IS 'Access token for API authentication';
COMMENT ON COLUMN addresses.address_type IS 'temp = auto-expiring temporary address, permanent = long-term mailbox';
COMMENT ON COLUMN addresses.expires_at IS 'When this address will be automatically deleted (NULL = permanent)';

-- ============================================================================
-- Table: emails
-- Stores received email messages with validation results
-- ============================================================================
CREATE TABLE emails (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    message_id VARCHAR(255),
    subject TEXT,
    from_address VARCHAR(255) NOT NULL,
    to_address VARCHAR(255) NOT NULL,
    domain VARCHAR(253),
    domain_rev VARCHAR(253),
    raw_headers TEXT NOT NULL,
    body_plain TEXT,
    body_html TEXT,
    raw_message BYTEA NOT NULL,
    size_bytes BIGINT NOT NULL DEFAULT 0,

    -- Validation results
    dkim_valid BOOLEAN DEFAULT NULL,
    spf_result VARCHAR(20),  -- pass, fail, softfail, neutral, none, temperror, permerror
    dmarc_result VARCHAR(20), -- pass, fail, none

    has_attachments BOOLEAN DEFAULT FALSE,
    received_at TIMESTAMP NOT NULL DEFAULT NOW(),

    CONSTRAINT emails_size_check CHECK (size_bytes >= 0)
);

CREATE INDEX idx_emails_message_id ON emails(message_id);
CREATE INDEX idx_emails_from ON emails(from_address);
CREATE INDEX idx_emails_to ON emails(to_address);
CREATE INDEX idx_emails_to_trgm ON emails USING gin (to_address gin_trgm_ops);
CREATE INDEX idx_emails_received_at ON emails(received_at DESC);
CREATE INDEX idx_emails_subject_trgm ON emails USING gin (subject gin_trgm_ops);
CREATE INDEX idx_emails_domain ON emails(domain);
CREATE INDEX idx_emails_domain_rev ON emails(domain_rev text_pattern_ops);

COMMENT ON TABLE emails IS 'Received email messages with full content and validation';
COMMENT ON COLUMN emails.raw_message IS 'Complete RFC 5322 message as received';
COMMENT ON COLUMN emails.dkim_valid IS 'DKIM signature validation result';
COMMENT ON COLUMN emails.spf_result IS 'SPF validation result';
COMMENT ON COLUMN emails.dmarc_result IS 'DMARC policy check result';

-- ============================================================================
-- Table: email_recipients
-- Links emails to addresses (many-to-many)
-- ============================================================================
CREATE TABLE email_recipients (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    email_id UUID NOT NULL REFERENCES emails(id) ON DELETE CASCADE,
    address_id UUID NOT NULL REFERENCES addresses(id) ON DELETE CASCADE,
    is_read BOOLEAN DEFAULT FALSE,
    read_at TIMESTAMP,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),

    CONSTRAINT email_recipients_unique UNIQUE (email_id, address_id)
);

CREATE INDEX idx_email_recipients_email_id ON email_recipients(email_id);
CREATE INDEX idx_email_recipients_address_id ON email_recipients(address_id);

COMMENT ON TABLE email_recipients IS 'Links emails to recipient addresses with read status';

-- ============================================================================
-- Table: attachments
-- Stores email attachments in database as BYTEA
-- ============================================================================
CREATE TABLE attachments (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    email_id UUID NOT NULL REFERENCES emails(id) ON DELETE CASCADE,
    filename VARCHAR(255) NOT NULL,
    content_type VARCHAR(127) NOT NULL,
    size_bytes BIGINT NOT NULL,
    data BYTEA NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),

    CONSTRAINT attachments_size_check CHECK (size_bytes >= 0)
);

CREATE INDEX idx_attachments_email_id ON attachments(email_id);
CREATE INDEX idx_attachments_filename ON attachments(filename);

COMMENT ON TABLE attachments IS 'Email attachments stored as binary data';
COMMENT ON COLUMN attachments.data IS 'File content stored in database';

-- ============================================================================
-- Triggers for automatic cleanup
-- ============================================================================

-- Function to delete orphaned emails when all recipients are removed
CREATE OR REPLACE FUNCTION delete_orphaned_emails() RETURNS TRIGGER AS $$
BEGIN
    -- Delete emails that no longer have any recipients
    -- This cascades to attachments via ON DELETE CASCADE
    DELETE FROM emails
    WHERE id = OLD.email_id
    AND NOT EXISTS (
        SELECT 1 FROM email_recipients
        WHERE email_id = OLD.email_id
    );
    RETURN OLD;
END;
$$ LANGUAGE plpgsql;

-- Trigger to automatically clean up orphaned emails
CREATE TRIGGER trigger_delete_orphaned_emails
AFTER DELETE ON email_recipients
FOR EACH ROW
EXECUTE FUNCTION delete_orphaned_emails();

COMMENT ON FUNCTION delete_orphaned_emails() IS 'Automatically deletes emails with no recipients, cascading to attachments';

-- ============================================================================
-- Functions for cleanup
-- ============================================================================

-- Function to delete expired addresses and their associated data
CREATE OR REPLACE FUNCTION cleanup_expired_addresses() RETURNS INTEGER AS $$
DECLARE
    deleted_count INTEGER;
BEGIN
    -- Delete expired addresses (CASCADE will handle emails and recipients)
    DELETE FROM addresses
    WHERE expires_at < NOW();

    GET DIAGNOSTICS deleted_count = ROW_COUNT;

    RETURN deleted_count;
END;
$$ LANGUAGE plpgsql;

COMMENT ON FUNCTION cleanup_expired_addresses() IS 'Deletes addresses past their expiration time';

-- Function to enforce max emails per address
CREATE OR REPLACE FUNCTION enforce_max_emails_per_address(
    p_address_id UUID,
    p_max_emails INTEGER
) RETURNS INTEGER AS $$
DECLARE
    deleted_count INTEGER;
BEGIN
    -- Delete oldest emails if over limit
    WITH emails_to_delete AS (
        SELECT er.email_id
        FROM email_recipients er
        JOIN emails e ON er.email_id = e.id
        WHERE er.address_id = p_address_id
        ORDER BY e.received_at DESC
        OFFSET p_max_emails
    )
    DELETE FROM emails
    WHERE id IN (SELECT email_id FROM emails_to_delete);

    GET DIAGNOSTICS deleted_count = ROW_COUNT;

    RETURN deleted_count;
END;
$$ LANGUAGE plpgsql;

COMMENT ON FUNCTION enforce_max_emails_per_address(UUID, INTEGER) IS 'Limits emails per address by deleting oldest';

-- ============================================================================
-- Initial data / constraints
-- ============================================================================


-- ============================================================================
-- Table: stats_daily
-- Per-day activity counters. Cleanup deletes addresses and emails, so the live
-- tables cannot answer "how many were created or received last month"; these
-- counters are written as the events happen and outlive the rows.
-- ============================================================================
CREATE TABLE stats_daily (
    day DATE PRIMARY KEY,
    addresses_created INTEGER NOT NULL DEFAULT 0,
    permanent_created INTEGER NOT NULL DEFAULT 0,
    emails_received INTEGER NOT NULL DEFAULT 0,
    permanent_emails_received INTEGER NOT NULL DEFAULT 0,
    bytes_received BIGINT NOT NULL DEFAULT 0,
    addresses_deleted INTEGER NOT NULL DEFAULT 0,
    emails_purged INTEGER NOT NULL DEFAULT 0
);

COMMENT ON TABLE stats_daily IS 'Per-day activity counters (UTC); survives cleanup deletes';

-- ============================================================================
-- Table: api_tokens
-- Scoped tokens for external projects. The single legacy integration key in
-- config.yaml stays supported, but these can be revoked individually and are
-- limited to the scopes they were issued for. Only hashes are stored.
-- ============================================================================
CREATE TABLE api_tokens (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    name VARCHAR(100) NOT NULL,
    token_hash VARCHAR(64) NOT NULL UNIQUE,
    token_prefix VARCHAR(16) NOT NULL,
    scopes JSON NOT NULL DEFAULT '[]'::json,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    last_used_at TIMESTAMP
);

CREATE INDEX idx_api_tokens_hash ON api_tokens(token_hash);
CREATE INDEX idx_api_tokens_enabled ON api_tokens(enabled);

COMMENT ON TABLE api_tokens IS 'Scoped API tokens (hashed) for external projects';
COMMENT ON COLUMN api_tokens.token_hash IS 'SHA-256 of the plaintext token; plaintext is never stored';
COMMENT ON COLUMN api_tokens.scopes IS 'Allowed operations, e.g. ["temp.create", "permanent.create"]';

-- Stats view for monitoring
CREATE OR REPLACE VIEW tempmail_stats AS
SELECT
    (SELECT COUNT(*) FROM addresses) AS total_addresses,
    (SELECT COUNT(*) FROM addresses WHERE expires_at > NOW() OR expires_at IS NULL) AS active_addresses,
    (SELECT COUNT(*) FROM emails) AS total_emails,
    (SELECT COUNT(*) FROM email_recipients WHERE is_read = FALSE) AS unread_emails,
    (SELECT COUNT(*) FROM attachments) AS total_attachments,
    (SELECT COALESCE(SUM(size_bytes), 0) FROM emails) AS total_email_size_bytes,
    (SELECT COALESCE(SUM(size_bytes), 0) FROM attachments) AS total_attachment_size_bytes,
    NOW() AS generated_at;

COMMENT ON VIEW tempmail_stats IS 'System-wide statistics for monitoring';

-- High-churn tables: vacuum/analyze more often than PostgreSQL's defaults.
ALTER TABLE addresses SET (
    autovacuum_vacuum_scale_factor = 0.02,
    autovacuum_analyze_scale_factor = 0.01
);
ALTER TABLE emails SET (
    autovacuum_vacuum_scale_factor = 0.02,
    autovacuum_analyze_scale_factor = 0.01
);
ALTER TABLE email_recipients SET (
    autovacuum_vacuum_scale_factor = 0.02,
    autovacuum_analyze_scale_factor = 0.01
);

-- ============================================================================
-- Short-domain temp mail module
-- Kept identical to db/migrations/009_short_domains.sql followed by
-- 010_short_domain_auto_disable.sql, 011_short_domain_scale.sql and
-- 012_short_domain_retire.sql.
-- Independent of the temp/permanent mailbox tables above: nothing here is
-- read or written by that code.
-- ============================================================================

-- Table: short_domains
-- Domain pool of the module. A domain is "ready" (usable by the creation
-- queue) while enabled AND mx_ok. The MX check switches a domain off when its
-- records stop pointing here (enabled FALSE, auto_disabled TRUE) and back on
-- once they do again; a domain the operator switched off (auto_disabled
-- FALSE) is never checked and so never switched back on by the checker. A
-- domain the check keeps finding gone (no MX record, or no such domain) is
-- switched off for good once gone_streak reaches shortmail.mx_gone_disable_after:
-- from then on it is like one the operator switched off, with retired_at set.
CREATE TABLE short_domains (
    id SERIAL PRIMARY KEY,
    domain VARCHAR(253) NOT NULL UNIQUE,
    -- Operator switch; the MX check turns it off together with auto_disabled.
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    -- TRUE while the automatic MX check keeps the domain switched off.
    auto_disabled BOOLEAN NOT NULL DEFAULT FALSE,
    -- New domains start FALSE and only enter the queue after a check passed.
    mx_ok BOOLEAN NOT NULL DEFAULT FALSE,
    mx_records TEXT NOT NULL DEFAULT '',
    check_error VARCHAR(255) NOT NULL DEFAULT '',
    checked_at TIMESTAMP,
    next_check_at TIMESTAMP NOT NULL DEFAULT NOW(),
    -- How many checks in a row found no MX record or no such domain; set by
    -- the API. Any other answer starts it at zero.
    gone_streak SMALLINT NOT NULL DEFAULT 0,
    -- When the check disabled the domain for good; NULL while it did not.
    retired_at TIMESTAMP,
    -- Creation quota: take_count takes in natural minute take_minute
    -- (epoch / 60); resets on its own when the minute changes.
    take_minute BIGINT NOT NULL DEFAULT 0,
    take_count SMALLINT NOT NULL DEFAULT 0,
    taken_total INTEGER NOT NULL DEFAULT 0,
    last_taken_at TIMESTAMP NOT NULL DEFAULT NOW(),
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    -- The category of shortmail.categories the name is filed under and the
    -- suffix of it the name ends with ('' for none); set by the API, so that
    -- counting, filtering and picking by category is an index look-up.
    category VARCHAR(40) NOT NULL DEFAULT '',
    suffix VARCHAR(63) NOT NULL DEFAULT ''
);

-- The queue picks the least recently taken ready domain that still has quota.
-- INCLUDE (domain) lets the mail server read the name of every ready domain
-- from the index alone.
CREATE INDEX idx_short_domains_queue
    ON short_domains (last_taken_at, id) INCLUDE (take_minute, take_count, domain)
    WHERE enabled IS TRUE AND mx_ok IS TRUE;
-- Creation narrowed to one category, or to one suffix of the list.
CREATE INDEX idx_short_domains_queue_category
    ON short_domains (category, last_taken_at, id) INCLUDE (take_minute, take_count)
    WHERE enabled IS TRUE AND mx_ok IS TRUE;
CREATE INDEX idx_short_domains_queue_suffix
    ON short_domains (suffix, last_taken_at, id) INCLUDE (take_minute, take_count)
    WHERE enabled IS TRUE AND mx_ok IS TRUE;
-- Counting the pool by category and by suffix, and the list filtered by them.
CREATE INDEX idx_short_domains_filing
    ON short_domains (category, suffix) INCLUDE (enabled, mx_ok);
CREATE INDEX idx_short_domains_ready_filing
    ON short_domains (category, suffix) WHERE enabled IS TRUE AND mx_ok IS TRUE;
-- The MX check takes its next slice from these two: first the domains never
-- checked (a fresh import), then the longest overdue.
CREATE INDEX idx_short_domains_due
    ON short_domains (next_check_at, id) WHERE enabled IS TRUE OR auto_disabled IS TRUE;
CREATE INDEX idx_short_domains_unchecked
    ON short_domains (next_check_at, id) WHERE checked_at IS NULL;

COMMENT ON TABLE short_domains IS 'Domain pool of the short-domain temp mail module (independent of config.yaml domains)';
COMMENT ON COLUMN short_domains.category IS 'Name of the category of shortmail.categories the domain is filed under (set by the API; empty string for none)';
COMMENT ON COLUMN short_domains.suffix IS 'The suffix of that category the name ends with (set by the API; empty string for none)';
COMMENT ON COLUMN short_domains.gone_streak IS 'How many checks in a row found no MX record or no such domain; any other answer starts it over (set by the API)';
COMMENT ON COLUMN short_domains.retired_at IS 'When the automatic MX check disabled the domain for good, because gone_streak reached shortmail.mx_gone_disable_after (NULL while it did not; cleared when the operator switches the domain on)';

-- Table: short_addresses
-- Mailboxes created on short domains by the queue
CREATE TABLE short_addresses (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    domain_id INTEGER NOT NULL REFERENCES short_domains(id) ON DELETE CASCADE,
    email VARCHAR(255) NOT NULL UNIQUE,
    domain VARCHAR(253) NOT NULL,
    token VARCHAR(64) NOT NULL UNIQUE,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMP NOT NULL,

    CONSTRAINT short_addresses_email_check CHECK (email ~ '^[^@]+@[^@]+$')
);

CREATE INDEX idx_short_addresses_domain ON short_addresses(domain_id);
CREATE INDEX idx_short_addresses_expires ON short_addresses(expires_at);

COMMENT ON TABLE short_addresses IS 'Mailboxes of the short-domain module; deleted with their mail when they expire';
COMMENT ON COLUMN short_addresses.token IS 'Access token for API authentication';

-- Table: short_emails
-- Mail delivered to short_addresses (one row per message and recipient)
CREATE TABLE short_emails (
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

CREATE INDEX idx_short_emails_address ON short_emails (address_id, received_at DESC);
CREATE INDEX idx_short_emails_received ON short_emails (received_at);

COMMENT ON TABLE short_emails IS 'Mail received by short-domain mailboxes';

-- Table: short_attachments
CREATE TABLE short_attachments (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    email_id UUID NOT NULL REFERENCES short_emails(id) ON DELETE CASCADE,
    filename VARCHAR(255) NOT NULL,
    content_type VARCHAR(127) NOT NULL,
    size_bytes BIGINT NOT NULL,
    data BYTEA NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),

    CONSTRAINT short_attachments_size_check CHECK (size_bytes >= 0)
);

CREATE INDEX idx_short_attachments_email ON short_attachments (email_id);

ALTER TABLE short_addresses SET (
    autovacuum_vacuum_scale_factor = 0.02,
    autovacuum_analyze_scale_factor = 0.01
);
ALTER TABLE short_emails SET (
    autovacuum_vacuum_scale_factor = 0.02,
    autovacuum_analyze_scale_factor = 0.01
);
