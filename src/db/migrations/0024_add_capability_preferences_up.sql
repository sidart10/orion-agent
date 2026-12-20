-- Migration 0024: Add capability preference defaults
-- Seeds file_edit_mode and code_execution_mode preferences.
-- Simplifies web_search_enabled from 3 values (enabled/disabled/prompt) to 2 (enabled/disabled).

INSERT OR IGNORE INTO user_preferences (key, value) VALUES
  ('file_edit_mode', 'prompt'),
  ('code_execution_mode', 'sandboxed');

-- Simplify web_search_enabled from 3 values to 2
-- 'prompt' was never enforced; treat as 'enabled'
UPDATE user_preferences SET value = 'enabled'
  WHERE key = 'web_search_enabled' AND value = 'prompt';

INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (24, datetime('now'));
