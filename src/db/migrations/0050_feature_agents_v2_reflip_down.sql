-- ============================================================
-- Migration 0050 DOWN: Revert `feature_agents_v2` to 'false'
-- WFS-f005-archive-cornerstone (F-005 Phase 1 — Workflow A rollback)
-- ============================================================
--
-- Restores the post-WFS-ui-revert state. Does NOT touch rows that were
-- explicitly set to a non-canonical value.

UPDATE user_preferences
   SET value = 'false'
 WHERE key = 'feature_agents_v2'
   AND value = 'true';

DELETE FROM schema_migrations WHERE version = 50;
