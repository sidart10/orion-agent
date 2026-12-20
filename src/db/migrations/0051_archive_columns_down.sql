-- ============================================================
-- Migration 0051 DOWN: reverse the archive columns + C2 autopilot extension
-- WFS-f005-archive-cornerstone (F-005 PARA 4th Cornerstone — Archive)
-- ============================================================
--
-- Reverses 0051_archive_columns_up.sql. SQLite supports DROP COLUMN since
-- 3.35.0 (2021) — bundled rusqlite is well past that. The sentinel
-- system-agent row is also removed.
-- ============================================================

-- --- Reverse Part B index/columns -----------------------------------------
DROP INDEX IF EXISTS idx_session_index_is_archived;

ALTER TABLE autopilot_runs DROP COLUMN archive_reason;
ALTER TABLE autopilot_runs DROP COLUMN archive_entity_type;
ALTER TABLE autopilot_runs DROP COLUMN archive_entity_id;
ALTER TABLE autopilots DROP COLUMN archive_days_idle;
ALTER TABLE autopilots DROP COLUMN archive_category;
ALTER TABLE autopilots DROP COLUMN kind;

-- --- Reverse Part A columns ------------------------------------------------
ALTER TABLE conversations DROP COLUMN archived_at;
ALTER TABLE conversations DROP COLUMN is_archived;
ALTER TABLE session_index DROP COLUMN archived_at;
ALTER TABLE session_index DROP COLUMN is_archived;

-- Remove the sentinel system-agent row.
DELETE FROM agents WHERE id = 'agent_system_archive';

-- ============================================================
-- Version stamp removal
-- ============================================================
DELETE FROM schema_migrations WHERE version = 51;
