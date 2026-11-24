-- Migration: smoother autovacuum for the high-churn tables
-- Date: 2026-11-24
--
-- Addresses are created and deleted constantly (100k+/day on busy instances),
-- so the default 20% vacuum threshold lets dead tuples accumulate and makes
-- plans/cache less predictable. Vacuum/analyze more often on the hot tables.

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
