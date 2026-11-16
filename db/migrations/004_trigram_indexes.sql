-- Migration: trigram indexes for admin search and wildcard domain counts
-- Date: 2026-11-16
--
-- The admin address/email search and the per-domain counters use
-- ILIKE '%...%', which a btree index cannot serve: on a deployment with a few
-- hundred thousand addresses each such request was a parallel sequential scan
-- (~200 ms). pg_trgm is already enabled for the subject index; these two make
-- the same queries index scans.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS idx_addresses_email_trgm
    ON addresses USING gin (email gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_emails_to_trgm
    ON emails USING gin (to_address gin_trgm_ops);

ANALYZE addresses;
ANALYZE emails;
