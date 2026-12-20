-- Migration 0008 DOWN: Remove slash_commands registry table
-- Rollback for Epic A5.7

DROP INDEX IF EXISTS idx_commands_category_priority;
DROP INDEX IF EXISTS idx_commands_enabled;
DROP INDEX IF EXISTS idx_commands_source;
DROP INDEX IF EXISTS unique_command_name;
DROP TABLE IF EXISTS slash_commands;

DELETE FROM schema_migrations WHERE version = 8;
