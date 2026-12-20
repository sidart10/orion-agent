-- Migration 0010: Add folder_permissions table
-- Smart Permission System - Phase 2: Folder-Level Permissions
--
-- Stores folder-level permission rules for file operations.
-- When a folder is allowed, all file operations within it auto-allow.

CREATE TABLE IF NOT EXISTS folder_permissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  folder_path TEXT NOT NULL,
  permission TEXT NOT NULL CHECK (permission IN ('allow', 'deny')),
  scope TEXT NOT NULL CHECK (scope IN ('session', 'permanent')),
  session_id TEXT,  -- NULL for permanent
  tools TEXT,  -- JSON array of tools, NULL = all file tools
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Unique constraint: one rule per folder+scope+session combo
CREATE UNIQUE INDEX IF NOT EXISTS unique_folder_permission
  ON folder_permissions(folder_path, scope, COALESCE(session_id, ''));

-- Fast lookup by folder path (for hierarchical checks)
CREATE INDEX IF NOT EXISTS idx_folder_path ON folder_permissions(folder_path);

-- Record migration version
INSERT INTO schema_migrations (version, applied_at) VALUES (10, datetime('now'));
