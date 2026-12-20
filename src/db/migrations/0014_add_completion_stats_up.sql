-- Migration 0014: Add completion stats columns to messages table
-- Persists cost, duration, and stop reason alongside existing token columns
ALTER TABLE messages ADD COLUMN cost_usd REAL;
ALTER TABLE messages ADD COLUMN duration_ms INTEGER;
ALTER TABLE messages ADD COLUMN stop_reason TEXT;
