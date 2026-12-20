-- Migration 0020 DOWN: Revert Slash Command Registry Consolidation
-- Restores removed commands and old /para-* names.

-- Re-insert removed built-in commands
INSERT OR IGNORE INTO slash_commands (name, description, source, category, priority) VALUES
  ('/help', 'Show available commands', 'builtin', 'help', 30),
  ('/config', 'Show configuration options', 'builtin', 'settings', 40),
  ('/model', 'Change AI model', 'builtin', 'settings', 60);

-- Remove renamed PARA commands
DELETE FROM slash_commands WHERE name IN ('/capture', '/triage', '/review', '/search');

-- Re-insert old /para-* commands
INSERT OR IGNORE INTO slash_commands (name, description, source, category, priority) VALUES
  ('/para-capture', 'Capture item to inbox with auto-classification', 'skill', 'capture', 10),
  ('/para-triage', 'Process inbox items with assisted assignment', 'skill', 'triage', 20),
  ('/para-review', 'Generate daily/weekly/monthly/quarterly/annual review', 'skill', 'review', 30),
  ('/para-search', 'Search PARA entities with full-text search', 'skill', 'search', 40);

-- Remove migration version
DELETE FROM schema_migrations WHERE version = 20;
