DROP INDEX IF EXISTS idx_tool_access_scope;
DROP INDEX IF EXISTS idx_tool_access_lookup;
DROP TABLE IF EXISTS tool_access_rules;
DELETE FROM schema_migrations WHERE version = 60;
