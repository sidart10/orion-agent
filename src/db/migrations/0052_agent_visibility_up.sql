-- ============================================================
-- Migration 0052: agents.visibility column
-- WFS-agent-visibility-prompt-fix (agent visibility — chat picker vs subagent)
-- ============================================================
--
-- Adds a `visibility` column to the `agents` table. Visibility controls which
-- surfaces an agent appears on:
--   'chat'     → pickable in the chat agent-prefix picker only
--   'subagent' → dispatchable as a subagent (Agent/Task, spawn_subagent) only
--   'both'     → both surfaces
--
-- DERIVED column (D7): config.yaml is the source of truth. initLoader
-- re-derives this on every reconcile via resolveVisibility() — UNLIKE the
-- runtime-only columns (is_archived, max_concurrent_runs) which are protected
-- from overwrite. The DEFAULT 'both' is the safe permissive fallback for any
-- row written outside the initLoader path (e.g. the 0051 sentinel system-agent).
--
-- Note: this .sql pair is the Drizzle artifact. The verified executed path is
-- `applyMigration0052` in src/db/migrations/runner.ts.
-- ============================================================

ALTER TABLE agents ADD COLUMN visibility TEXT NOT NULL DEFAULT 'both';

-- ============================================================
-- Version stamp
-- ============================================================
INSERT OR IGNORE INTO schema_migrations (version) VALUES (52);
