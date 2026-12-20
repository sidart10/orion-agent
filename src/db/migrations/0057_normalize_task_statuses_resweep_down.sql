-- ============================================================
-- Migration 0057 DOWN: restore pre-sweep task statuses + drop the audit trigger
-- project-settings-home-polish
-- ============================================================
--
-- Artifact-only inverse (runner.ts has no down path — matches the 0054/0055
-- convention). Restores para_tasks.status from the forensic backup snapshot,
-- drops the para_tasks status-audit trigger, then drops the backup table.
--
-- Rows never snapshotted (already-canonical at UP time) are left untouched.

UPDATE para_tasks
   SET status = (
     SELECT old_status FROM _migration_0057_status_backup b
      WHERE b.task_id = para_tasks.id
   )
 WHERE id IN (SELECT task_id FROM _migration_0057_status_backup);

DROP TRIGGER IF EXISTS trg_para_tasks_status_audit;

DROP TABLE IF EXISTS _migration_0057_status_backup;

DELETE FROM schema_migrations WHERE version = 57;
