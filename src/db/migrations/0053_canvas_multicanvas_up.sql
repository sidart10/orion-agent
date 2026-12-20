-- ============================================================
-- Migration 0053: canvas_state.canvases column
-- Track C1 multi-canvas store refactor (2026-06-01)
-- ============================================================
--
-- Adds a nullable `canvases` JSON column to `canvas_state` holding
-- CanvasInstance[] — the multi-canvas source of truth introduced by Track C1.
-- Each conversation can now hold multiple numbered canvases (Canvas 1, Canvas 2,
-- …), each owning its own tab set, switchable via the chat-header pills.
--
-- ADDITIVE + NULLABLE: existing single-canvas rows have canvases = NULL. The
-- application load path (canvas-persistence.ts / switchCanvasSession) migrates
-- such rows by synthesizing one Canvas 1 from the legacy single-canvas columns
-- (open_tabs, active_tab_id, mode, active_file_path, widget_spec, widget_title)
-- so NO user loses artifacts on upgrade. The legacy columns are STILL written
-- from the active canvas for downgrade safety.
--
-- Note: this .sql pair is the Drizzle artifact. The verified executed path is
-- `applyMigration0053` in src/db/migrations/runner.ts.
-- ============================================================

ALTER TABLE canvas_state ADD COLUMN canvases TEXT;

-- ============================================================
-- Version stamp
-- ============================================================
INSERT OR IGNORE INTO schema_migrations (version) VALUES (53);
