/**
 * Migration 0057: re-sweep legacy task statuses -> canonical + para_tasks audit
 * project-settings-home-polish
 *
 * (1) Re-applies migration 0034's EXACT legacy->canonical task-status mapping to
 * any para_tasks rows that regrew legacy values (registered/planned->todo,
 * executing->in_progress, paused/failed->blocked, completed->done, queued
 * unchanged), snapshotting every pre-sweep status into
 * _migration_0057_status_backup BEFORE the UPDATEs.
 * (2) Installs an AFTER-UPDATE-OF-status audit trigger on para_tasks (migration
 * 0055 covered the entity tables but NOT para_tasks) so any future status drift
 * leaves a `source='db_trigger'` fingerprint in `entity_changes`.
 *
 * These tests apply migration 0057 to an in-memory better-sqlite3 DB via an
 * IDatabase adapter (mirrors the migration-0054 / migration-0055 specs),
 * importing applyMigration0057 DIRECTLY — NOT via applyMigrations().
 *
 * Test ID Convention: MIG-0057-{SEQ}
 */

import { describe, it, expect, beforeEach } from "vitest";
import Database from "better-sqlite3";
import { applyMigration0057 } from "@/db/migrations/runner";

// ---------------------------------------------------------------------------
// Minimal IDatabase adapter wrapping better-sqlite3 (mirrors migration-0055 spec)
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
// Baseline schema — para_tasks (enough to carry a status column the trigger
// fires on + the re-sweep updates) + entity_changes (EXACT Rust columns) +
// schema_migrations.
// ---------------------------------------------------------------------------

function createBaselineSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS para_tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      project_id TEXT,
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

function seedTask(db: Database.Database, id: string, status: string): void {
  db.prepare(
    `INSERT INTO para_tasks (id, title, status, created_at, updated_at)
     VALUES (?, ?, ?, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
  ).run(id, `Task ${id}`, status);
}

function statusOf(db: Database.Database, id: string): string | undefined {
  const row = db
    .prepare("SELECT status FROM para_tasks WHERE id = ?")
    .get(id) as { status: string } | undefined;
  return row?.status;
}

function getChanges(db: Database.Database, entityId: string): EntityChangeRow[] {
  return db
    .prepare("SELECT * FROM entity_changes WHERE entity_id = ? ORDER BY rowid")
    .all(entityId) as EntityChangeRow[];
}

function getVersionStamp(db: Database.Database): number | undefined {
  const row = db
    .prepare("SELECT version FROM schema_migrations WHERE version = 57")
    .get() as { version: number } | undefined;
  return row?.version;
}

function tableExists(db: Database.Database, name: string): boolean {
  return (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
      .get(name) !== undefined
  );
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

// The EXACT 0034/0057 mapping under test.
const LEGACY_TO_CANONICAL: Record<string, string> = {
  registered: "todo",
  planned: "todo",
  executing: "in_progress",
  paused: "blocked",
  failed: "blocked",
  completed: "done",
};

// =============================================================================
// Test Suite
// =============================================================================

describe("Migration 0057: re-sweep legacy task statuses + para_tasks audit", () => {
  let db: Database.Database;
  let adapter: IDatabase;

  beforeEach(() => {
    db = new Database(":memory:");
    db.pragma("foreign_keys = ON");
    createBaselineSchema(db);
    adapter = makeAdapter(db);
    // NOTE: migration is applied PER-TEST (after seeding legacy rows) so the
    // re-sweep has pre-existing data to operate on.
  });

  // ---------------------------------------------------------------------------
  // Trigger creation + version stamp + backup table
  // ---------------------------------------------------------------------------

  it("MIG-0057-001: creates the para_tasks status-audit trigger", async () => {
    await applyMigration0057(adapter);
    expect(triggerNames(db)).toContain("trg_para_tasks_status_audit");
  });

  it("MIG-0057-002: stamps schema_migrations with version 57", async () => {
    await applyMigration0057(adapter);
    expect(getVersionStamp(db)).toBe(57);
  });

  it("MIG-0057-003: creates the forensic backup table", async () => {
    await applyMigration0057(adapter);
    expect(tableExists(db, "_migration_0057_status_backup")).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // Re-sweep: EXACTLY migration 0034's legacy->canonical mapping
  // ---------------------------------------------------------------------------

  it("MIG-0057-004: re-sweeps every legacy status to canonical (0034 mapping)", async () => {
    for (const legacy of Object.keys(LEGACY_TO_CANONICAL)) {
      seedTask(db, `task_${legacy}`, legacy);
    }
    // Already-canonical rows must pass through untouched.
    seedTask(db, "task_queued", "queued");
    seedTask(db, "task_todo", "todo");
    seedTask(db, "task_done", "done");

    await applyMigration0057(adapter);

    for (const [legacy, canonical] of Object.entries(LEGACY_TO_CANONICAL)) {
      expect(statusOf(db, `task_${legacy}`)).toBe(canonical);
    }
    expect(statusOf(db, "task_queued")).toBe("queued");
    expect(statusOf(db, "task_todo")).toBe("todo");
    expect(statusOf(db, "task_done")).toBe("done");
  });

  it("MIG-0057-005: paused and failed both collapse to blocked", async () => {
    seedTask(db, "task_paused", "paused");
    seedTask(db, "task_failed", "failed");

    await applyMigration0057(adapter);

    expect(statusOf(db, "task_paused")).toBe("blocked");
    expect(statusOf(db, "task_failed")).toBe("blocked");
  });

  // ---------------------------------------------------------------------------
  // Forensic backup: pre-sweep statuses snapshotted, canonical rows excluded
  // ---------------------------------------------------------------------------

  it("MIG-0057-006: backs up each pre-sweep legacy status (canonical rows excluded)", async () => {
    seedTask(db, "task_registered", "registered");
    seedTask(db, "task_completed", "completed");
    seedTask(db, "task_queued", "queued"); // canonical -> NOT backed up

    await applyMigration0057(adapter);

    const backup = db
      .prepare(
        "SELECT task_id, old_status FROM _migration_0057_status_backup ORDER BY task_id",
      )
      .all() as { task_id: string; old_status: string }[];

    expect(backup).toEqual([
      { task_id: "task_completed", old_status: "completed" },
      { task_id: "task_registered", old_status: "registered" },
    ]);
    // The already-canonical 'queued' row is NOT in the backup (WHERE status IN legacy).
    expect(backup.some((r) => r.task_id === "task_queued")).toBe(false);
  });

  // ---------------------------------------------------------------------------
  // para_tasks status-audit trigger (the safety-net) fires on later drift
  // ---------------------------------------------------------------------------

  it("MIG-0057-007: a RAW-SQL status UPDATE leaves a db_trigger audit row (entity_type='task')", async () => {
    await applyMigration0057(adapter);
    seedTask(db, "task_drift", "todo");

    db.prepare("UPDATE para_tasks SET status='in_progress' WHERE id=?").run(
      "task_drift",
    );

    const rows = getChanges(db, "task_drift");
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row.source).toBe("db_trigger");
    expect(row.entity_type).toBe("task");
    expect(row.field_name).toBe("status");
    expect(row.old_value).toBe("todo");
    expect(row.new_value).toBe("in_progress");
    expect(row.change_type).toBe("status_change");
    expect(row.conversation_id).toBeNull();
    expect(row.id).toMatch(/^[0-9a-f]{32}$/);
  });

  it("MIG-0057-008: NO audit row when an UPDATE leaves status unchanged", async () => {
    await applyMigration0057(adapter);
    seedTask(db, "task_noop", "todo");

    db.prepare(
      "UPDATE para_tasks SET status='todo', title=? WHERE id=?",
    ).run("Renamed", "task_noop");

    expect(getChanges(db, "task_noop")).toHaveLength(0);
  });

  // ---------------------------------------------------------------------------
  // Idempotency
  // ---------------------------------------------------------------------------

  it("MIG-0057-009: applying the migration twice is idempotent (single stamp, trigger intact)", async () => {
    seedTask(db, "task_registered", "registered");
    await applyMigration0057(adapter);
    await applyMigration0057(adapter);

    // Re-sweep not double-applied to harm (registered already -> todo).
    expect(statusOf(db, "task_registered")).toBe("todo");
    const count = db
      .prepare("SELECT COUNT(*) AS c FROM schema_migrations WHERE version = 57")
      .get() as { c: number };
    expect(count.c).toBe(1);
    expect(
      triggerNames(db).filter((n) => n === "trg_para_tasks_status_audit"),
    ).toHaveLength(1);
  });

  // ---------------------------------------------------------------------------
  // .sql artifact parity (UP re-sweeps + installs trigger; DOWN restores)
  // ---------------------------------------------------------------------------

  it("MIG-0057-010: the UP .sql artifact re-sweeps + installs the trigger + stamps 57", () => {
    const db2 = new Database(":memory:");
    createBaselineSchema(db2);
    seedTask(db2, "task_executing", "executing");
    applyUpSql(db2);

    expect(statusOf(db2, "task_executing")).toBe("in_progress");
    expect(triggerNames(db2)).toContain("trg_para_tasks_status_audit");
    const stamp = db2
      .prepare("SELECT version FROM schema_migrations WHERE version = 57")
      .get() as { version: number } | undefined;
    expect(stamp?.version).toBe(57);
    db2.close();
  });

  it("MIG-0057-011: the DOWN .sql artifact restores pre-sweep status, drops the trigger + backup", () => {
    const db2 = new Database(":memory:");
    createBaselineSchema(db2);
    seedTask(db2, "task_paused", "paused");
    applyUpSql(db2);
    expect(statusOf(db2, "task_paused")).toBe("blocked"); // re-swept

    applyDownSql(db2);

    // Status restored to the pre-sweep legacy value from the backup snapshot.
    expect(statusOf(db2, "task_paused")).toBe("paused");
    // Trigger + backup table gone.
    expect(triggerNames(db2)).not.toContain("trg_para_tasks_status_audit");
    expect(tableExists(db2, "_migration_0057_status_backup")).toBe(false);
    db2.close();
  });
});

// ---------------------------------------------------------------------------
// .sql artifact helpers (mirror the migration-0055 spec)
// ---------------------------------------------------------------------------

import { readFileSync } from "fs";
import { join } from "path";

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
  applySqlFile(db, "src/db/migrations/0057_normalize_task_statuses_resweep_up.sql");
}

function applyDownSql(db: Database.Database): void {
  applySqlFile(db, "src/db/migrations/0057_normalize_task_statuses_resweep_down.sql");
}
