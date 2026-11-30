-- Migration: short-domain pool - automatic disable on a wrong MX
-- Date: 2026-11-27
--
-- Marks the domains the automatic MX check switched off, so that the check
-- (and only it, or the operator) can tell them from domains the operator
-- switched off. On PostgreSQL 11+ the new column is a metadata change: the
-- table is not rewritten and nothing is locked for more than an instant.
--
--   docker compose exec -T postgres psql -U tempmail -d tempmail \
--     < db/migrations/010_short_domain_auto_disable.sql
--
-- Domains the earlier check left switched ON with a wrong MX ("MX failed",
-- switch still on) are exactly what this column stands for: they are marked
-- here, so they count as switched off and are switched back on by the check
-- once their records point here again. Domains the operator switched off are
-- not touched.
ALTER TABLE short_domains ADD COLUMN IF NOT EXISTS auto_disabled BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE short_domains
   SET enabled = FALSE, auto_disabled = TRUE
 WHERE enabled AND NOT mx_ok AND checked_at IS NOT NULL;

COMMENT ON COLUMN short_domains.auto_disabled IS 'TRUE while the automatic MX check keeps this domain switched off (cleared by a passing check or by the operator)';
