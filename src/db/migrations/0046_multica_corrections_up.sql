-- Migration 0046: Multica Backend Port — Round 1 Multi-CLI Corrections
-- WFS-multica-backend-port
--
-- Applies the 5 Codex-anchored corrections from
-- .workflow/.multi-cli-plan/MCP-multica-backend-port-2026-04-21/rounds/1/synthesis.json
-- onto the schema landed by migration 0045. See §15 of
-- thoughts/shared/plans/PLAN-multica-backend-port.md for full decision log.
--
-- Corrections applied:
--   C1: DROP activity_log table  (derive from para_task_runs + system comments)
--   C2: Split autopilots → autopilots + autopilot_triggers + autopilot_runs
--       (data-preserving migration for any existing autopilots rows)
--   C3: DROP para_tasks.position + associated logic   (reuse paraTasks.sortOrder INTEGER at paraTasks.ts:112)
--   M1: DROP session_index.para_task_run_id           (bind via para_task_runs.conversation_id only)
--   M2: ADD  para_task_comments.parent_id TEXT NULL   (schema-ready for threading; UI flat in v1)
--
-- Correction 4 (hybrid flush policy for task_run_messages) is a runtime
-- behavior change, not a schema change — implemented in
-- src-tauri/sidecar/tasks/message-log.mjs. No migration needed.
--
-- Requires SQLite 3.35+ for ALTER TABLE ... DROP COLUMN (Tauri bundles 3.45+).
-- Idempotent via IF EXISTS / IF NOT EXISTS guards.

-- ============================================================
-- C1: Drop activity_log table (duplicates para_task_runs.status + system-kind comments)
-- ============================================================
DROP INDEX IF EXISTS idx_activity_task;
DROP TABLE IF EXISTS activity_log;

-- ============================================================
-- M2: Add para_task_comments.parent_id (NULL in v1, UI stays flat)
-- ============================================================
ALTER TABLE para_task_comments ADD COLUMN parent_id TEXT
    REFERENCES para_task_comments(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_task_comments_parent ON para_task_comments(parent_id);

-- ============================================================
-- C3: Drop para_tasks.position TEXT (reuse existing sortOrder INTEGER)
-- ============================================================
ALTER TABLE para_tasks DROP COLUMN position;
-- Note: No corresponding index to drop — 0045 did not create one on position.

-- ============================================================
-- M1: Drop session_index.para_task_run_id (dual FK path eliminated)
-- ============================================================
DROP INDEX IF EXISTS idx_session_task_run;
ALTER TABLE session_index DROP COLUMN para_task_run_id;

-- ============================================================
-- C2: Split autopilots into 3 tables (data-preserving)
-- ============================================================

-- C2.1: Create autopilot_triggers (the "when" — 1:N from autopilot)
CREATE TABLE IF NOT EXISTS autopilot_triggers (
    id TEXT PRIMARY KEY,
    autopilot_id TEXT NOT NULL REFERENCES autopilots(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('schedule', 'webhook', 'mention', 'api')),
    enabled INTEGER NOT NULL DEFAULT 1,
    cron_expression TEXT,
    timezone TEXT DEFAULT 'UTC',
    next_run_at TEXT,
    webhook_token TEXT,
    label TEXT,
    last_fired_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_autopilot_triggers_autopilot ON autopilot_triggers(autopilot_id);
CREATE INDEX IF NOT EXISTS idx_autopilot_triggers_next_run ON autopilot_triggers(next_run_at)
    WHERE enabled = 1 AND kind = 'schedule';

-- C2.2: Create autopilot_runs (PROPOSAL STORAGE + execution record)
-- This is the AI-WITH-YOU seam: proposals live here, NEVER in para_tasks.
CREATE TABLE IF NOT EXISTS autopilot_runs (
    id TEXT PRIMARY KEY,
    autopilot_id TEXT NOT NULL REFERENCES autopilots(id) ON DELETE CASCADE,
    trigger_id TEXT REFERENCES autopilot_triggers(id) ON DELETE SET NULL,
    source TEXT NOT NULL CHECK (source IN ('schedule', 'manual', 'webhook', 'api', 'mention')),
    status TEXT NOT NULL DEFAULT 'proposed'
        CHECK (status IN ('proposed', 'accepted', 'dismissed', 'auto_enqueued', 'running', 'completed', 'failed', 'skipped')),
    proposed_title TEXT NOT NULL,
    proposed_notes TEXT,
    task_id TEXT REFERENCES para_tasks(id) ON DELETE SET NULL,
    task_run_id TEXT REFERENCES para_task_runs(id) ON DELETE SET NULL,
    triggered_at TEXT NOT NULL DEFAULT (datetime('now')),
    decided_at TEXT,
    completed_at TEXT,
    error TEXT
);
CREATE INDEX IF NOT EXISTS idx_autopilot_runs_autopilot ON autopilot_runs(autopilot_id);
CREATE INDEX IF NOT EXISTS idx_autopilot_runs_status ON autopilot_runs(status);
CREATE INDEX IF NOT EXISTS idx_autopilot_runs_task ON autopilot_runs(task_id);

-- C2.3: Data migration — promote existing autopilots.trigger_kind/cron_expression/
--       webhook_token/last_fired_at rows into autopilot_triggers rows.
--       Uses autopilot id as deterministic trigger id prefix for idempotency.
INSERT INTO autopilot_triggers (
    id, autopilot_id, kind, enabled, cron_expression, webhook_token,
    last_fired_at, created_at, updated_at
)
SELECT
    'atrig_' || id,
    id,
    trigger_kind,
    1,
    cron_expression,
    webhook_token,
    last_fired_at,
    created_at,
    updated_at
FROM autopilots
WHERE NOT EXISTS (
    SELECT 1 FROM autopilot_triggers WHERE autopilot_id = autopilots.id
);

-- C2.4: Drop migrated columns from autopilots + add new concurrency_policy column
ALTER TABLE autopilots DROP COLUMN trigger_kind;
ALTER TABLE autopilots DROP COLUMN cron_expression;
ALTER TABLE autopilots DROP COLUMN webhook_token;
ALTER TABLE autopilots DROP COLUMN last_fired_at;

ALTER TABLE autopilots ADD COLUMN concurrency_policy TEXT NOT NULL DEFAULT 'skip'
    CHECK (concurrency_policy IN ('skip', 'queue', 'replace'));

-- ============================================================
-- Version stamp
-- ============================================================
INSERT OR IGNORE INTO schema_migrations (version) VALUES (46);
