-- Migration 0009: Add user_preferences table
-- Smart Permission System - Phase 1: Global Settings
--
-- Stores global user preferences like web search opt-in.
-- Key-value store with unique keys.

CREATE TABLE IF NOT EXISTS user_preferences (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  value TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Fast lookup by key (already unique, but explicit index for clarity)
CREATE UNIQUE INDEX IF NOT EXISTS unique_preference_key ON user_preferences(key);

-- Seed with default preferences
INSERT OR IGNORE INTO user_preferences (key, value) VALUES
  ('web_search_enabled', 'prompt'),  -- 'enabled', 'disabled', 'prompt'
  ('tool_permission_mode', 'default');  -- 'default', 'paranoid', 'trusting'

-- Record migration version
INSERT INTO schema_migrations (version, applied_at) VALUES (9, datetime('now'));
