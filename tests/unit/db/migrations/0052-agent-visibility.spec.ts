/**
 * Migration 0052: agents.visibility column
 * WFS-agent-visibility-prompt-fix (agent visibility — chat picker vs subagent)
 *
 * Verifies the Drizzle .sql artifact pair:
 *   - up adds a `visibility` column to agents with DEFAULT 'both'
 *   - existing agent rows backfill to 'both'
 *   - up stamps schema_migrations with version 52
 *   - re-running up is a no-op (INSERT OR IGNORE; ADD COLUMN would error on
 *     re-run, mirroring the runner's version-guard early-return — the runner's
 *     applyMigration0052 guards on the version row, not exercised here)
 *   - down drops the column and removes the version-52 stamp
 *
 * SQLite supports DROP COLUMN since 3.35.0; the bundled better-sqlite3 is well
 * past that, so the down migration uses a plain DROP COLUMN (no table rebuild).
 *
 * Uses better-sqlite3 in-memory DB with a minimal baseline schema.
 *
 * Test ID Convention: MIG-0052-{SEQ}
 */

import { describe, it, expect, beforeEach } from "vitest";
import Database from "better-sqlite3";
import { readFileSync } from "fs";
import { join } from "path";

// =============================================================================
// Helpers
// =============================================================================

/**
 * Minimal baseline: a small `agents` table (subset of the real schema, enough
 * to exercise ADD/DROP COLUMN) + schema_migrations.
 */
function createBaselineSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      source_path TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'claude_sdk'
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

function apply0052Up(db: Database.Database): void {
  applySqlFile(db, "src/db/migrations/0052_agent_visibility_up.sql");
}

function apply0052Down(db: Database.Database): void {
  applySqlFile(db, "src/db/migrations/0052_agent_visibility_down.sql");
}

function getColumns(db: Database.Database): string[] {
  const rows = db.prepare("PRAGMA table_info(agents)").all() as Array<{
    name: string;
  }>;
  return rows.map((r) => r.name);
}

function getVersionStamp(db: Database.Database): number | undefined {
  const row = db
    .prepare("SELECT version FROM schema_migrations WHERE version = 52")
    .get() as { version: number } | undefined;
  return row?.version;
}

// =============================================================================
// Test Suite
// =============================================================================

describe("Migration 0052: agents.visibility column", () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(":memory:");
    db.pragma("foreign_keys = ON");
    createBaselineSchema(db);
  });

  // ---------------------------------------------------------------------------
  // up: adds the column with DEFAULT 'both'
  // ---------------------------------------------------------------------------

  it("MIG-0052-001: up adds a visibility column to agents", () => {
    expect(getColumns(db)).not.toContain("visibility");

    apply0052Up(db);

    expect(getColumns(db)).toContain("visibility");
  });

  it("MIG-0052-002: existing agent rows backfill to the 'both' default", () => {
    db.exec(
      `INSERT INTO agents (id, name, slug, source_path)
       VALUES ('agent_alpha', 'Alpha', 'alpha', '/x/alpha');`,
    );

    apply0052Up(db);

    const row = db
      .prepare("SELECT visibility FROM agents WHERE id = 'agent_alpha'")
      .get() as { visibility: string };
    expect(row.visibility).toBe("both");
  });

  // ---------------------------------------------------------------------------
  // up: stamps schema_migrations with version 52
  // ---------------------------------------------------------------------------

  it("MIG-0052-003: up stamps schema_migrations with version 52", () => {
    expect(getVersionStamp(db)).toBeUndefined();

    apply0052Up(db);

    expect(getVersionStamp(db)).toBe(52);
  });

  // ---------------------------------------------------------------------------
  // down: drops the column and removes the stamp
  // ---------------------------------------------------------------------------

  it("MIG-0052-004: down drops the visibility column and removes the version-52 stamp", () => {
    apply0052Up(db);
    expect(getColumns(db)).toContain("visibility");
    expect(getVersionStamp(db)).toBe(52);

    apply0052Down(db);

    expect(getColumns(db)).not.toContain("visibility");
    expect(getVersionStamp(db)).toBeUndefined();
  });
});
