-- Rollback Migration 0045: Agents + Task Runs (Multica Backend Port — IMPL-000)
-- WFS-multica-backend-port
--
-- Reverses every object created by 0045_agents_and_task_runs_up.sql:
--   • Drop 7 new tables + their indexes
--   • Drop 5 new para_tasks columns + 2 new indexes (DROP COLUMN — SQLite 3.35+)
--   • Restore original seq semantics (rename entity_seq → seq, restore idx_para_tasks_seq)
--   • Drop 2 new session_index columns + 2 new indexes
--   • Drop 2 new triggers
--   • Delete feature_agents_v2 seed row
--   • Remove version stamp
--
-- Requires SQLite 3.35+ for ALTER TABLE ... DROP COLUMN (Tauri bundles 3.45+).

-- ============================================================
-- Section F (rev): Remove feature flag seed
-- ============================================================
DELETE FROM user_preferences WHERE key = 'feature_agents_v2';

-- ============================================================
-- Section E (rev): Drop triggers
-- ============================================================
DROP TRIGGER IF EXISTS para_tasks_render_identifier;
DROP TRIGGER IF EXISTS para_tasks_allocate_seq;

-- ============================================================
-- Section D (rev): session_index columns + indexes
-- ============================================================
DROP INDEX IF EXISTS idx_session_task_run;
DROP INDEX IF EXISTS idx_session_provider;
ALTER TABLE session_index DROP COLUMN para_task_run_id;
ALTER TABLE session_index DROP COLUMN provider;

-- ============================================================
-- Section C (rev): Drop new para_tasks columns + polymorphic index
-- ============================================================
DROP INDEX IF EXISTS idx_tasks_identifier;
DROP INDEX IF EXISTS idx_tasks_assignee_polymorphic;
ALTER TABLE para_tasks DROP COLUMN position;
ALTER TABLE para_tasks DROP COLUMN identifier;
ALTER TABLE para_tasks DROP COLUMN assignee_id;
ALTER TABLE para_tasks DROP COLUMN assignee_type;
ALTER TABLE para_tasks DROP COLUMN seq;

-- ============================================================
-- Section B (rev): Restore per-entity seq column name + index
-- ============================================================
DROP INDEX IF EXISTS idx_para_tasks_entity_seq;
ALTER TABLE para_tasks RENAME COLUMN entity_seq TO seq;
CREATE INDEX IF NOT EXISTS idx_para_tasks_seq ON para_tasks(source_path, seq);

-- ============================================================
-- Section A (rev): Drop 7 new tables
-- Order: respect FK dependencies — drop children before parents.
--   autopilots          → agents (CASCADE)
--   mentions            → polymorphic (no FK, any order)
--   activity_log        → para_tasks (CASCADE, order-independent)
--   para_task_comments  → para_tasks + para_task_runs (SET NULL)
--   task_run_messages   → para_task_runs (CASCADE)
--   para_task_runs      → para_tasks + agents + conversations
--   agents              → standalone
-- ============================================================

DROP INDEX IF EXISTS idx_autopilots_status;
DROP INDEX IF EXISTS idx_autopilots_agent;
DROP TABLE IF EXISTS autopilots;

DROP INDEX IF EXISTS idx_mentions_recipient;
DROP TABLE IF EXISTS mentions;

DROP INDEX IF EXISTS idx_activity_task;
DROP TABLE IF EXISTS activity_log;

DROP INDEX IF EXISTS idx_task_comments_task;
DROP TABLE IF EXISTS para_task_comments;

DROP INDEX IF EXISTS idx_task_run_messages_run;
DROP TABLE IF EXISTS task_run_messages;

DROP INDEX IF EXISTS idx_task_runs_task_status;
DROP INDEX IF EXISTS idx_task_runs_status;
DROP INDEX IF EXISTS idx_task_runs_agent;
DROP INDEX IF EXISTS idx_task_runs_task;
DROP TABLE IF EXISTS para_task_runs;

DROP INDEX IF EXISTS idx_agents_archived;
DROP INDEX IF EXISTS idx_agents_provider;
DROP INDEX IF EXISTS idx_agents_slug;
DROP TABLE IF EXISTS agents;

-- ============================================================
-- Remove version stamp
-- ============================================================
DELETE FROM schema_migrations WHERE version = 45;
