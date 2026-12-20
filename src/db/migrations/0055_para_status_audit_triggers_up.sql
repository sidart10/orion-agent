-- ============================================================
-- Migration 0055: PARA entity status-change audit triggers
-- orion-fresh-start-phase1
-- ============================================================
--
-- This .sql pair is the Drizzle artifact. The executed path is
-- `applyMigration0055` in src/db/migrations/runner.ts (chained in
-- applyMigrations(); LATEST_MIGRATION_VERSION = 55).
--
-- WHAT: three AFTER-UPDATE-OF-status triggers (one per PARA entity table —
-- para_projects, para_areas, para_resources) that INSERT a `status_change` row
-- into `entity_changes` whenever a row's `status` actually changes.
--
-- WHY: a regression mass-archived projects/areas via a raw-SQL
-- `UPDATE para_* SET status='archived'` that bypassed EVERY app code path and
-- left NO audit trail. A DB trigger fires for ALL connections — including a raw
-- `sqlite3` shell or an external tool — so ANY future status drift leaves a
-- traceable fingerprint with source='db_trigger'.
--
-- DOUBLE-AUDIT (intentional): an app-side archive now produces BOTH a
-- source='system' row (from the Rust path) AND a source='db_trigger' row (from
-- this trigger). Distinct `source` values keep them distinguishable. A raw-SQL /
-- external write produces ONLY the db_trigger row — that lone row IS the drift
-- fingerprint.
--
-- SCHEMA NOTE: the trigger's ON-table (para_*) exists by migration 0055. The
-- INSERT target (`entity_changes`) is created by the Rust init path
-- (src-tauri/src/memory/schema.rs) and resolved at trigger-FIRE time, not at
-- CREATE-TRIGGER time. CREATE TRIGGER IF NOT EXISTS keeps this idempotent.
--
-- entity_type literals match the entity_changes convention: 'project' / 'area'
-- / 'resource'. id = lower(hex(randomblob(16))) — a 32-char hex (uuid-without-
-- dashes), generated inside the trigger so every row is unique.
-- ============================================================

CREATE TRIGGER IF NOT EXISTS trg_para_projects_status_audit
AFTER UPDATE OF status ON para_projects
FOR EACH ROW
WHEN old.status IS NOT new.status
BEGIN
  INSERT INTO entity_changes (
    id, entity_id, entity_type, field_name, old_value, new_value,
    change_type, detected_at, source, conversation_id
  ) VALUES (
    lower(hex(randomblob(16))), new.id, 'project', 'status', old.status, new.status,
    'status_change', datetime('now'), 'db_trigger', NULL
  );
END;

CREATE TRIGGER IF NOT EXISTS trg_para_areas_status_audit
AFTER UPDATE OF status ON para_areas
FOR EACH ROW
WHEN old.status IS NOT new.status
BEGIN
  INSERT INTO entity_changes (
    id, entity_id, entity_type, field_name, old_value, new_value,
    change_type, detected_at, source, conversation_id
  ) VALUES (
    lower(hex(randomblob(16))), new.id, 'area', 'status', old.status, new.status,
    'status_change', datetime('now'), 'db_trigger', NULL
  );
END;

CREATE TRIGGER IF NOT EXISTS trg_para_resources_status_audit
AFTER UPDATE OF status ON para_resources
FOR EACH ROW
WHEN old.status IS NOT new.status
BEGIN
  INSERT INTO entity_changes (
    id, entity_id, entity_type, field_name, old_value, new_value,
    change_type, detected_at, source, conversation_id
  ) VALUES (
    lower(hex(randomblob(16))), new.id, 'resource', 'status', old.status, new.status,
    'status_change', datetime('now'), 'db_trigger', NULL
  );
END;

-- ============================================================
-- Version stamp
-- ============================================================
INSERT OR IGNORE INTO schema_migrations (version) VALUES (55);
