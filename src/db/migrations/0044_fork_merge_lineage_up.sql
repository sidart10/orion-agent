-- Migration 0044: Fork/Merge Session Lineage (G6)
-- WFS-ccw-orion-integration IMPL-007
--
-- Adds parent_session_id + transaction_id to session_index and
-- parent_conversation_id to conversations. These columns support the
-- fork/merge session graph (G6) and concurrent-session transaction
-- disambiguation (R3).
--
-- ON DELETE SET NULL: deleting a parent session leaves child rows intact
-- but nulls the FK, preserving forked descendants.
--
-- Note: the plan originally labelled this 0038; renumbered to 0044 because
-- runner.ts already had 0038-0043 from other WFS branches.

ALTER TABLE session_index ADD COLUMN parent_session_id TEXT REFERENCES session_index(id) ON DELETE SET NULL;
ALTER TABLE session_index ADD COLUMN transaction_id TEXT;
ALTER TABLE conversations ADD COLUMN parent_conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_session_index_parent ON session_index(parent_session_id);
CREATE INDEX IF NOT EXISTS idx_session_index_txn ON session_index(transaction_id);
CREATE INDEX IF NOT EXISTS idx_conversations_parent ON conversations(parent_conversation_id);
