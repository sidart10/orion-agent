-- ============================================================
-- Migration 0051: Archive columns + C2 autopilot-pipeline extension
-- WFS-f005-archive-cornerstone (F-005 PARA 4th Cornerstone — Archive)
-- Absorbed from WFS-archive-system::IMPL-001, refreshed for 0037→0051
-- + the C2 autopilot routing.
-- ============================================================
--
-- Part A — session archive (T2 mitigation):
--   Adds is_archived/archived_at to session_index AND conversations. The
--   SessionType enum is UNCHANGED — is_archived is orthogonal to type. The
--   dual-table invariant (orion-session-tables.md) means BOTH tables carry
--   the columns and a session-archive write updates both transactionally.
--
-- Part B — C2 auto-archive routing (Consolidated Constraint #8):
--   Auto-archive does NOT get any standalone rule/candidate tables — it routes
--   entirely through the canonical autopilot pipeline. An auto-archive "rule"
--   is an `autopilots` row with kind='archive'; a "stale candidate" is an
--   `autopilot_runs` row with status='proposed' and archive_entity_* populated.
--   This migration adds the small archive-specific extension columns so those
--   rows are representable.
--
--   agent_id / task_title_template NOT-NULL RELAXATION — DECISION:
--   The `autopilots` table requires agent_id (NOT NULL, FK→agents CASCADE) and
--   task_title_template (NOT NULL). An archive rule has neither. SQLite cannot
--   ALTER COLUMN to drop a NOT NULL constraint — doing so would require a full
--   `autopilots` table rebuild (CREATE new / copy / drop / rename), faithfully
--   recreating the FK, both indexes, and the status/concurrency_policy CHECK
--   constraints, risking corruption of existing autopilot rows. That is the
--   HIGHEST blast-radius option.
--
--   Instead we take the LOWER blast-radius path: seed ONE sentinel
--   system-agent row (`agent_system_archive`) and use a fixed sentinel
--   template string for archive-rule rows. The existing `autopilots` schema
--   is left COMPLETELY unchanged — no table rebuild, FK satisfied by the
--   sentinel row, all CHECK constraints and the assert_auto_opt_in gate
--   intact. archive.rs writes archive rules with
--   agent_id='agent_system_archive' + task_title_template='[archive-rule]'.
--
-- Note: this .sql pair is the Drizzle artifact. The verified executed path
-- is `applyMigration0051` in src/db/migrations/runner.ts.
-- ============================================================

-- --- Part A: session archive columns (T2 mitigation) -----------------------
ALTER TABLE session_index ADD COLUMN is_archived INTEGER NOT NULL DEFAULT 0;
ALTER TABLE session_index ADD COLUMN archived_at TEXT;
ALTER TABLE conversations ADD COLUMN is_archived INTEGER NOT NULL DEFAULT 0;
ALTER TABLE conversations ADD COLUMN archived_at TEXT;

-- Partial index — only the (small) archived set is indexed.
CREATE INDEX IF NOT EXISTS idx_session_index_is_archived
  ON session_index(is_archived) WHERE is_archived = 1;

-- --- Part B: C2 autopilot-pipeline extension -------------------------------
-- Discriminator: 'task' (existing autopilots) vs 'archive' (auto-archive rules).
ALTER TABLE autopilots ADD COLUMN kind TEXT NOT NULL DEFAULT 'task';
-- Archive-rule config (NULL for kind='task' rows).
ALTER TABLE autopilots ADD COLUMN archive_category TEXT;
ALTER TABLE autopilots ADD COLUMN archive_days_idle INTEGER;
-- Archive-candidate fields on autopilot_runs (NULL for task-centric runs).
ALTER TABLE autopilot_runs ADD COLUMN archive_entity_id TEXT;
ALTER TABLE autopilot_runs ADD COLUMN archive_entity_type TEXT;
ALTER TABLE autopilot_runs ADD COLUMN archive_reason TEXT;

-- Sentinel system-agent — satisfies the autopilots.agent_id NOT-NULL FK for
-- archive-rule rows without a table rebuild (see decision above). INSERT OR
-- IGNORE so re-runs and a real backfilled agent of the same id never collide.
--
-- KEEP IN SYNC: the sentinel agent id 'agent_system_archive' and the rule
-- title '[archive-rule]' are also defined as constants in
--   * src-tauri/src/commands/archive.rs  (ARCHIVE_SENTINEL_AGENT_ID /
--     ARCHIVE_RULE_TITLE_SENTINEL)
--   * src/db/migrations/runner.ts        (ARCHIVE_SENTINEL_AGENT_ID)
-- There is no shared constant mechanism across the Rust ⇄ TS ⇄ SQL boundary;
-- a typo in any one silently breaks the archive-rule FK linkage.
INSERT OR IGNORE INTO agents (id, name, slug, description, source_path, provider)
VALUES ('agent_system_archive', 'Archive (system)', 'system-archive',
        'System sentinel agent for auto-archive rules. Not dispatchable.',
        '<system>/archive', 'claude_sdk');

-- ============================================================
-- Version stamp
-- ============================================================
INSERT OR IGNORE INTO schema_migrations (version) VALUES (51);
