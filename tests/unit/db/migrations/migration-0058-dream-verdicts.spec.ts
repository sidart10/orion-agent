/**
 * Migration 0058: dream-cycle verdict cache.
 *
 * The dream-cycle significance filter caches model verdicts by
 * `(file_path, content_hash)` so unchanged journal days are not rescored.
 *
 * Test ID Convention: MIG-0058-{SEQ}
 */

import { readFileSync } from "fs";
import { join } from "path";
import { describe, it, expect, beforeEach } from "vitest";
import Database from "better-sqlite3";
import { applyMigration0058 } from "@/db/migrations/runner";

interface IDatabase {
  execute(query: string, params?: unknown[]): Promise<void>;
  select<T>(query: string, params?: unknown[]): Promise<T[]>;
}

function makeAdapter(db: Database.Database): IDatabase {
  return {
    async execute(query: string, params?: unknown[]): Promise<void> {
      if (params && params.length > 0) {
        db.prepare(query).run(...params);
      } else {
        db.exec(query);
      }
    },
    async select<T>(query: string, params?: unknown[]): Promise<T[]> {
      const stmt = db.prepare(query);
      return (params && params.length > 0 ? stmt.all(...params) : stmt.all()) as T[];
    },
  };
}

function createBaselineSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

function tableExists(db: Database.Database, name: string): boolean {
  return (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(name) !== undefined
  );
}

function indexNames(db: Database.Database): string[] {
  return (
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'dream_verdicts' ORDER BY name",
      )
      .all() as { name: string }[]
  ).map((r) => r.name);
}

function versionStamp(db: Database.Database): number | undefined {
  const row = db
    .prepare("SELECT version FROM schema_migrations WHERE version = 58")
    .get() as { version: number } | undefined;
  return row?.version;
}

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
  applySqlFile(db, "src/db/migrations/0058_dream_verdicts_up.sql");
}

function applyDownSql(db: Database.Database): void {
  applySqlFile(db, "src/db/migrations/0058_dream_verdicts_down.sql");
}

describe("Migration 0058: dream-cycle verdict cache", () => {
  let db: Database.Database;
  let adapter: IDatabase;

  beforeEach(() => {
    db = new Database(":memory:");
    createBaselineSchema(db);
    adapter = makeAdapter(db);
  });

  it("MIG-0058-001: creates dream_verdicts with expected cache columns", async () => {
    await applyMigration0058(adapter);

    expect(tableExists(db, "dream_verdicts")).toBe(true);
    const columns = db
      .prepare("PRAGMA table_info(dream_verdicts)")
      .all() as { name: string; notnull: number; pk: number }[];
    expect(columns.map((c) => c.name)).toEqual([
      "id",
      "file_path",
      "content_hash",
      "verdict",
      "reason",
      "model",
      "scored_at",
      "cost_usd",
      "created_at",
      "updated_at",
    ]);
    expect(columns.find((c) => c.name === "id")?.pk).toBe(1);
    expect(columns.find((c) => c.name === "file_path")?.notnull).toBe(1);
    expect(columns.find((c) => c.name === "content_hash")?.notnull).toBe(1);
  });

  it("MIG-0058-002: stamps schema_migrations with version 58", async () => {
    await applyMigration0058(adapter);
    expect(versionStamp(db)).toBe(58);
  });

  it("MIG-0058-003: installs lookup indexes", async () => {
    await applyMigration0058(adapter);
    expect(indexNames(db)).toEqual(
      expect.arrayContaining([
        "idx_dream_verdicts_file",
        "idx_dream_verdicts_scored",
        "idx_dream_verdicts_verdict",
      ]),
    );
  });

  it("MIG-0058-004: enforces worth/routine verdicts and unique file+hash cache keys", async () => {
    await applyMigration0058(adapter);

    const insert = db.prepare(`
      INSERT INTO dream_verdicts (
        id, file_path, content_hash, verdict, reason, model, scored_at, cost_usd
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insert.run(
      "verdict_1",
      "/vault/.orion/journal/2026-06-22.md",
      "hash_a",
      "routine",
      "only acknowledgements",
      "google/gemini-2.5-flash",
      "2026-06-23T05:00:00.000Z",
      0.001,
    );

    expect(() =>
      insert.run(
        "verdict_2",
        "/vault/.orion/journal/2026-06-22.md",
        "hash_a",
        "worth",
        "duplicate cache key",
        "google/gemini-2.5-flash",
        "2026-06-23T05:01:00.000Z",
        0.001,
      ),
    ).toThrow(/UNIQUE/);
    expect(() =>
      insert.run(
        "verdict_3",
        "/vault/.orion/journal/2026-06-23.md",
        "hash_b",
        "maybe",
        "invalid verdict",
        "google/gemini-2.5-flash",
        "2026-06-24T05:00:00.000Z",
        0.001,
      ),
    ).toThrow(/CHECK/);
  });

  it("MIG-0058-005: applying twice is idempotent", async () => {
    await applyMigration0058(adapter);
    await applyMigration0058(adapter);

    const count = db
      .prepare("SELECT COUNT(*) AS c FROM schema_migrations WHERE version = 58")
      .get() as { c: number };
    expect(count.c).toBe(1);
    expect(tableExists(db, "dream_verdicts")).toBe(true);
  });

  it("MIG-0058-006: UP and DOWN SQL artifacts create and remove the table", () => {
    const db2 = new Database(":memory:");
    createBaselineSchema(db2);

    applyUpSql(db2);
    expect(tableExists(db2, "dream_verdicts")).toBe(true);
    expect(versionStamp(db2)).toBe(58);

    applyDownSql(db2);
    expect(tableExists(db2, "dream_verdicts")).toBe(false);
    expect(versionStamp(db2)).toBeUndefined();
    db2.close();
  });
});
