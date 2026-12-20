/**
 * Phase-2 2a — ensureJunctionSchema (sidecar para-inbox).
 *
 * Verifies the non-destructive UNION reconcile of the
 * para_resource_projects / para_resource_areas junction tables: fresh tables are
 * born with {source, last_synced_at, relationship}; a pre-existing divergent
 * table is healed by ADD COLUMN (both directions); idempotent.
 *
 * Uses node:sqlite DatabaseSync (mirrors para-inbox-cli.spec.ts).
 * Test ID Convention: MIG-2A-{SEQ}
 */

import { describe, it, expect, beforeAll } from "vitest";
import { createRequire } from "module";

const _require = createRequire(import.meta.url);
const { DatabaseSync } = _require("node:sqlite");

type EnsureFn = (db: unknown) => void;
let ensureJunctionSchema: EnsureFn;

beforeAll(async () => {
  const mod = await import(
    "../../../../src-tauri/sidecar/cli/lib/para-inbox.mjs"
  );
  ensureJunctionSchema = mod.ensureJunctionSchema as EnsureFn;
});

function colNames(db: any, table: string): Set<string> {
  return new Set(
    db.prepare(`PRAGMA table_info(${table})`).all().map((r: any) => r.name),
  );
}

const TABLES = ["para_resource_projects", "para_resource_areas"] as const;

describe("ensureJunctionSchema (Phase-2 2a)", () => {
  // MIG-2A-001
  it("creates both junction tables with the union column set on a fresh DB", () => {
    const db = new DatabaseSync(":memory:");
    ensureJunctionSchema(db);
    for (const t of TABLES) {
      const c = colNames(db, t);
      expect(c.has("source")).toBe(true);
      expect(c.has("last_synced_at")).toBe(true);
      expect(c.has("relationship")).toBe(true);
    }
    db.close();
  });

  // MIG-2A-002 — heal a legacy {relationship}-only table (the live bug shape).
  it("heals a {relationship}-only table by adding source + last_synced_at, preserving rows", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(
      `CREATE TABLE para_resource_projects (
         resource_id TEXT NOT NULL, project_id TEXT NOT NULL,
         relationship TEXT DEFAULT 'related', created_at TEXT,
         PRIMARY KEY (resource_id, project_id))`,
    );
    db.exec(
      `INSERT INTO para_resource_projects (resource_id, project_id, relationship)
       VALUES ('r1','p1','supports')`,
    );

    ensureJunctionSchema(db);

    const c = colNames(db, "para_resource_projects");
    expect(c.has("source")).toBe(true);
    expect(c.has("last_synced_at")).toBe(true);
    expect(c.has("relationship")).toBe(true);
    // the frontend reader's SELECT shape now works
    const row: any = db
      .prepare(
        `SELECT source, last_synced_at, relationship FROM para_resource_projects
         WHERE resource_id='r1' AND project_id='p1'`,
      )
      .get();
    expect(row.relationship).toBe("supports"); // preserved
    expect(row.source).toBe("yaml"); // NOT NULL DEFAULT backfill
    expect(row.last_synced_at).toBeNull();
    db.close();
  });

  // MIG-2A-003 — heal a 0013 {source}-only table by adding relationship.
  it("heals a {source}-only (migration-0013) table by adding relationship", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(
      `CREATE TABLE para_resource_areas (
         resource_id TEXT NOT NULL, area_id TEXT NOT NULL,
         source TEXT NOT NULL DEFAULT 'yaml', last_synced_at TEXT, created_at TEXT,
         PRIMARY KEY (resource_id, area_id))`,
    );
    db.exec(
      `INSERT INTO para_resource_areas (resource_id, area_id, source)
       VALUES ('r1','a1','user')`,
    );

    ensureJunctionSchema(db);

    const c = colNames(db, "para_resource_areas");
    expect(c.has("relationship")).toBe(true);
    const row: any = db
      .prepare(
        `SELECT source, relationship FROM para_resource_areas
         WHERE resource_id='r1' AND area_id='a1'`,
      )
      .get();
    expect(row.source).toBe("user"); // preserved
    expect(row.relationship).toBe("related"); // default
    db.close();
  });

  // MIG-2A-004 — idempotent (second call no-op, no duplicate column / throw).
  it("is idempotent across repeated calls", () => {
    const db = new DatabaseSync(":memory:");
    ensureJunctionSchema(db);
    expect(() => ensureJunctionSchema(db)).not.toThrow();
    // exactly one `source` column, indexes present.
    const c = colNames(db, "para_resource_projects");
    expect([...c].filter((n) => n === "source")).toHaveLength(1);
    const idx = db
      .prepare(`PRAGMA index_list(para_resource_projects)`)
      .all()
      .map((r: any) => r.name);
    expect(idx).toContain("idx_res_proj_source");
    db.close();
  });
});
