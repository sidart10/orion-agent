-- Migration 0004: Add PARA sync columns
-- Epic: PARA Filesystem Sync
--
-- Adds file_mtime and synced_at columns to all PARA tables for
-- tracking filesystem synchronization state.

-- Add sync columns to para_projects
ALTER TABLE para_projects ADD COLUMN file_mtime INTEGER;
ALTER TABLE para_projects ADD COLUMN synced_at TEXT;

-- Add sync columns to para_areas
ALTER TABLE para_areas ADD COLUMN file_mtime INTEGER;
ALTER TABLE para_areas ADD COLUMN synced_at TEXT;

-- Add sync columns to para_contacts
ALTER TABLE para_contacts ADD COLUMN file_mtime INTEGER;
ALTER TABLE para_contacts ADD COLUMN synced_at TEXT;

-- Add sync columns to para_inbox_items
ALTER TABLE para_inbox_items ADD COLUMN file_mtime INTEGER;
ALTER TABLE para_inbox_items ADD COLUMN synced_at TEXT;

-- Record migration version
INSERT INTO schema_migrations (version, applied_at) VALUES (4, datetime('now'));
