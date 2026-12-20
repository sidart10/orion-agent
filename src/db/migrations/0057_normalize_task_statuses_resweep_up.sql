-- ============================================================
-- Migration 0057: re-sweep legacy task statuses -> canonical + para_tasks audit
-- project-settings-home-polish
-- ============================================================
--
-- This .sql pair is the Drizzle artifact. The executed path is
-- `applyMigration0057` in src/db/migrations/runner.ts (chained in
-- applyMigrations(); LATEST_MIGRATION_VERSION = 57).
--
-- WHAT: (1) re-applies migration 0034's EXACT legacy->canonical task-status
-- mapping to any para_tasks rows that regrew legacy values after 0034 ran
-- (onboarding.ts re-seeded 'registered'/'completed' on every fresh install /
-- content-version bump until the write-guard landed alongside this migration);
-- (2) adds an AFTER-UPDATE-OF-status audit trigger on para_tasks — migration
-- 0055 covered the three PARA *entity* tables but NOT para_tasks.
--
-- WHY: the canonical 5 (todo|queued|in_progress|done|blocked) are the DB $type
-- and the entire frontend vocabulary. Legacy rows (registered/planned/executing/
-- paused/failed/completed) mis-count as open and silently break status readers.
--
-- FORENSIC BACKUP: every pre-sweep status is snapshotted into
-- _migration_0057_status_backup BEFORE the UPDATEs (mirrors 0054's
-- _migration_0054_path_backup) so the DOWN is a faithful inverse — the UP is
-- lossy (registered+planned collapse to todo; paused+failed to blocked).
--
-- MAPPING (verbatim from migration 0034 — test-pinned by
-- tests/integration/sidecar/status-migration.spec.ts): registered/planned->todo,
-- executing->in_progress, paused/failed->blocked, completed->done, queued
-- unchanged.

CREATE TABLE IF NOT EXISTS _migration_0057_status_backup (
  task_id TEXT PRIMARY KEY,
  old_status TEXT NOT NULL
);

INSERT OR IGNORE INTO _migration_0057_status_backup (task_id, old_status)
SELECT id, status FROM para_tasks
 WHERE status IN ('registered','planned','executing','paused','failed','completed');

UPDATE para_tasks SET status = 'todo' WHERE status = 'registered';
UPDATE para_tasks SET status = 'todo' WHERE status = 'planned';
UPDATE para_tasks SET status = 'in_progress' WHERE status = 'executing';
UPDATE para_tasks SET status = 'blocked' WHERE status IN ('paused', 'failed');
UPDATE para_tasks SET status = 'done' WHERE status = 'completed';

CREATE TRIGGER IF NOT EXISTS trg_para_tasks_status_audit
AFTER UPDATE OF status ON para_tasks
FOR EACH ROW
WHEN old.status IS NOT new.status
BEGIN
  INSERT INTO entity_changes (
    id, entity_id, entity_type, field_name, old_value, new_value,
    change_type, detected_at, source, conversation_id
  ) VALUES (
    lower(hex(randomblob(16))), new.id, 'task', 'status', old.status, new.status,
    'status_change', datetime('now'), 'db_trigger', NULL
  );
END;

INSERT OR IGNORE INTO schema_migrations (version) VALUES (57);
