-- Migration 0004 Rollback: Remove PARA sync columns
-- Epic: PARA Filesystem Sync
--
-- SQLite does not support DROP COLUMN directly before version 3.35.0.
-- This script uses the standard SQLite pattern of recreating tables.
-- For newer SQLite versions, simpler ALTER TABLE DROP COLUMN could be used.

-- Remove schema migration record
DELETE FROM schema_migrations WHERE version = 4;

-- Note: SQLite < 3.35.0 requires table recreation to drop columns.
-- For simplicity in this migration, we assume SQLite 3.35.0+ which supports:
--
-- ALTER TABLE para_projects DROP COLUMN file_mtime;
-- ALTER TABLE para_projects DROP COLUMN synced_at;
-- ALTER TABLE para_areas DROP COLUMN file_mtime;
-- ALTER TABLE para_areas DROP COLUMN synced_at;
-- ALTER TABLE para_contacts DROP COLUMN file_mtime;
-- ALTER TABLE para_contacts DROP COLUMN synced_at;
-- ALTER TABLE para_inbox_items DROP COLUMN file_mtime;
-- ALTER TABLE para_inbox_items DROP COLUMN synced_at;

-- For SQLite < 3.35.0, use table recreation pattern:
-- 1. Create new table without columns
-- 2. Copy data
-- 3. Drop old table
-- 4. Rename new table

-- para_projects
CREATE TABLE para_projects_new (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  priority TEXT NOT NULL,
  deadline TEXT,
  area_id TEXT,
  path TEXT NOT NULL,
  metadata TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO para_projects_new
SELECT id, name, status, priority, deadline, area_id, path, metadata, created_at, updated_at
FROM para_projects;

DROP TABLE para_projects;
ALTER TABLE para_projects_new RENAME TO para_projects;

-- Recreate indexes for para_projects
CREATE INDEX idx_para_projects_status ON para_projects(status);
CREATE INDEX idx_para_projects_priority ON para_projects(priority);
CREATE INDEX idx_para_projects_area ON para_projects(area_id);
CREATE INDEX idx_para_projects_updated ON para_projects(updated_at);

-- para_areas
CREATE TABLE para_areas_new (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  review_cadence TEXT,
  path TEXT NOT NULL,
  metadata TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO para_areas_new
SELECT id, name, status, review_cadence, path, metadata, created_at, updated_at
FROM para_areas;

DROP TABLE para_areas;
ALTER TABLE para_areas_new RENAME TO para_areas;

-- Recreate indexes for para_areas
CREATE INDEX idx_para_areas_status ON para_areas(status);
CREATE INDEX idx_para_areas_updated ON para_areas(updated_at);

-- para_contacts
CREATE TABLE para_contacts_new (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  email TEXT,
  relationship TEXT,
  path TEXT NOT NULL,
  metadata TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO para_contacts_new
SELECT id, name, type, email, relationship, path, metadata, created_at, updated_at
FROM para_contacts;

DROP TABLE para_contacts;
ALTER TABLE para_contacts_new RENAME TO para_contacts;

-- Recreate indexes for para_contacts
CREATE INDEX idx_para_contacts_type ON para_contacts(type);
CREATE INDEX idx_para_contacts_email ON para_contacts(email);
CREATE INDEX idx_para_contacts_updated ON para_contacts(updated_at);

-- para_inbox_items
CREATE TABLE para_inbox_items_new (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  source TEXT,
  priority_score INTEGER,
  processed INTEGER DEFAULT 0,
  path TEXT NOT NULL,
  metadata TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO para_inbox_items_new
SELECT id, type, source, priority_score, processed, path, metadata, created_at, updated_at
FROM para_inbox_items;

DROP TABLE para_inbox_items;
ALTER TABLE para_inbox_items_new RENAME TO para_inbox_items;

-- Recreate indexes for para_inbox_items
CREATE INDEX idx_para_inbox_type ON para_inbox_items(type);
CREATE INDEX idx_para_inbox_processed ON para_inbox_items(processed);
CREATE INDEX idx_para_inbox_priority ON para_inbox_items(priority_score);
CREATE INDEX idx_para_inbox_created ON para_inbox_items(created_at);
