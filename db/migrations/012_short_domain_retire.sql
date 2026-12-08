-- Migration: short-domain pool - a domain the check keeps finding gone is disabled for good
-- Date: 2026-12-08
--
-- gone_streak is how many checks in a row found no MX record, or no such
-- domain; any other answer (the records point here again, or they point
-- somewhere else) starts it at zero, and a lookup that got no answer leaves
-- it as it is. Once it reaches shortmail.mx_gone_disable_after (15 unless
-- the config says otherwise) the check disables the domain for good and sets
-- retired_at: from then on the domain is like one the operator switched off
-- (not checked, listed and counted as disabled, switched on again only by
-- hand, which clears both columns).
--
-- On PostgreSQL 11+ the new columns are a metadata change: the table is not
-- rewritten and nothing is locked for more than an instant.
--
--   docker compose exec -T postgres psql -U tempmail -d tempmail \
--     < db/migrations/012_short_domain_retire.sql
--
-- Safe to run before the 1.10.0 containers start: the earlier version
-- ignores the new columns. Run it before them, or at once after: the 1.10.0
-- API reads the columns in every request of the module and in every round of
-- the check, and answers 503 (the panel says why) until they are there.
ALTER TABLE short_domains
    ADD COLUMN IF NOT EXISTS gone_streak SMALLINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS retired_at TIMESTAMP NULL;

-- A domain the check has switched off whose last check found no MX record or
-- no such domain has one such check on record: the count starts there. (The
-- checks before it were not counted; the next 14 - or whatever the setting
-- says, less one - are.) A domain with any other answer behind it starts at
-- zero, and a domain the operator switched off is not the check's to count.
UPDATE short_domains
   SET gone_streak = 1
 WHERE auto_disabled AND check_error IN ('no MX records', 'domain does not exist');

COMMENT ON COLUMN short_domains.gone_streak IS 'How many checks in a row found no MX record or no such domain; any other answer starts it over (set by the API)';
COMMENT ON COLUMN short_domains.retired_at IS 'When the automatic MX check disabled the domain for good, because gone_streak reached shortmail.mx_gone_disable_after (NULL while it did not; cleared when the operator switches the domain on)';
