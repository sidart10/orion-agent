-- Migration 0005: Add PARA Resources table
-- Issue #1a: Pre-mortem discovered missing paraResources table
--
-- Resources are topic-organized reference materials (articles, templates, etc.)
-- Required for PARA sync to handle 'resource' entity type.

CREATE TABLE IF NOT EXISTS para_resources (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'archived')),
  category TEXT,
  path TEXT NOT NULL,
  metadata TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  file_mtime INTEGER,
  synced_at TEXT
);

-- Indexes for common queries
CREATE INDEX IF NOT EXISTS idx_para_resources_status ON para_resources(status);
CREATE INDEX IF NOT EXISTS idx_para_resources_category ON para_resources(category);
CREATE INDEX IF NOT EXISTS idx_para_resources_updated ON para_resources(updated_at);

-- Record migration version
INSERT INTO schema_migrations (version, applied_at) VALUES (5, datetime('now'));
