-- Rollback Migration 0010: Remove folder_permissions table
DROP INDEX IF EXISTS idx_folder_path;
DROP INDEX IF EXISTS unique_folder_permission;
DROP TABLE IF EXISTS folder_permissions;
DELETE FROM schema_migrations WHERE version = 10;
