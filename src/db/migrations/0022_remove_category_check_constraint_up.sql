-- Migration 0022: Remove CHECK constraint on category (scalability)
--
-- The CHECK constraint on `category` required a migration every time a new
-- category was added. Categories are validated at the TypeScript layer
-- (CommandCategory type + COMMAND_CATEGORIES array) — no need for DB enforcement.
--
-- Also fixes migration 0021 bug: INSERT OR IGNORE silently swallowed CHECK
-- violations, so the old constraint was never actually expanded.

-- Step 1: Drop leftover temp table from failed migration 0021
DROP TABLE IF EXISTS slash_commands_new;

-- Step 2: Recreate table WITHOUT CHECK on category
CREATE TABLE IF NOT EXISTS slash_commands_v3 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT,
  source TEXT NOT NULL CHECK (source IN ('builtin', 'sdk', 'skill', 'custom')),
  category TEXT NOT NULL DEFAULT 'custom',
  priority INTEGER NOT NULL DEFAULT 100,
  is_enabled INTEGER NOT NULL DEFAULT 1,
  skill_path TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Step 3: Copy existing data
INSERT OR IGNORE INTO slash_commands_v3 (id, name, description, source, category, priority, is_enabled, skill_path, created_at, updated_at)
SELECT id, name, description, source, category, priority, is_enabled, skill_path, created_at, updated_at
FROM slash_commands;

-- Step 4: Swap tables
DROP TABLE IF EXISTS slash_commands;
ALTER TABLE slash_commands_v3 RENAME TO slash_commands;

-- Step 5: Recreate indexes
CREATE UNIQUE INDEX IF NOT EXISTS unique_command_name ON slash_commands(name);
CREATE INDEX IF NOT EXISTS idx_commands_source ON slash_commands(source);
CREATE INDEX IF NOT EXISTS idx_commands_enabled ON slash_commands(is_enabled);
CREATE INDEX IF NOT EXISTS idx_commands_category_priority ON slash_commands(category, priority);

-- Step 6: Purge stale built-in commands with no executor
DELETE FROM slash_commands WHERE name IN ('/config', '/cost', '/model', '/help')
  AND source = 'builtin';
