-- Rollback Migration 0003
-- NOTE: SQLite doesn't support DROP COLUMN directly.
-- For a proper rollback, we'd need to recreate the tables.
-- This is a documentation placeholder - in practice, we don't rollback.

DELETE FROM schema_migrations WHERE version = 3;
