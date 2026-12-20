-- ============================================================
-- Migration 0054 DOWN: reverse the PARA entity path FILE -> DIR re-value
-- orion-fresh-start-phase1 (VAL-1D)
-- ============================================================
--
-- Faithful inverse of 0054_para_path_file_to_dir_up.sql. UP snapshotted the
-- pre-image (table, id, old FILE path) of every row it re-valued into
-- `_migration_0054_path_backup`. DOWN restores each `path` from that snapshot,
-- keyed by id, then drops the backup table and removes the version-54 stamp.
--
-- Because restoration is driven by the recorded snapshot (NOT a blind suffix
-- append), this DOWN:
--   - restores a legacy `<dir>/_meta.yaml` row exactly,
--   - restores a future `<dir>/index.md` row to `index.md` (not `_meta.yaml`),
--   - leaves an already-dir row (never snapshotted) UNTOUCHED — no corruption,
--   - never touches `id` (zero id corruption).
--
-- Restore must run BEFORE the backup table is dropped. The correlated UPDATE
-- only re-values rows that have a matching backup entry, so a row UP did not
-- change is not re-valued.
-- ============================================================

UPDATE para_projects
   SET path = (SELECT b.old_path FROM _migration_0054_path_backup b
                WHERE b.entity_table = 'para_projects' AND b.id = para_projects.id)
 WHERE id IN (SELECT id FROM _migration_0054_path_backup WHERE entity_table = 'para_projects');

UPDATE para_areas
   SET path = (SELECT b.old_path FROM _migration_0054_path_backup b
                WHERE b.entity_table = 'para_areas' AND b.id = para_areas.id)
 WHERE id IN (SELECT id FROM _migration_0054_path_backup WHERE entity_table = 'para_areas');

UPDATE para_resources
   SET path = (SELECT b.old_path FROM _migration_0054_path_backup b
                WHERE b.entity_table = 'para_resources' AND b.id = para_resources.id)
 WHERE id IN (SELECT id FROM _migration_0054_path_backup WHERE entity_table = 'para_resources');

-- Snapshot consumed — drop it.
DROP TABLE IF EXISTS _migration_0054_path_backup;

-- ============================================================
-- Version stamp removal
-- ============================================================
DELETE FROM schema_migrations WHERE version = 54;
