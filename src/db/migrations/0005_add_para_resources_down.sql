-- Migration 0005 DOWN: Remove PARA Resources table
-- Rollback for Issue #1a

DROP INDEX IF EXISTS idx_para_resources_updated;
DROP INDEX IF EXISTS idx_para_resources_category;
DROP INDEX IF EXISTS idx_para_resources_status;
DROP TABLE IF EXISTS para_resources;

DELETE FROM schema_migrations WHERE version = 5;
