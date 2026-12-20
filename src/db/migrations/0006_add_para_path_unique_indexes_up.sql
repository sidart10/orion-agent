-- Migration 0006: Add unique indexes on path columns for PARA tables
-- P0 Issue #1: Required for ON CONFLICT(path) upsert pattern
--
-- The path column is the unique identifier for each PARA entity.
-- Without a unique constraint, ON CONFLICT(path) will fail.

-- para_projects: unique path index
CREATE UNIQUE INDEX IF NOT EXISTS idx_para_projects_path ON para_projects(path);

-- para_areas: unique path index
CREATE UNIQUE INDEX IF NOT EXISTS idx_para_areas_path ON para_areas(path);

-- para_resources: unique path index
CREATE UNIQUE INDEX IF NOT EXISTS idx_para_resources_path ON para_resources(path);

-- para_inbox_items: unique path index
CREATE UNIQUE INDEX IF NOT EXISTS idx_para_inbox_path ON para_inbox_items(path);

-- para_contacts: unique path index (for completeness)
CREATE UNIQUE INDEX IF NOT EXISTS idx_para_contacts_path ON para_contacts(path);

-- Record migration version
INSERT INTO schema_migrations (version, applied_at) VALUES (6, datetime('now'));
