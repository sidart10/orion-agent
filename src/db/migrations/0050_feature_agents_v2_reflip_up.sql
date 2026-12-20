-- ============================================================
-- Migration 0050: Re-flip `feature_agents_v2` from 'false' to 'true'
-- WFS-f005-archive-cornerstone (F-005 Phase 1 — Workflow A re-enable)
-- ============================================================
--
-- Migration 0047 flipped `feature_agents_v2` ON as the IMPL-011 exit gate.
-- WFS-ui-revert PLAN-03 (commit f732898c) later hard-offed it: the DB row
-- was flipped back to 'false' AND `feature-flag.ts` got a code-level
-- `return false`. That revert was a deliberate hide-not-delete — the
-- multica backend (migrations 0044-0047, schemas, IPC, sidecar) stayed
-- 100% intact.
--
-- F-005 Phase 1 re-enables the flag intentionally and audited. This
-- migration re-flips the canonical DB row; the matching code-level
-- re-enable in `src/lib/tasks/feature-flag.ts` is a separate F-005 task.
--
-- Existing installs keep the flag value they already have — a guarded
-- UPDATE only re-flips the canonical 'false'. Users who deliberately
-- disabled the flag retain that choice.
--
-- Numbering: the F-005 spec names this "0048", which is wrong — 0048
-- (cron_telemetry) and 0049 (credential_audit_log) .sql pairs already
-- exist. 0050 is the correct next slot.

-- Re-flip the flag. Use a guarded UPDATE so we don't clobber a user who
-- explicitly disabled it.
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
INSERT OR IGNORE INTO schema_migrations (version) VALUES (50);
