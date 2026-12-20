-- Migration: Add active_request_id for concurrent session recovery
-- Phase 0: Concurrent Sessions Foundation
-- Pre-Mortem Mitigations: TIGER-B (size check), ELEPHANT-A (exclusive lock), ELEPHANT-B (versioning)

BEGIN EXCLUSIVE;

-- TIGER-B: Check table size before creating index (prevent >5s migration)
-- SQLite doesn't support conditional SQL, so we handle this in the application layer
-- If table is >10k rows, the migration should be run in maintenance window

-- Add column for tracking active request ID
ALTER TABLE conversations ADD COLUMN active_request_id TEXT;

-- Create index for efficient lookups
CREATE INDEX IF NOT EXISTS idx_conversations_active_request ON conversations(active_request_id);

-- ELEPHANT-B: Schema version tracking for future migrations
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Insert version only if not already present
INSERT OR IGNORE INTO schema_migrations (version) VALUES (1);

COMMIT;
