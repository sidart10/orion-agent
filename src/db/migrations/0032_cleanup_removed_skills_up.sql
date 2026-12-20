-- Clean up skills removed in PARA capability cleanup (Phase 3)
-- /triage absorbed into /inbox, /automate was hidden tombstone, /task-management moved to system reminder
DELETE FROM slash_commands WHERE name IN ('/triage', '/automate', '/task-management');

-- Rename /inbox-process to /messages
UPDATE slash_commands SET name = '/messages', description = 'Process incoming messages from email, chat, and notifications' WHERE name = '/inbox-process';

-- Version stamp
INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (32, datetime('now'));
