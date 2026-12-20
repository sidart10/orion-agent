-- ============================================================
-- Migration 0058 DOWN: dream-cycle verdict cache
-- brain-compounding-rebuild
-- ============================================================

DROP INDEX IF EXISTS idx_dream_verdicts_scored;
DROP INDEX IF EXISTS idx_dream_verdicts_verdict;
DROP INDEX IF EXISTS idx_dream_verdicts_file;
DROP TABLE IF EXISTS dream_verdicts;

DELETE FROM schema_migrations WHERE version = 58;
