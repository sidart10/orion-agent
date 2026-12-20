-- Rollback Migration 0015: Remove cron tables
DROP TABLE IF EXISTS cron_runs;
DROP TABLE IF EXISTS cron_jobs;
DELETE FROM schema_migrations WHERE version = 15;
