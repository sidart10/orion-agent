-- ============================================================
-- Migration 0049: credential_audit_log (BYOK credential mutation log)
-- PLAN-byok-credentials-2026-05-19, phase3-cost-safety, VAL-032
-- ============================================================
--
-- Purpose: an append-only audit trail of every BYOK credential mutation —
-- key set, key delete, and verify-probe. Powers the "Activity" subsection
-- of the Settings > AI Accounts tab so the user can see what credential
-- changes have happened and whether they succeeded.
--
-- This table NEVER stores key material — only the provider slug, the
-- action, and the boolean outcome. There is nothing secret here.
--
-- Writer: src-tauri/src/credentials/audit.rs::log_credential_audit, called
-- from the credentials_set / credentials_delete / credentials_verify Tauri
-- commands. Read path: credentials_get_audit_log (most-recent-first, scoped
-- to the current Firebase UID).
--
-- Retention: a 90-day prune (DELETE WHERE timestamp < now-90d) runs
-- opportunistically on the read path — every time the Activity subsection
-- loads, stale rows older than 90 days are dropped. Prune-on-read is the
-- simplest place that guarantees the prune runs periodically without a new
-- background timer.
--
-- Schema notes:
--   - `timestamp`     — ISO-8601 UTC. Indexed for both the prune cutoff
--                       filter and the recent-list ORDER BY.
--   - `firebase_uid`  — the vault owner at mutation time. NULLABLE: a
--                       mutation can happen before sign-in completes.
--                       The read path filters to the current UID so one
--                       user never sees another's rows.
--   - `provider`      — provider slug (e.g. 'anthropic', 'google').
--   - `action`        — 'set' | 'delete' | 'verify' (CHECK-constrained).
--   - `success`       — 0 / 1; the OUTCOME of the action. For 'verify',
--                       1 means the key validated, 0 means it was rejected.

CREATE TABLE IF NOT EXISTS credential_audit_log (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp     TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    firebase_uid  TEXT,
    provider      TEXT    NOT NULL,
    action        TEXT    NOT NULL CHECK (action IN ('set', 'delete', 'verify')),
    success       INTEGER NOT NULL
);

-- Supports both the 90-day prune cutoff filter and the recent-list query
-- (WHERE firebase_uid = ? ORDER BY timestamp DESC).
CREATE INDEX IF NOT EXISTS idx_credential_audit_log_timestamp
    ON credential_audit_log(timestamp);

-- ============================================================
-- Version stamp
-- ============================================================
INSERT OR IGNORE INTO schema_migrations (version) VALUES (49);
