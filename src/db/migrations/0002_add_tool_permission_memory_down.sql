-- Rollback migration 0002
DROP INDEX IF EXISTS idx_tool_memory_lookup;
DROP TABLE IF EXISTS tool_permission_memory;

-- Remove schema version
DELETE FROM schema_migrations WHERE version = 2;
