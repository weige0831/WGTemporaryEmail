-- Migration: drop redundant / unused indexes on the hot path
-- Date: 2026-11-23
--
-- addresses.email and addresses.token already have unique indexes created by
-- the UNIQUE constraints (addresses_email_key / addresses_token_key). The
-- non-unique duplicates only add a second index write to every address insert.
--
-- email_recipients.is_read has never been used by the planner: unread queries
-- start from the address index and filter the few matching recipient rows.

DROP INDEX CONCURRENTLY IF EXISTS idx_addresses_token;
DROP INDEX CONCURRENTLY IF EXISTS idx_addresses_email;
DROP INDEX CONCURRENTLY IF EXISTS idx_email_recipients_is_read;

ANALYZE addresses;
ANALYZE email_recipients;
