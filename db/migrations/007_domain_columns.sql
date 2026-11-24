-- Migration: concrete domain + reversed domain for fast admin counters
-- Date: 2026-11-24
--
-- The admin domain list used to count with ILIKE '%.example.com', which cannot
-- use a btree and becomes a multi-second scan for a wildcard entry that matches
-- most of the table. Store the concrete domain and its reverse; exact counts use
-- domain, wildcard counts use a prefix match on domain_rev.

ALTER TABLE addresses ADD COLUMN IF NOT EXISTS domain VARCHAR(253);
ALTER TABLE addresses ADD COLUMN IF NOT EXISTS domain_rev VARCHAR(253);
ALTER TABLE emails ADD COLUMN IF NOT EXISTS domain VARCHAR(253);
ALTER TABLE emails ADD COLUMN IF NOT EXISTS domain_rev VARCHAR(253);

UPDATE addresses
SET domain = lower(split_part(email, '@', 2))
WHERE domain IS NULL;

UPDATE addresses
SET domain_rev = reverse(domain)
WHERE domain_rev IS NULL;

UPDATE emails
SET domain = lower(split_part(to_address, '@', 2))
WHERE domain IS NULL;

UPDATE emails
SET domain_rev = reverse(domain)
WHERE domain_rev IS NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_addresses_domain
    ON addresses(domain);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_addresses_domain_rev
    ON addresses(domain_rev text_pattern_ops);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_emails_domain
    ON emails(domain);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_emails_domain_rev
    ON emails(domain_rev text_pattern_ops);

ANALYZE addresses;
ANALYZE emails;

-- A freshly built index has no visibility-map bits, so the planner prices an
-- index-only count as if every row needs a heap fetch and may prefer a full
-- sequential scan. Vacuuming sets those bits and lets the wildcard counters use
-- the prefix indexes immediately instead of waiting for autovacuum.
VACUUM (ANALYZE) addresses;
VACUUM (ANALYZE) emails;
