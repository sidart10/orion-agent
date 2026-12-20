/**
 * Migration 0055: PARA entity status-change audit triggers
 * orion-fresh-start-phase1
 *
 * Three AFTER-UPDATE-OF-status triggers (para_projects, para_areas,
 * para_resources) INSERT a `status_change` row into `entity_changes` whenever a
 * row's `status` actually changes. The triggers fire for ALL connections —
 * including a RAW-SQL `UPDATE` that bypasses every app code path — so any future
 * status drift leaves a traceable `source='db_trigger'` fingerprint.
 *
 * These tests apply migration 0055 to an in-memory better-sqlite3 DB via an
 * IDatabase adapter (mirrors runner.ts's IDatabase + the migration-0054 spec),
 * importing applyMigration0055 DIRECTLY — NOT via applyMigrations(). They then
 * perform a RAW `UPDATE para_* SET status=...` (simulating raw-SQL drift) and
 * assert the audit row appears, and assert no row is written when status is
 * unchanged (the `WHEN old.status IS NOT new.status` guard).
 *
 * The `entity_changes` table is normally created by the Rust init path
 * (src-tauri/src/memory/schema.rs); here the harness creates it with the EXACT
 * column set Rust uses.
 *
 * Test ID Convention: MIG-0055-{SEQ}
 */

import { describe, it, expect, beforeEach } from "vitest";
import Database from "better-sqlite3";
import { applyMigration0055 } from "@/db/migrations/runner";

// ---------------------------------------------------------------------------
// Minimal IDatabase adapter wrapping better-sqlite3 (mirrors migration-0054 spec)
// ---------------------------------------------------------------------------

interface IDatabase {
  execute(query: string, params?: unknown[]): Promise<void>;
  select<T>(query: string, params?: unknown[]): Promise<T[]>;
}

function makeAdapter(db: Database.Database): IDatabase {
  return {
    async execute(query: string, params?: unknown[]): Promise<void> {
      if (params && params.length > 0) {
        db.prepare(query).run(...(params as unknown[]));
      } else {
        db.exec(query);
      }
    },
    async select<T>(query: string, params?: unknown[]): Promise<T[]> {
      const stmt = db.prepare(query);
      return (params && params.length > 0
        ? stmt.all(...(params as unknown[]))
        : stmt.all()) as T[];
    },
  };
}

// ---------------------------------------------------------------------------
// Baseline schema — the three migrated PARA tables (subset, enough to carry a
// `status` column the trigger fires on) + entity_changes (EXACT Rust columns)
// + schema_migrations.
// ---------------------------------------------------------------------------

function createBaselineSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS para_projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      status TEXT NOT NULL,
      path TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS para_areas (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      status TEXT NOT NULL,
      path TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS para_resources (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      status TEXT NOT NULL,
      path TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- EXACT entity_changes column set from src-tauri/src/memory/schema.rs.
    CREATE TABLE IF NOT EXISTS entity_changes (
      id TEXT PRIMARY KEY,
      entity_id TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      field_name TEXT,
      old_value TEXT,
      new_value TEXT,
      change_type TEXT NOT NULL,
      detected_at TEXT NOT NULL DEFAULT (datetime('now')),
      source TEXT NOT NULL DEFAULT 'system',
      conversation_id TEXT
    );

    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

interface EntityChangeRow {
  id: string;
  entity_id: string;
  entity_type: string;
  field_name: string | null;
  old_value: string | null;
  new_value: string | null;
  change_type: string;
  detected_at: string;
  source: string;
  conversation_id: string | null;
}

function seedProject(db: Database.Database, id: string, status = "active"): void {
  db.prepare(
    `INSERT INTO para_projects (id, name, status, path, created_at, updated_at)
     VALUES (?, ?, ?, ?, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
  ).run(id, `Project ${id}`, status, `/vault/Projects/${id}`);
}

function seedArea(db: Database.Database, id: string, status = "active"): void {
  db.prepare(
    `INSERT INTO para_areas (id, name, status, path, created_at, updated_at)
     VALUES (?, ?, ?, ?, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
  ).run(id, `Area ${id}`, status, `/vault/Areas/${id}`);
}

function seedResource(db: Database.Database, id: string, status = "active"): void {
  db.prepare(
    `INSERT INTO para_resources (id, name, status, path, created_at, updated_at)
     VALUES (?, ?, ?, ?, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
  ).run(id, `Resource ${id}`, status, `/vault/Resources/${id}`);
}

function getChanges(
  db: Database.Database,
  entityId: string,
): EntityChangeRow[] {
  return db
    .prepare("SELECT * FROM entity_changes WHERE entity_id = ? ORDER BY rowid")
    .all(entityId) as EntityChangeRow[];
}

function getVersionStamp(db: Database.Database): number | undefined {
  const row = db
    .prepare("SELECT version FROM schema_migrations WHERE version = 55")
    .get() as { version: number } | undefined;
  return row?.version;
}

function triggerNames(db: Database.Database): string[] {
  return (
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name",
      )
      .all() as { name: string }[]
  ).map((r) => r.name);
}

// =============================================================================
// Test Suite
// =============================================================================

describe("Migration 0055: PARA status-change audit triggers", () => {
  let db: Database.Database;
  let adapter: IDatabase;

  beforeEach(async () => {
    db = new Database(":memory:");
    db.pragma("foreign_keys = ON");
    createBaselineSchema(db);
    adapter = makeAdapter(db);
    await applyMigration0055(adapter);
  });

  // ---------------------------------------------------------------------------
  // Trigger creation + version stamp
  // ---------------------------------------------------------------------------

  it("MIG-0055-001: creates all three status-audit triggers", () => {
    expect(triggerNames(db)).toEqual([
      "trg_para_areas_status_audit",
      "trg_para_projects_status_audit",
      "trg_para_resources_status_audit",
    ]);
  });

  it("MIG-0055-002: stamps schema_migrations with version 55", () => {
    expect(getVersionStamp(db)).toBe(55);
  });

  // ---------------------------------------------------------------------------
  // RAW-SQL drift IS audited (the core safety-net behavior)
  // ---------------------------------------------------------------------------

  it("MIG-0055-003: a RAW-SQL archive UPDATE leaves a db_trigger audit row (drift fingerprint)", () => {
    seedProject(db, "proj_drift");

    // Simulate the regression: a raw-SQL write that bypasses every app path.
    db.prepare("UPDATE para_projects SET status='archived' WHERE id=?").run(
      "proj_drift",
    );

    const rows = getChanges(db, "proj_drift");
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row.source).toBe("db_trigger");
    expect(row.new_value).toBe("archived");
    expect(row.old_value).toBe("active");
    expect(row.field_name).toBe("status");
    expect(row.change_type).toBe("status_change");
    expect(row.entity_type).toBe("project");
    expect(row.entity_id).toBe("proj_drift");
    expect(row.conversation_id).toBeNull();
    // id is a 32-char hex (lower(hex(randomblob(16)))).
    expect(row.id).toMatch(/^[0-9a-f]{32}$/);
    expect(row.detected_at).toBeTruthy();
  });

  it("MIG-0055-004: a mass RAW-SQL archive audits EVERY changed row", () => {
    seedProject(db, "proj_a");
    seedProject(db, "proj_b");
    seedProject(db, "proj_c");

    // The exact regression shape: UPDATE with no WHERE filter.
    db.prepare("UPDATE para_projects SET status='archived'").run();

    for (const id of ["proj_a", "proj_b", "proj_c"]) {
      const rows = getChanges(db, id);
      expect(rows).toHaveLength(1);
      expect(rows[0].source).toBe("db_trigger");
      expect(rows[0].new_value).toBe("archived");
    }
    const total = db
      .prepare("SELECT COUNT(*) AS c FROM entity_changes")
      .get() as { c: number };
    expect(total.c).toBe(3);
  });

  // ---------------------------------------------------------------------------
  // No-op guard: WHEN old.status IS NOT new.status
  // ---------------------------------------------------------------------------

  it("MIG-0055-005: NO audit row when an UPDATE leaves status unchanged", () => {
    seedProject(db, "proj_noop", "active");

    // status stays 'active'; a non-status column changes.
    db.prepare(
      "UPDATE para_projects SET status='active', path=? WHERE id=?",
    ).run("/vault/Projects/proj_noop_moved", "proj_noop");

    expect(getChanges(db, "proj_noop")).toHaveLength(0);
    const total = db
      .prepare("SELECT COUNT(*) AS c FROM entity_changes")
      .get() as { c: number };
    expect(total.c).toBe(0);
  });

  it("MIG-0055-006: an UPDATE that does NOT touch status writes no audit row", () => {
    seedProject(db, "proj_pathonly", "active");

    db.prepare("UPDATE para_projects SET path=? WHERE id=?").run(
      "/vault/Projects/elsewhere",
      "proj_pathonly",
    );

    expect(getChanges(db, "proj_pathonly")).toHaveLength(0);
  });

  // ---------------------------------------------------------------------------
  // All three tables fire with the right entity_type literal
  // ---------------------------------------------------------------------------

  it("MIG-0055-007: para_areas trigger fires with entity_type='area'", () => {
    seedArea(db, "area_1", "active");

    db.prepare("UPDATE para_areas SET status='paused' WHERE id=?").run(
      "area_1",
    );

    const rows = getChanges(db, "area_1");
    expect(rows).toHaveLength(1);
    expect(rows[0].entity_type).toBe("area");
    expect(rows[0].old_value).toBe("active");
    expect(rows[0].new_value).toBe("paused");
    expect(rows[0].source).toBe("db_trigger");
  });

  it("MIG-0055-008: para_resources trigger fires with entity_type='resource'", () => {
    seedResource(db, "res_1", "active");

    db.prepare("UPDATE para_resources SET status='archived' WHERE id=?").run(
      "res_1",
    );

    const rows = getChanges(db, "res_1");
    expect(rows).toHaveLength(1);
    expect(rows[0].entity_type).toBe("resource");
    expect(rows[0].new_value).toBe("archived");
    expect(rows[0].source).toBe("db_trigger");
  });

  // ---------------------------------------------------------------------------
  // Non-archive transitions are captured too (not archive-specific)
  // ---------------------------------------------------------------------------

  it("MIG-0055-009: captures a generic status transition (active -> paused), not just archive", () => {
    seedProject(db, "proj_pause", "active");

    db.prepare("UPDATE para_projects SET status='paused' WHERE id=?").run(
      "proj_pause",
    );

    const rows = getChanges(db, "proj_pause");
    expect(rows).toHaveLength(1);
    expect(rows[0].old_value).toBe("active");
    expect(rows[0].new_value).toBe("paused");
  });

  it("MIG-0055-010: each subsequent status change appends another audit row", () => {
    seedProject(db, "proj_multi", "active");

    db.prepare("UPDATE para_projects SET status='paused' WHERE id=?").run(
      "proj_multi",
    );
    db.prepare("UPDATE para_projects SET status='archived' WHERE id=?").run(
      "proj_multi",
    );

    const rows = getChanges(db, "proj_multi");
    expect(rows).toHaveLength(2);
    expect(rows[0].old_value).toBe("active");
    expect(rows[0].new_value).toBe("paused");
    expect(rows[1].old_value).toBe("paused");
    expect(rows[1].new_value).toBe("archived");
  });

  // ---------------------------------------------------------------------------
  // Idempotency + .sql artifact parity
  // ---------------------------------------------------------------------------

  it("MIG-0055-011: applying the migration twice is idempotent (no duplicate stamp, triggers intact)", async () => {
    await applyMigration0055(adapter);

    expect(triggerNames(db)).toHaveLength(3);
    const count = db
      .prepare("SELECT COUNT(*) AS c FROM schema_migrations WHERE version = 55")
      .get() as { c: number };
    expect(count.c).toBe(1);

    // Behavior still correct after a re-apply.
    seedProject(db, "proj_after_reapply");
    db.prepare("UPDATE para_projects SET status='archived' WHERE id=?").run(
      "proj_after_reapply",
    );
    expect(getChanges(db, "proj_after_reapply")).toHaveLength(1);
  });

  it("MIG-0055-012: the UP .sql artifact installs the SAME triggers as the runner fn", () => {
    // Fresh DB applied via the .sql artifact instead of the runner fn.
    const db2 = new Database(":memory:");
    createBaselineSchema(db2);
    applyUpSql(db2);

    expect(triggerNames(db2)).toEqual([
      "trg_para_areas_status_audit",
      "trg_para_projects_status_audit",
      "trg_para_resources_status_audit",
    ]);

    seedProject(db2, "proj_sql");
    db2
      .prepare("UPDATE para_projects SET status='archived' WHERE id=?")
      .run("proj_sql");
    expect(getChanges(db2, "proj_sql")).toHaveLength(1);

    const stamp = db2
      .prepare("SELECT version FROM schema_migrations WHERE version = 55")
      .get() as { version: number } | undefined;
    expect(stamp?.version).toBe(55);
    db2.close();
  });

  it("MIG-0055-013: the DOWN .sql artifact drops the triggers and un-stamps; existing audit rows survive", () => {
    seedProject(db, "proj_pre_down");
    db.prepare("UPDATE para_projects SET status='archived' WHERE id=?").run(
      "proj_pre_down",
    );
    expect(getChanges(db, "proj_pre_down")).toHaveLength(1);

    applyDownSql(db);

    // Triggers gone, stamp removed.
    expect(triggerNames(db)).toHaveLength(0);
    expect(getVersionStamp(db)).toBeUndefined();

    // Existing audit row is historical data — DOWN must not delete it.
    expect(getChanges(db, "proj_pre_down")).toHaveLength(1);

    // After DOWN, a raw UPDATE no longer audits (mechanism removed).
    seedProject(db, "proj_post_down");
    db.prepare("UPDATE para_projects SET status='archived' WHERE id=?").run(
      "proj_post_down",
    );
    expect(getChanges(db, "proj_post_down")).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// .sql artifact helpers (mirror the migration-0054 spec)
// ---------------------------------------------------------------------------

import { readFileSync } from "fs";
import { join } from "path";

/**
 * Split a .sql file into executable statements. Triggers contain inner `;`
 * inside their BEGIN...END body, so a naive split-on-`;` would shred them. We
 * strip line comments, then split on the trailing `END;` of each trigger and on
 * top-level statement `;`. Simplest robust approach: execute the whole stripped
 * file at once via db.exec (better-sqlite3 supports multi-statement exec,
 * including compound trigger bodies).
 */
function applySqlFile(db: Database.Database, relPath: string): void {
  const raw = readFileSync(join(process.cwd(), relPath), "utf-8");
  const stripped = raw
    .split("\n")
    .map((line) => {
      const idx = line.indexOf("--");
      return idx >= 0 ? line.slice(0, idx) : line;
    })
    .join("\n");
  db.exec(stripped);
}

function applyUpSql(db: Database.Database): void {
  applySqlFile(db, "src/db/migrations/0055_para_status_audit_triggers_up.sql");
}

function applyDownSql(db: Database.Database): void {
  applySqlFile(db, "src/db/migrations/0055_para_status_audit_triggers_down.sql");
}
