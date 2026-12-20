-- Migration 0011: Add project_id index on conversations
-- Session-to-Project Wiring - Phase 1: Database Index
--
-- Creates index on project_id for query performance when
-- filtering conversations by project.

CREATE INDEX IF NOT EXISTS idx_conversations_project ON conversations(project_id);

-- Record migration version
INSERT INTO schema_migrations (version, applied_at) VALUES (11, datetime('now'));
