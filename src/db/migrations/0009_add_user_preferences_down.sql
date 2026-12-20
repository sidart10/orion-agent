-- Rollback Migration 0009: Remove user_preferences table
DROP TABLE IF EXISTS user_preferences;
DELETE FROM schema_migrations WHERE version = 9;
