-- Rollback Migration 0044: Fork/Merge Session Lineage (G6)
-- WFS-ccw-orion-integration IMPL-007
--
-- SQLite does not support DROP COLUMN in older versions. This down migration
-- uses the 12-step table-rebuild pattern to remove the three columns added
-- by migration 0044:
--   session_index.parent_session_id
--   session_index.transaction_id
--   conversations.parent_conversation_id

-- ============================================================
-- Step 1: Drop the 3 new indexes
-- ============================================================
DROP INDEX IF EXISTS idx_session_index_parent;
DROP INDEX IF EXISTS idx_session_index_txn;
DROP INDEX IF EXISTS idx_conversations_parent;

-- ============================================================
-- Steps 2-6: Rebuild session_index without 0044 columns
-- ============================================================

-- Step 2: Create session_index_new with pre-0044 schema
CREATE TABLE session_index_new (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  type TEXT NOT NULL,
  display_name TEXT NOT NULL,
  last_active TEXT NOT NULL,
  is_active INTEGER DEFAULT 1,
  tasks_completed INTEGER DEFAULT 0,
  captures_made INTEGER DEFAULT 0,
  tags TEXT DEFAULT '',
  FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
);

-- Step 3: Copy existing data (excluding parent_session_id and transaction_id)
INSERT INTO session_index_new (
  id, conversation_id, type, display_name, last_active, is_active,
  tasks_completed, captures_made, tags
)
SELECT
  id, conversation_id, type, display_name, last_active, is_active,
  tasks_completed, captures_made, tags
FROM session_index;

-- Step 4: Drop the old table
DROP TABLE session_index;

-- Step 5: Rename new table to original name
ALTER TABLE session_index_new RENAME TO session_index;

-- Step 6: Recreate original session_index indexes
CREATE INDEX IF NOT EXISTS idx_session_index_last_active ON session_index(last_active);
CREATE INDEX IF NOT EXISTS idx_session_index_active ON session_index(is_active, last_active);
CREATE INDEX IF NOT EXISTS idx_session_index_type ON session_index(type);

-- ============================================================
-- Steps 7-12: Rebuild conversations without 0044 columns
-- ============================================================

-- Step 7: Create conversations_new with pre-0044 schema
CREATE TABLE conversations_new (
  id TEXT PRIMARY KEY,
  title TEXT,
  sdk_session_id TEXT,
  type TEXT NOT NULL,
  project_id TEXT,
  started_at TEXT NOT NULL,
  last_message_at TEXT,
  message_count INTEGER DEFAULT 0,
  context_summary TEXT,
  active_request_id TEXT,
  total_input_tokens INTEGER DEFAULT 0,
  total_output_tokens INTEGER DEFAULT 0,
  total_cost_usd TEXT
);

-- Step 8: Copy existing data (excluding parent_conversation_id)
INSERT INTO conversations_new (
  id, title, sdk_session_id, type, project_id, started_at, last_message_at,
  message_count, context_summary, active_request_id,
  total_input_tokens, total_output_tokens, total_cost_usd
)
SELECT
  id, title, sdk_session_id, type, project_id, started_at, last_message_at,
  message_count, context_summary, active_request_id,
  total_input_tokens, total_output_tokens, total_cost_usd
FROM conversations;

-- Step 9: Drop the old table
DROP TABLE conversations;

-- Step 10: Rename new table to original name
ALTER TABLE conversations_new RENAME TO conversations;

-- Step 11: Recreate original conversations indexes
CREATE INDEX IF NOT EXISTS idx_conversations_sdk_session ON conversations(sdk_session_id);
CREATE INDEX IF NOT EXISTS idx_conversations_active_request ON conversations(active_request_id);
CREATE INDEX IF NOT EXISTS idx_conversations_type ON conversations(type);
CREATE INDEX IF NOT EXISTS idx_conversations_last_message ON conversations(last_message_at);

-- Step 12: Remove migration version stamp
DELETE FROM schema_migrations WHERE version = 44;
