/**
 * Migration 0053: canvas_state.canvases column
 * Track C1 multi-canvas store refactor (2026-06-01)
 *
 * Verifies the Drizzle .sql artifact pair:
 *   - up adds a nullable `canvases` TEXT column to canvas_state
 *   - existing rows keep canvases = NULL (additive, no backfill)
 *   - up stamps schema_migrations with version 53
 *   - down drops the column and removes the version-53 stamp
 *
 * SQLite supports DROP COLUMN since 3.35.0; the bundled better-sqlite3 is well
 * past that, so the down migration uses a plain DROP COLUMN (no table rebuild).
 *
 * Uses better-sqlite3 in-memory DB with a minimal baseline schema.
 *
 * Test ID Convention: MIG-0053-{SEQ}
 */

import { describe, it, expect, beforeEach } from "vitest";
import Database from "better-sqlite3";
import { readFileSync } from "fs";
import { join } from "path";

// =============================================================================
// Helpers
// =============================================================================

/**
 * Minimal baseline: the pre-0053 canvas_state table (9 columns) + schema_migrations.
 */
function createBaselineSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS canvas_state (
      conversation_id TEXT PRIMARY KEY,
      open_tabs TEXT,
      active_tab_id TEXT,
      mode TEXT,
      active_file_path TEXT,
      widget_spec TEXT,
      widget_title TEXT,
      is_canvas_open INTEGER DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

/** Strip SQL line comments then split into executable statements. */
function parseSql(sql: string): string[] {
  const stripped = sql
    .split("\n")
    .map((line) => {
      const idx = line.indexOf("--");
      return idx >= 0 ? line.slice(0, idx) : line;
    })
    .join("\n");
  return stripped
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function applySqlFile(db: Database.Database, relPath: string): void {
  const sql = readFileSync(join(process.cwd(), relPath), "utf-8");
  for (const stmt of parseSql(sql)) {
    db.exec(stmt);
  }
}

function apply0053Up(db: Database.Database): void {
  applySqlFile(db, "src/db/migrations/0053_canvas_multicanvas_up.sql");
}

function apply0053Down(db: Database.Database): void {
  applySqlFile(db, "src/db/migrations/0053_canvas_multicanvas_down.sql");
}

function getColumns(db: Database.Database): string[] {
  const rows = db.prepare("PRAGMA table_info(canvas_state)").all() as Array<{
    name: string;
  }>;
  return rows.map((r) => r.name);
}

function getVersionStamp(db: Database.Database): number | undefined {
  const row = db
    .prepare("SELECT version FROM schema_migrations WHERE version = 53")
    .get() as { version: number } | undefined;
  return row?.version;
}

// =============================================================================
// Test Suite
// =============================================================================

describe("Migration 0053: canvas_state.canvases column", () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(":memory:");
    db.pragma("foreign_keys = ON");
    createBaselineSchema(db);
  });

  // ---------------------------------------------------------------------------
  // up: adds the nullable column
  // ---------------------------------------------------------------------------

  it("MIG-0053-001: up adds a canvases column to canvas_state", () => {
    expect(getColumns(db)).not.toContain("canvases");

    apply0053Up(db);

    expect(getColumns(db)).toContain("canvases");
  });

  it("MIG-0053-002: column is nullable — existing rows keep canvases = NULL (additive, no backfill)", () => {
    db.exec(
      `INSERT INTO canvas_state (conversation_id, open_tabs, updated_at)
       VALUES ('conv_legacy', '[]', '2026-06-01T00:00:00Z');`,
    );

    apply0053Up(db);

    const row = db
      .prepare("SELECT canvases FROM canvas_state WHERE conversation_id = 'conv_legacy'")
      .get() as { canvases: string | null };
    expect(row.canvases).toBeNull();
  });

  it("MIG-0053-003: new rows can store a JSON canvases value", () => {
    apply0053Up(db);

    const payload = JSON.stringify({ canvases: [{ id: 'c1', ordinal: 1 }], activeCanvasId: 'c1' });
    db.exec(
      `INSERT INTO canvas_state (conversation_id, canvases, updated_at)
       VALUES ('conv_multi', '${payload}', '2026-06-01T00:00:00Z');`,
    );

    const row = db
      .prepare("SELECT canvases FROM canvas_state WHERE conversation_id = 'conv_multi'")
      .get() as { canvases: string };
    expect(JSON.parse(row.canvases).activeCanvasId).toBe('c1');
  });

  it("MIG-0053-004: up stamps schema_migrations with version 53", () => {
    expect(getVersionStamp(db)).toBeUndefined();

    apply0053Up(db);

    expect(getVersionStamp(db)).toBe(53);
  });

  // ---------------------------------------------------------------------------
  // down: drops the column + removes the stamp
  // ---------------------------------------------------------------------------

  it("MIG-0053-005: down drops the canvases column and removes the version stamp", () => {
    apply0053Up(db);
    expect(getColumns(db)).toContain("canvases");
    expect(getVersionStamp(db)).toBe(53);

    apply0053Down(db);

    expect(getColumns(db)).not.toContain("canvases");
    expect(getVersionStamp(db)).toBeUndefined();
  });
});
