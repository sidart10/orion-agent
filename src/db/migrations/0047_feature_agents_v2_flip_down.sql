-- ============================================================
-- Migration 0047 DOWN: Revert `feature_agents_v2` to 'false'
-- WFS-multica-backend-port, IMPL-011 (exit gate rollback)
-- ============================================================
--
-- Restores the pre-IMPL-011 default. Does NOT touch rows that were
-- explicitly set to a non-canonical value.

UPDATE user_preferences
   SET value = 'false'
 WHERE key = 'feature_agents_v2'
   AND value = 'true';

DELETE FROM schema_migrations WHERE version = 47;
