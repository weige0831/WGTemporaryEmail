-- Migration: scoped API tokens
-- Date: 2026-11-18
--
-- The single integration.api_key in config.yaml is all-or-nothing and shared by
-- every project. These rows let the admin panel issue one token per project
-- with explicit scopes (temp.create / permanent.create). Only a SHA-256 hash
-- is stored; the plaintext token is shown once when it is created.

CREATE TABLE IF NOT EXISTS api_tokens (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    name VARCHAR(100) NOT NULL,
    token_hash VARCHAR(64) NOT NULL UNIQUE,
    token_prefix VARCHAR(16) NOT NULL,
    scopes JSON NOT NULL DEFAULT '[]'::json,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    last_used_at TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_api_tokens_hash ON api_tokens(token_hash);
CREATE INDEX IF NOT EXISTS idx_api_tokens_enabled ON api_tokens(enabled);

COMMENT ON TABLE api_tokens IS 'Scoped API tokens (hashed) for external projects';
COMMENT ON COLUMN api_tokens.token_hash IS 'SHA-256 of the plaintext token; plaintext is never stored';
COMMENT ON COLUMN api_tokens.scopes IS 'Allowed operations, e.g. ["temp.create", "permanent.create"]';
