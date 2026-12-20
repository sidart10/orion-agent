-- Migration 0003: Add activity_stream and token columns
-- Epic: Activity Stream & Token Persistence
--
-- Persists full activity timeline and token usage for analytics.
-- activity_stream stores JSON serialized ActivityItem[] for restoring UI state.

-- Messages table: Activity stream and per-message token tracking
ALTER TABLE messages ADD COLUMN activity_stream TEXT;
ALTER TABLE messages ADD COLUMN input_tokens INTEGER;
ALTER TABLE messages ADD COLUMN output_tokens INTEGER;
ALTER TABLE messages ADD COLUMN cache_creation_tokens INTEGER;
ALTER TABLE messages ADD COLUMN cache_read_tokens INTEGER;

-- Conversations table: Cumulative token tracking
ALTER TABLE conversations ADD COLUMN total_input_tokens INTEGER DEFAULT 0;
ALTER TABLE conversations ADD COLUMN total_output_tokens INTEGER DEFAULT 0;
ALTER TABLE conversations ADD COLUMN total_cost_usd TEXT;

-- Record schema version
INSERT OR IGNORE INTO schema_migrations (version, applied_at)
VALUES (3, datetime('now'));
