-- Migration 0036: Cross-project feed indexes
-- IMPL-011 (WFS-command-center-session-tools, Phase 5)
--
-- Adds 3 composite indexes to accelerate `queries.crossProjectFeed`,
-- which UNIONs rows from para_tasks (activity log), session_index, and
-- cron_jobs scoped by project_id and sorted by recency.
--
-- All three are CREATE INDEX IF NOT EXISTS so the migration is idempotent
-- and safe to re-run on databases where partial indexes may already exist.
--
-- Column verification (2026-04-19):
--   para_tasks.project_id    + para_tasks.updated_at      → both confirmed in paraTasks.ts
--   session_index.project_id → JOINs through conversations.project_id (no direct column)
--                              so we keep the existing idx_session_index_active recency
--                              index and rely on conversations.project_id JOIN; the
--                              compensating index here covers conversations(project_id).
--   cron_jobs.project_id     + cron_jobs.next_run_at      → both confirmed in cron.ts

CREATE INDEX IF NOT EXISTS idx_para_tasks_project_updated
  ON para_tasks(project_id, updated_at DESC);

-- session_index has no project_id column directly; project linkage is on conversations.
-- Index conversations(project_id, last_message_at) so the JOIN-side filter is fast.
CREATE INDEX IF NOT EXISTS idx_conversations_project_last_message
  ON conversations(project_id, last_message_at DESC);

CREATE INDEX IF NOT EXISTS idx_cron_jobs_project_next
  ON cron_jobs(project_id, next_run_at DESC);
