-- Migration 0002: Add tool permission memory table
-- Stores per-tool permission rules ("Always allow Bash", "Always deny Write")

CREATE TABLE IF NOT EXISTS tool_permission_memory (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tool_name TEXT NOT NULL,
  input_pattern TEXT,  -- NULL = all inputs for this tool
  decision TEXT NOT NULL CHECK (decision IN ('allow', 'deny')),
  scope TEXT NOT NULL CHECK (scope IN ('session', 'permanent')),
  session_id TEXT,     -- NULL for permanent rules
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  UNIQUE(tool_name, scope, session_id)
);

-- Index for fast lookups during canUseTool
CREATE INDEX IF NOT EXISTS idx_tool_memory_lookup
  ON tool_permission_memory(tool_name, session_id);

-- Record schema version
INSERT OR IGNORE INTO schema_migrations (version, applied_at)
VALUES (2, datetime('now'));
