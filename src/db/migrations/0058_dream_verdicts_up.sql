-- ============================================================
-- Migration 0058: dream-cycle verdict cache
-- brain-compounding-rebuild
-- ============================================================
--
-- This .sql pair is the Drizzle artifact. The executed path is
-- `applyMigration0058` in src/db/migrations/runner.ts.
--
-- Cheap significance verdicts are cached by (file_path, content_hash) so an
-- unchanged journal day can be skipped without another model call.

CREATE TABLE IF NOT EXISTS dream_verdicts (
  id           TEXT PRIMARY KEY,
  file_path    TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  verdict      TEXT NOT NULL CHECK (verdict IN ('worth', 'routine')),
  reason       TEXT NOT NULL DEFAULT '',
  model        TEXT,
  scored_at    TEXT NOT NULL,
  cost_usd     REAL NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(file_path, content_hash)
);

CREATE INDEX IF NOT EXISTS idx_dream_verdicts_file
  ON dream_verdicts(file_path);
CREATE INDEX IF NOT EXISTS idx_dream_verdicts_verdict
  ON dream_verdicts(verdict);
CREATE INDEX IF NOT EXISTS idx_dream_verdicts_scored
  ON dream_verdicts(scored_at);

INSERT OR IGNORE INTO schema_migrations (version) VALUES (58);
