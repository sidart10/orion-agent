-- Migration 0023: Add execution_mode and recipe fields to cron_jobs
-- Enables hybrid execution: 'agent' (full Claude agent) or 'recipe' (focused tool call)
ALTER TABLE cron_jobs ADD COLUMN execution_mode TEXT NOT NULL DEFAULT 'agent'
  CHECK (execution_mode IN ('agent', 'recipe'));
ALTER TABLE cron_jobs ADD COLUMN recipe_slug TEXT;
ALTER TABLE cron_jobs ADD COLUMN recipe_inputs TEXT DEFAULT '{}';
