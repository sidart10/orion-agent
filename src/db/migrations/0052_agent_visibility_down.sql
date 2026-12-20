-- ============================================================
-- Migration 0052 DOWN: reverse the agents.visibility column
-- WFS-agent-visibility-prompt-fix (agent visibility — chat picker vs subagent)
-- ============================================================
--
-- Reverses 0052_agent_visibility_up.sql. SQLite supports DROP COLUMN since
-- 3.35.0 (2021); the bundled better-sqlite3 reports 3.51.3, so a plain
-- DROP COLUMN is safe — no table rebuild needed (same convention as 0051).
-- ============================================================

ALTER TABLE agents DROP COLUMN visibility;

-- ============================================================
-- Version stamp removal
-- ============================================================
DELETE FROM schema_migrations WHERE version = 52;
