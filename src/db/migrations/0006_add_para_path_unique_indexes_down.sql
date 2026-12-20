-- Migration 0006 Rollback: Remove unique indexes on path columns
-- P0 Issue #1: Required for ON CONFLICT(path) upsert pattern

DROP INDEX IF EXISTS idx_para_projects_path;
DROP INDEX IF EXISTS idx_para_areas_path;
DROP INDEX IF EXISTS idx_para_resources_path;
DROP INDEX IF EXISTS idx_para_inbox_path;
DROP INDEX IF EXISTS idx_para_contacts_path;

DELETE FROM schema_migrations WHERE version = 6;
