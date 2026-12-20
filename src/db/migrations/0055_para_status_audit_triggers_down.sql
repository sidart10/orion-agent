-- ============================================================
-- Migration 0055 DOWN: drop the PARA status-change audit triggers
-- orion-fresh-start-phase1
-- ============================================================
--
-- Faithful inverse of 0055_para_status_audit_triggers_up.sql. Drops the three
-- AFTER-UPDATE-OF-status triggers and removes the version-55 stamp. Existing
-- `entity_changes` audit rows are NOT removed — they are a historical record;
-- DOWN only removes the trigger mechanism, not the data it already captured.
-- ============================================================

DROP TRIGGER IF EXISTS trg_para_projects_status_audit;
DROP TRIGGER IF EXISTS trg_para_areas_status_audit;
DROP TRIGGER IF EXISTS trg_para_resources_status_audit;

-- ============================================================
-- Version stamp removal
-- ============================================================
DELETE FROM schema_migrations WHERE version = 55;
