-- Migration 0020: Slash Command Registry Consolidation
-- Phase 0: Consolidates 3 fragmented registries into single source of truth.
--
-- Changes:
-- 1. DELETE SDK-discovered commands (source='sdk') that polluted the DB
-- 2. INSERT OR IGNORE renamed commands: /capture, /triage, /review, /search
--
-- NOTE: Category values use existing CHECK constraint values (capture, triage, review, search).
-- NOTE: T2 mitigation — targets source='sdk' instead of NOT IN list to avoid coupling.

-- Purge SDK-discovered junk commands
DELETE FROM slash_commands WHERE source = 'sdk';

-- Insert renamed PARA commands (idempotent via INSERT OR IGNORE)
INSERT OR IGNORE INTO slash_commands (name, description, source, category, priority) VALUES
  ('/capture', 'Capture item to inbox', 'skill', 'capture', 100),
  ('/triage', 'Process inbox items', 'skill', 'triage', 110),
  ('/review', 'Review areas and projects', 'skill', 'review', 120),
  ('/search', 'Search everything', 'skill', 'search', 130);

-- Record migration version
INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (20, datetime('now'));
