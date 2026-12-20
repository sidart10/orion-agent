-- Rollback Migration 0011: Remove project_id index
DROP INDEX IF EXISTS idx_conversations_project;
DELETE FROM schema_migrations WHERE version = 11;
