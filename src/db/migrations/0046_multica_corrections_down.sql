-- Rollback Migration 0046: Multica Backend Port — Round 1 Corrections
-- WFS-multica-backend-port
--
-- Reverses every change made by 0046_multica_corrections_up.sql:
--   • Restore activity_log table + index
--   • Drop para_task_comments.parent_id + index
--   • Restore para_tasks.position TEXT column (nullable)
--   • Restore session_index.para_task_run_id + index
--   • Drop autopilot_triggers + autopilot_runs tables
--   • Restore autopilots.trigger_kind / cron_expression / webhook_token / last_fired_at columns
--     (data migration reverse: copy from autopilot_triggers back into autopilots)
--   • Drop autopilots.concurrency_policy column
--   • Remove version 46 stamp
--
-- Requires SQLite 3.35+ for ALTER TABLE ... DROP COLUMN.

-- ============================================================
-- C2 (rev): Restore columns on autopilots BEFORE dropping autopilot_triggers
-- so the reverse data migration can read from the soon-to-be-dropped table.
-- ============================================================
ALTER TABLE autopilots ADD COLUMN trigger_kind TEXT
    CHECK (trigger_kind IN ('schedule', 'webhook', 'mention'));
ALTER TABLE autopilots ADD COLUMN cron_expression TEXT;
ALTER TABLE autopilots ADD COLUMN webhook_token TEXT;
ALTER TABLE autopilots ADD COLUMN last_fired_at TEXT;

-- Reverse data migration — pick the oldest trigger per autopilot as the canonical
-- (lossy: if an autopilot had multiple triggers, only the first is preserved)
UPDATE autopilots
SET trigger_kind = (
        SELECT kind FROM autopilot_triggers
        WHERE autopilot_id = autopilots.id
        ORDER BY created_at ASC LIMIT 1
    ),
    cron_expression = (
        SELECT cron_expression FROM autopilot_triggers
        WHERE autopilot_id = autopilots.id
        ORDER BY created_at ASC LIMIT 1
    ),
    webhook_token = (
        SELECT webhook_token FROM autopilot_triggers
        WHERE autopilot_id = autopilots.id
        ORDER BY created_at ASC LIMIT 1
    ),
    last_fired_at = (
        SELECT last_fired_at FROM autopilot_triggers
        WHERE autopilot_id = autopilots.id
        ORDER BY created_at ASC LIMIT 1
    );

-- Drop new tables + their indexes
DROP INDEX IF EXISTS idx_autopilot_runs_task;
DROP INDEX IF EXISTS idx_autopilot_runs_status;
DROP INDEX IF EXISTS idx_autopilot_runs_autopilot;
DROP TABLE IF EXISTS autopilot_runs;

DROP INDEX IF EXISTS idx_autopilot_triggers_next_run;
DROP INDEX IF EXISTS idx_autopilot_triggers_autopilot;
DROP TABLE IF EXISTS autopilot_triggers;

ALTER TABLE autopilots DROP COLUMN concurrency_policy;

-- ============================================================
-- M1 (rev): Restore session_index.para_task_run_id
-- ============================================================
ALTER TABLE session_index ADD COLUMN para_task_run_id TEXT
    REFERENCES para_task_runs(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_session_task_run ON session_index(para_task_run_id);

-- ============================================================
-- C3 (rev): Restore para_tasks.position TEXT
-- ============================================================
ALTER TABLE para_tasks ADD COLUMN position TEXT;

-- ============================================================
-- M2 (rev): Drop para_task_comments.parent_id + index
-- ============================================================
DROP INDEX IF EXISTS idx_task_comments_parent;
ALTER TABLE para_task_comments DROP COLUMN parent_id;

-- ============================================================
-- C1 (rev): Restore activity_log table + index
-- ============================================================
CREATE TABLE IF NOT EXISTS activity_log (
    id TEXT PRIMARY KEY,
    task_id TEXT REFERENCES para_tasks(id) ON DELETE CASCADE,
    actor_type TEXT NOT NULL CHECK (actor_type IN ('user', 'agent', 'system')),
    actor_id TEXT,
    action TEXT NOT NULL,
    details_json TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_activity_task ON activity_log(task_id, created_at);

-- ============================================================
-- Remove version stamp
-- ============================================================
DELETE FROM schema_migrations WHERE version = 46;
