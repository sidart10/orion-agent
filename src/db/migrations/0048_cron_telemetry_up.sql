-- ============================================================
-- Migration 0048: cron_telemetry (ambient-cost telemetry table)
-- WFS-bg-services-consolidation-2026-05-01, IMPL-011
-- ============================================================
--
-- Purpose: per-stage call-count + token-cost log for the 4 PARA-hygiene
-- background services (heartbeat, memory-indexer, para-reconciler,
-- para-weekly-review). Powers the IMPL-011 cost-rate gate (post-
-- consolidation rate must NOT exceed pre-consolidation baseline + 10%) AND
-- the (since-removed) per-stage background-task telemetry rows wired up by
-- IMPL-010.
--
-- DEPRECATED 2026-05-27 (WFS-remove-ambient-background-services-2026-05-27):
-- the write path was deleted with the ambient services; this table is retained
-- inert for forensic value. No code writes to it any longer.
--
-- M4 invariant: this migration is purely ADDITIVE. No existing tables are
-- touched. Rust (cron_service.rs::stdout_reader) was historically the SOLE
-- writer; the sidecar emitted telemetry-record events and Rust performed the
-- INSERT. The Node sidecar never opened this table directly. (Write path
-- removed 2026-05-27 — see note above.)
--
-- Schema notes:
--   - `stage`         — one of 'heartbeat' / 'memory-indexer' /
--                       'para-reconciler' / 'para-weekly-review' /
--                       'cron-default'. Free-form TEXT (no CHECK) because
--                       future stages may be added without a follow-up
--                       migration.
--   - `model`         — model id used (e.g. 'google/gemini-2.5-flash',
--                       'claude-haiku-4-5-20251001'). Empty string '' for
--                       LLM-less stages (memory-indexer / para-reconciler /
--                       para-weekly-review).
--   - `fallback_used` — 0 / 1; true when the IMPL-004 fallback policy
--                       fired (e.g. heartbeat Pi-→-Claude on Pi auth error).
--   - `tokens_in/out` — input/output token counts from executor result;
--                       0 for non-LLM stages.
--   - `cost_usd`      — REAL; 0.0 for non-LLM stages.
--   - `duration_ms`   — wall-clock duration of the run (LLM call OR
--                       full per-tick body for non-LLM stages).
--   - `started_at`    — ISO-8601 UTC timestamp; index supports the
--                       common filter `WHERE stage = ? AND started_at > ?`
--                       used by the read path.
--
-- IMPL-011 plan §5.3 cost-rate gate: aggregate parity test compares legacy
-- vs observer-driven row counts in this table (or in a synthetic stand-in
-- — the test can mock recordCronRun directly, since the cost-rate gate
-- only needs to count LLM calls, not their actual costs).

CREATE TABLE IF NOT EXISTS cron_telemetry (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    stage         TEXT    NOT NULL,
    model         TEXT    NOT NULL DEFAULT '',
    fallback_used INTEGER NOT NULL DEFAULT 0,
    tokens_in     INTEGER NOT NULL DEFAULT 0,
    tokens_out    INTEGER NOT NULL DEFAULT 0,
    cost_usd      REAL    NOT NULL DEFAULT 0,
    duration_ms   INTEGER NOT NULL DEFAULT 0,
    started_at    TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_cron_telemetry_stage_started
    ON cron_telemetry(stage, started_at);

-- ============================================================
-- Version stamp
-- ============================================================
INSERT OR IGNORE INTO schema_migrations (version) VALUES (48);
