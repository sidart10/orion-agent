/**
 * Migration 0050: Re-flip `feature_agents_v2` ON
 * WFS-f005-archive-cornerstone (F-005 Phase 1 — Workflow A re-enable)
 *
 * Migration 0047 flipped `feature_agents_v2` ON (IMPL-011 exit gate).
 * WFS-ui-revert PLAN-03 hard-offed it (DB row → 'false'). F-005 Phase 1
 * re-flips it with migration 0050. This test verifies:
 *   - up flips a canonical 'false' row to 'true'
 *   - up stamps schema_migrations with version 50
 *   - re-running the migration is a no-op (the runner's version-check
 *     early-return is exercised separately; the .sql up is naturally
 *     idempotent via the guarded UPDATE + INSERT OR IGNORE)
 *   - up seeds the row defensively when absent (INSERT OR IGNORE)
 *   - down reverts 'true' → 'false' and removes the version-50 stamp
 *
 * ACCEPTED CONTRACT (identical to 0047): the guard is `WHERE value='false'`,
 * so a row that was deliberately set to 'false' WILL be flipped to 'true'
 * by `up`. This is not a bug — it mirrors 0047's behavior exactly and is
 * the intentional re-enable contract for F-005 Phase 1. The migration
 * cannot distinguish "0045 default false" from "user manually chose false";
 * F-005 deliberately re-enables the feature for all installs.
 *
 * Uses better-sqlite3 in-memory DB with a minimal baseline schema
 * (user_preferences + schema_migrations) applied as prerequisite.
 *
 * Test ID Convention: MIG-0050-{SEQ}
 */

import { describe, it, expect, beforeEach } from "vitest";
import Database from "better-sqlite3";
import { readFileSync } from "fs";
import { join } from "path";

// =============================================================================
// Helpers
// =============================================================================

/**
 * Apply the minimal baseline schema migration 0050 depends on:
 *   - user_preferences (seeded by 0045; the row 0050 flips lives here)
 *   - schema_migrations (created by 0001; the version stamp lives here)
 */
function createBaselineSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_preferences (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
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

function apply0050Up(db: Database.Database): void {
  applySqlFile(db, "src/db/migrations/0050_feature_agents_v2_reflip_up.sql");
}

function apply0050Down(db: Database.Database): void {
  applySqlFile(db, "src/db/migrations/0050_feature_agents_v2_reflip_down.sql");
}

function getFlag(db: Database.Database): string | undefined {
  const row = db
    .prepare(
      "SELECT value FROM user_preferences WHERE key = 'feature_agents_v2'",
    )
    .get() as { value: string } | undefined;
  return row?.value;
}

function getVersionStamp(db: Database.Database): number | undefined {
  const row = db
    .prepare("SELECT version FROM schema_migrations WHERE version = 50")
    .get() as { version: number } | undefined;
  return row?.version;
}

// =============================================================================
// Test Suite
// =============================================================================

describe("Migration 0050: Re-flip feature_agents_v2 ON (F-005 Phase 1)", () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(":memory:");
    db.pragma("foreign_keys = ON");
    createBaselineSchema(db);
  });

  // ---------------------------------------------------------------------------
  // up: flips 'false' → 'true'
  // ---------------------------------------------------------------------------

  it("MIG-0050-001: up flips a 'false' feature_agents_v2 row to 'true'", () => {
    // Seed the canonical post-WFS-ui-revert state.
    db.exec(
      "INSERT INTO user_preferences (key, value) VALUES ('feature_agents_v2', 'false');",
    );
    expect(getFlag(db)).toBe("false");

    apply0050Up(db);

    expect(getFlag(db)).toBe("true");
  });

  // ---------------------------------------------------------------------------
  // up: stamps schema_migrations with version 50
  // ---------------------------------------------------------------------------

  it("MIG-0050-002: up stamps schema_migrations with version 50", () => {
    db.exec(
      "INSERT INTO user_preferences (key, value) VALUES ('feature_agents_v2', 'false');",
    );
    expect(getVersionStamp(db)).toBeUndefined();

    apply0050Up(db);

    expect(getVersionStamp(db)).toBe(50);
  });

  // ---------------------------------------------------------------------------
  // idempotency: re-running up is a no-op (final state unchanged)
  // ---------------------------------------------------------------------------

  it("MIG-0050-003: re-running up is a no-op (idempotent — guarded UPDATE + INSERT OR IGNORE)", () => {
    db.exec(
      "INSERT INTO user_preferences (key, value) VALUES ('feature_agents_v2', 'false');",
    );

    apply0050Up(db);
    const flagAfterFirst = getFlag(db);
    const stampAfterFirst = getVersionStamp(db);

    // Second application must not change anything: the UPDATE's
    // `AND value = 'false'` guard no longer matches (row is 'true'),
    // and INSERT OR IGNORE on schema_migrations is a no-op.
    apply0050Up(db);

    expect(getFlag(db)).toBe(flagAfterFirst);
    expect(getFlag(db)).toBe("true");
    expect(getVersionStamp(db)).toBe(stampAfterFirst);
    expect(getVersionStamp(db)).toBe(50);

    // Exactly one feature_agents_v2 row — INSERT OR IGNORE did not duplicate.
    const count = db
      .prepare(
        "SELECT COUNT(*) AS c FROM user_preferences WHERE key = 'feature_agents_v2'",
      )
      .get() as { c: number };
    expect(count.c).toBe(1);
  });

  // ---------------------------------------------------------------------------
  // up: seeds the row defensively when absent (INSERT OR IGNORE)
  // ---------------------------------------------------------------------------

  it("MIG-0050-004: up seeds feature_agents_v2='true' when the row is absent", () => {
    // No feature_agents_v2 row at all — simulates an install that
    // somehow missed the 0045 seed.
    expect(getFlag(db)).toBeUndefined();

    apply0050Up(db);

    expect(getFlag(db)).toBe("true");
  });

  // ---------------------------------------------------------------------------
  // down: reverts 'true' → 'false' and removes the version-50 stamp
  // ---------------------------------------------------------------------------

  it("MIG-0050-005: down reverts 'true' → 'false' and removes the version-50 stamp", () => {
    db.exec(
      "INSERT INTO user_preferences (key, value) VALUES ('feature_agents_v2', 'false');",
    );

    apply0050Up(db);
    expect(getFlag(db)).toBe("true");
    expect(getVersionStamp(db)).toBe(50);

    apply0050Down(db);

    expect(getFlag(db)).toBe("false");
    expect(getVersionStamp(db)).toBeUndefined();
  });
});
