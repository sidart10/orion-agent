-- Migration 0021: Expand Slash Command Categories + Seed All Skills
-- Adds 'workflow', 'memory', 'info' to category CHECK constraint.
-- Seeds all 15 non-builtin user-facing skills.

-- Step 1: Recreate table with expanded CHECK
CREATE TABLE IF NOT EXISTS slash_commands_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT,
  source TEXT NOT NULL CHECK (source IN ('builtin', 'sdk', 'skill', 'custom')),
  category TEXT NOT NULL DEFAULT 'custom' CHECK (category IN (
    'conversation', 'git', 'testing', 'navigation', 'settings', 'help', 'custom',
    'capture', 'triage', 'review', 'search',
    'workflow', 'memory', 'info'
  )),
  priority INTEGER NOT NULL DEFAULT 100,
  is_enabled INTEGER NOT NULL DEFAULT 1,
  skill_path TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Step 2: Copy existing data
INSERT INTO slash_commands_new (id, name, description, source, category, priority, is_enabled, skill_path, created_at, updated_at)
SELECT id, name, description, source, category, priority, is_enabled, skill_path, created_at, updated_at
FROM slash_commands;

-- Step 3: Swap tables
DROP TABLE slash_commands;
ALTER TABLE slash_commands_new RENAME TO slash_commands;

-- Step 4: Recreate indexes
CREATE UNIQUE INDEX IF NOT EXISTS unique_command_name ON slash_commands(name);
CREATE INDEX IF NOT EXISTS idx_commands_source ON slash_commands(source);
CREATE INDEX IF NOT EXISTS idx_commands_enabled ON slash_commands(is_enabled);
CREATE INDEX IF NOT EXISTS idx_commands_category_priority ON slash_commands(category, priority);

-- Step 5: Seed all skill commands
INSERT OR IGNORE INTO slash_commands (name, description, source, category, priority) VALUES
  ('/brief', 'Morning briefing with context and actions', 'skill', 'workflow', 200),
  ('/plan', 'Create a new PARA project from a goal', 'skill', 'workflow', 210),
  ('/delegate', 'Route request to the right agent', 'skill', 'workflow', 220),
  ('/discovery', 'Deep interview to transform ideas into specs', 'skill', 'workflow', 230),
  ('/superdesign', 'Design agent for frontend UI/UX', 'skill', 'workflow', 240),
  ('/recall', 'Query memory for past learnings', 'skill', 'memory', 300),
  ('/remember', 'Store a learning in memory', 'skill', 'memory', 310),
  ('/continuity', 'Save state for context preservation', 'skill', 'memory', 320),
  ('/handoff', 'Create handoff for session transfer', 'skill', 'memory', 330),
  ('/resume', 'Resume work from a handoff document', 'skill', 'memory', 340),
  ('/help', 'Interactive workspace discovery', 'skill', 'info', 400),
  ('/inbox', 'View and manage inbox items', 'skill', 'info', 410),
  ('/inbox-process', 'Triage inbox: score, extract, suggest filing', 'skill', 'info', 420),
  ('/overview', 'Show how Orion Butler works', 'skill', 'info', 430),
  ('/tour', 'Onboarding: what can Orion do?', 'skill', 'info', 440);

-- Step 6: Version stamp
INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (21, datetime('now'));
