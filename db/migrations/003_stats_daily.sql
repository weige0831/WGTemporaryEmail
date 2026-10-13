-- Migration: daily counters for the statistics panel
-- Date: 2026-10-14
-- Description: Cleanup deletes addresses and emails, so "how many were created
--              or received last month" cannot be answered from the live tables.
--              These counters are incremented as the events happen and survive
--              the rows they describe.
--
--              The backfill below can only see rows that still exist; counters
--              are complete from this migration onward.

CREATE TABLE IF NOT EXISTS stats_daily (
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

-- Backfill from surviving rows (best effort, idempotent).
INSERT INTO stats_daily (day, addresses_created, permanent_created, emails_received,
                         permanent_emails_received, bytes_received)
SELECT
    a.day,
    SUM(a.temp)::int,
    SUM(a.permanent)::int,
    0, 0, 0
FROM (
    SELECT created_at::date AS day,
           CASE WHEN address_type = 'permanent' THEN 0 ELSE 1 END AS temp,
           CASE WHEN address_type = 'permanent' THEN 1 ELSE 0 END AS permanent
    FROM addresses
) a
GROUP BY a.day
ON CONFLICT (day) DO UPDATE SET
    addresses_created = GREATEST(stats_daily.addresses_created, EXCLUDED.addresses_created),
    permanent_created = GREATEST(stats_daily.permanent_created, EXCLUDED.permanent_created);

INSERT INTO stats_daily (day, emails_received, permanent_emails_received, bytes_received)
SELECT
    e.day,
    COUNT(*)::int,
    COALESCE(SUM(e.permanent_hits), 0)::int,
    COALESCE(SUM(e.size_bytes), 0)::bigint
FROM (
    SELECT m.received_at::date AS day,
           m.size_bytes,
           (SELECT COUNT(*) FROM email_recipients er
              JOIN addresses ad ON ad.id = er.address_id
             WHERE er.email_id = m.id AND ad.address_type = 'permanent') AS permanent_hits
    FROM emails m
) e
GROUP BY e.day
ON CONFLICT (day) DO UPDATE SET
    emails_received = GREATEST(stats_daily.emails_received, EXCLUDED.emails_received),
    permanent_emails_received = GREATEST(stats_daily.permanent_emails_received, EXCLUDED.permanent_emails_received),
    bytes_received = GREATEST(stats_daily.bytes_received, EXCLUDED.bytes_received);
