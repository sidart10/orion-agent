-- Migration 0025: Add services column to cron_jobs
-- Display-only JSON array of service slugs (e.g., ["gmail", "googlesheets"])
-- Used for dashboard icons. Not used for permissions.
ALTER TABLE cron_jobs ADD COLUMN services TEXT DEFAULT '[]';
