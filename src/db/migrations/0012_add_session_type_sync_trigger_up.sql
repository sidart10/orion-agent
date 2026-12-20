-- Migration 0012: Add trigger to auto-sync type between conversations and session_index
-- Prevents the recurring dual-table sync bug where type is updated in one table but not the other.
-- See: .claude/rules/orion-session-tables.md

-- Trigger: When conversations.type is updated, sync to session_index.type
CREATE TRIGGER IF NOT EXISTS sync_session_type_on_conv_update
AFTER UPDATE OF type ON conversations
WHEN NEW.type != OLD.type
BEGIN
  UPDATE session_index SET type = NEW.type WHERE conversation_id = NEW.id;
END;

-- Trigger: When session_index.type is updated, sync to conversations.type
CREATE TRIGGER IF NOT EXISTS sync_session_type_on_index_update
AFTER UPDATE OF type ON session_index
WHEN NEW.type != OLD.type
BEGIN
  UPDATE conversations SET type = NEW.type WHERE id = NEW.conversation_id;
END;

-- Record migration version
INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (12, datetime('now'));
