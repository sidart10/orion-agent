-- ============================================================
-- Migration 0048 ROLLBACK: cron_telemetry table
-- WFS-bg-services-consolidation-2026-05-01, IMPL-011
-- ============================================================
--
-- Drops the ambient-cost telemetry table. Safe to re-run — DROP IF EXISTS
-- is idempotent. After rollback the per-stage background-task rows
-- gracefully degrade to "No runs yet" (the React component reads the
-- read-path command and tolerates an empty array).

DROP INDEX IF EXISTS idx_cron_telemetry_stage_started;
DROP TABLE IF EXISTS cron_telemetry;

-- Version stamp rollback
DELETE FROM schema_migrations WHERE version = 48;
