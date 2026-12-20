-- Rollback Migration 0014: Remove completion stats columns
-- SQLite 3.35+ supports DROP COLUMN (Tauri bundles 3.39+)
ALTER TABLE messages DROP COLUMN cost_usd;
ALTER TABLE messages DROP COLUMN duration_ms;
ALTER TABLE messages DROP COLUMN stop_reason;
