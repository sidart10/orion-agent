-- Migration 0015: Add cron_jobs and cron_runs tables
-- Background task scheduling for Orion Butler

CREATE TABLE IF NOT EXISTS cron_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  schedule_kind TEXT NOT NULL CHECK (schedule_kind IN ('at', 'every', 'cron')),
  schedule_config TEXT NOT NULL,
  payload TEXT NOT NULL,
  project_id TEXT,
  area_id TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  delete_after_run INTEGER NOT NULL DEFAULT 0,
  next_run_at TEXT,
  last_run_at TEXT,
  last_status TEXT CHECK (last_status IN ('ok', 'error', 'skipped', 'timeout')),
  last_error TEXT,
  last_duration_ms INTEGER,
  consecutive_errors INTEGER DEFAULT 0,
  running_at_ms INTEGER,
  permission_mode TEXT NOT NULL DEFAULT 'restricted' CHECK (permission_mode IN ('restricted', 'preapproved')),
  approved_tools TEXT NOT NULL DEFAULT '[]',
  max_budget_usd TEXT,
  max_consecutive_errors INTEGER DEFAULT 10,
  timeout_seconds INTEGER DEFAULT 600,
  created_by TEXT NOT NULL DEFAULT 'user' CHECK (created_by IN ('user', 'agent')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- cron_jobs indexes
CREATE INDEX IF NOT EXISTS idx_cron_jobs_enabled ON cron_jobs (enabled);
CREATE INDEX IF NOT EXISTS idx_cron_jobs_next_run ON cron_jobs (next_run_at);
CREATE INDEX IF NOT EXISTS idx_cron_jobs_project ON cron_jobs (project_id);
CREATE INDEX IF NOT EXISTS idx_cron_jobs_area ON cron_jobs (area_id);

CREATE TABLE IF NOT EXISTS cron_runs (
  id TEXT PRIMARY KEY NOT NULL,
  job_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  completed_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('ok', 'error', 'skipped', 'timeout', 'running')),
  error TEXT,
  duration_ms INTEGER,
  sdk_session_id TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  cost_usd TEXT,
  summary TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (job_id) REFERENCES cron_jobs (id) ON DELETE CASCADE
);

-- cron_runs indexes
CREATE INDEX IF NOT EXISTS idx_cron_runs_job ON cron_runs (job_id);
CREATE INDEX IF NOT EXISTS idx_cron_runs_status ON cron_runs (status);
CREATE INDEX IF NOT EXISTS idx_cron_runs_started ON cron_runs (started_at);

-- Record migration version
INSERT OR IGNORE INTO schema_migrations (version, name, applied_at)
VALUES (15, '0015_add_cron_tables', datetime('now'));
