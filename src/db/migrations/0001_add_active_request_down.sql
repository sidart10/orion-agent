-- Rollback: Remove active_request_id column and index
-- Phase 0: Concurrent Sessions Foundation
-- Pre-Mortem: ELEPHANT-B mitigation (remove version entry)

BEGIN;

-- Remove schema version entry
DELETE FROM schema_migrations WHERE version = 1;

-- Remove index (must be before column removal)
DROP INDEX IF EXISTS idx_conversations_active_request;

-- SQLite doesn't support DROP COLUMN directly
-- For rollback, we need to recreate the table without the column
-- This is handled by the application layer if needed

COMMIT;
