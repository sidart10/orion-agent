-- ============================================================
-- Migration 0053 DOWN: reverse the canvas_state.canvases column
-- Track C1 multi-canvas store refactor (2026-06-01)
-- ============================================================
--
-- Reverses 0053_canvas_multicanvas_up.sql. SQLite supports DROP COLUMN since
-- 3.35.0 (2021); the bundled better-sqlite3 reports 3.51.3, so a plain
-- DROP COLUMN is safe — no table rebuild needed (same convention as 0051/0052).
--
-- Safe to drop: the legacy single-canvas columns (open_tabs, active_tab_id,
-- mode, active_file_path, widget_spec, widget_title) are always kept in sync
-- with the active canvas, so a downgraded reader still restores the active
-- canvas's tabs. Non-active canvases are lost on downgrade (expected).
-- ============================================================

ALTER TABLE canvas_state DROP COLUMN canvases;

-- ============================================================
-- Version stamp removal
-- ============================================================
DELETE FROM schema_migrations WHERE version = 53;
