-- Migration 0008: Add slash_commands registry table
-- Epic A5.7: Slash Command Registry
--
-- Registry for all slash commands across sources (builtin, SDK, skills, custom).
-- Supports dynamic discovery, upserts, and autocomplete lookup.

CREATE TABLE IF NOT EXISTS slash_commands (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT,
  source TEXT NOT NULL CHECK (source IN ('builtin', 'sdk', 'skill', 'custom')),
  category TEXT NOT NULL DEFAULT 'custom' CHECK (category IN ('conversation', 'git', 'testing', 'navigation', 'settings', 'help', 'custom', 'capture', 'triage', 'review', 'search')),
  priority INTEGER NOT NULL DEFAULT 100,
  is_enabled INTEGER NOT NULL DEFAULT 1,
  skill_path TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Unique constraint on command name (upsert key)
CREATE UNIQUE INDEX IF NOT EXISTS unique_command_name ON slash_commands(name);

-- Fast lookup by source for batch updates
CREATE INDEX IF NOT EXISTS idx_commands_source ON slash_commands(source);

-- Fast lookup for enabled commands (autocomplete)
CREATE INDEX IF NOT EXISTS idx_commands_enabled ON slash_commands(is_enabled);

-- Fast sorting by category + priority
CREATE INDEX IF NOT EXISTS idx_commands_category_priority ON slash_commands(category, priority);

-- Seed built-in commands
INSERT OR IGNORE INTO slash_commands (name, description, source, category, priority) VALUES
  ('/clear', 'Clear conversation history', 'builtin', 'conversation', 10),
  ('/compact', 'Summarize conversation and continue', 'builtin', 'conversation', 20),
  ('/help', 'Show available commands', 'builtin', 'help', 30),
  ('/config', 'Show configuration options', 'builtin', 'settings', 40),
  ('/cost', 'Show API usage and costs', 'builtin', 'help', 50),
  ('/model', 'Change AI model', 'builtin', 'settings', 60);

-- Record migration version
INSERT INTO schema_migrations (version, applied_at) VALUES (8, datetime('now'));
