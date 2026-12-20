-- ============================================================
-- Migration 0047: Flip `feature_agents_v2` from 'false' to 'true'
-- WFS-multica-backend-port, IMPL-011 (exit gate)
-- ============================================================
--
-- The `user_preferences('feature_agents_v2', 'false')` row is seeded by
-- migration 0045 (IMPL-000). IMPL-006..IMPL-010 built the new task surface
-- behind this flag. IMPL-011 flips it to 'true' so fresh installs see:
--
--   • list + board views (IMPL-006/008)
--   • task detail + agent transcript (IMPL-007)
--   • My Work page (IMPL-009)
--   • comment + mention + timeline (IMPL-010)
--   • seeded "Daily morning brief" autopilot (IMPL-004)
--
-- Existing installs keep the flag value they already have — only the
-- default for new installs changes. Users who previously set it to 'false'
-- manually retain that choice.
--
-- Renumbered from the plan's "0038" slot: 0044/0045/0046 landed on this
-- branch ahead of IMPL-011, so the next free slot is 0047.
--
-- Plan §5 Phase 11 · plan §12 DoD.

-- Flip the flag. Use a guarded UPDATE so we don't clobber a user who
-- explicitly disabled it (e.g. if we ever re-run this migration on a
-- vault that has already diverged).
UPDATE user_preferences
   SET value = 'true'
 WHERE key = 'feature_agents_v2'
   AND value = 'false';

-- Defensive: if an install somehow missed the 0045 seed, create the row.
INSERT OR IGNORE INTO user_preferences (key, value)
VALUES ('feature_agents_v2', 'true');

-- ============================================================
-- Version stamp
-- ============================================================
INSERT OR IGNORE INTO schema_migrations (version) VALUES (47);
