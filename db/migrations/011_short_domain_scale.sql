-- Migration: short-domain pool - filed categories, and ready for a pool of hundreds of thousands
-- Date: 2026-12-04
--
-- Two columns and the indexes that go with them. Nothing is rewritten: on
-- PostgreSQL 11+ the columns are a metadata change, and each index takes a
-- moment to build on the pool as it is (tens of thousands of rows).
--
--   docker compose exec -T postgres psql -U tempmail -d tempmail \
--     < db/migrations/011_short_domain_scale.sql
--
-- Safe to run before the 1.6.29 containers start: the earlier version ignores
-- the new columns and works with these indexes.
--
-- category and suffix hold the category of shortmail.categories a domain is
-- filed under and the suffix of it the name ends with ('' for a domain in no
-- category). The API files the whole pool itself when it starts and whenever
-- the list is changed, so the columns are left empty here: rows the earlier
-- version inserts before the new one runs are filed the same way.
ALTER TABLE short_domains
    ADD COLUMN IF NOT EXISTS category VARCHAR(40) NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS suffix VARCHAR(63) NOT NULL DEFAULT '';

COMMENT ON COLUMN short_domains.category IS 'Name of the category of shortmail.categories the domain is filed under (set by the API; empty string for none)';
COMMENT ON COLUMN short_domains.suffix IS 'The suffix of that category the name ends with (set by the API; empty string for none)';

-- Counting the pool by category and by suffix, and the list filtered by them.
CREATE INDEX IF NOT EXISTS idx_short_domains_filing
    ON short_domains (category, suffix) INCLUDE (enabled, mx_ok);
-- What the public page may offer: the categories and suffixes that have a
-- ready domain, read from the index alone.
CREATE INDEX IF NOT EXISTS idx_short_domains_ready_filing
    ON short_domains (category, suffix) WHERE enabled IS TRUE AND mx_ok IS TRUE;
-- Creation narrowed to one category, or to one suffix of the list: the same
-- least-recently-taken pick, among the ready domains filed under it.
CREATE INDEX IF NOT EXISTS idx_short_domains_queue_category
    ON short_domains (category, last_taken_at, id) INCLUDE (take_minute, take_count)
    WHERE enabled IS TRUE AND mx_ok IS TRUE;
CREATE INDEX IF NOT EXISTS idx_short_domains_queue_suffix
    ON short_domains (suffix, last_taken_at, id) INCLUDE (take_minute, take_count)
    WHERE enabled IS TRUE AND mx_ok IS TRUE;

-- The MX check takes its next slice from these two: first the domains never
-- checked (a fresh import, however large the backlog behind it), then the
-- longest overdue. Only the rows the query can use are indexed, so a domain
-- switched off by hand costs nothing here. The index on next_check_at alone
-- (009) is replaced by them.
DROP INDEX IF EXISTS idx_short_domains_next_check;
CREATE INDEX IF NOT EXISTS idx_short_domains_due
    ON short_domains (next_check_at, id) WHERE enabled IS TRUE OR auto_disabled IS TRUE;
CREATE INDEX IF NOT EXISTS idx_short_domains_unchecked
    ON short_domains (next_check_at, id) WHERE checked_at IS NULL;

-- The mail server reads the name of every ready domain from this index alone
-- (it used to fetch every row for it), which it does again and again on a
-- large pool. Same columns as before, plus the name.
DROP INDEX IF EXISTS idx_short_domains_queue;
CREATE INDEX idx_short_domains_queue
    ON short_domains (last_taken_at, id) INCLUDE (take_minute, take_count, domain)
    WHERE enabled IS TRUE AND mx_ok IS TRUE;
