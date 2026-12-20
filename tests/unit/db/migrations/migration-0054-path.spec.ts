/**
 * Migration 0054: PARA entity `path` re-value FILE -> DIR
 * orion-fresh-start-phase1 (VAL-1D)
 *
 * `para_projects.path` (and its siblings `para_areas.path`, `para_resources.path`)
 * historically stored the manifest FILE path for an entity bundle
 * (legacy: `<dir>/_meta.yaml`). The 1a write path (create-project.ts) now
 * persists the bundle DIRECTORY (`<dir>`). This migration re-values existing
 * FILE paths to DIR so the UNIQUE `path` column becomes uniform.
 *
 * SCOPE (verified against the live profile DB, read-only census 2026-06-17):
 *   - para_projects   29 rows, 25 FILE-suffixed -> MIGRATE
 *   - para_areas       9 rows,  9 FILE-suffixed -> MIGRATE
 *   - para_resources  14 rows, 13 FILE-suffixed -> MIGRATE
 *   - para_contacts    1 row,   0 FILE-suffixed -> EXCLUDED (path IS a file:
 *                                                  firstname-lastname.yaml, not a bundle)
 *   - para_inbox_items 1 row,   0 FILE-suffixed -> EXCLUDED (individual file, not a bundle)
 *
 * The transform mirrors getProjectDir() in src/lib/para/project-path.ts EXACTLY:
 * strip a trailing `/_meta.yaml` or `/index.md` (POSIX or Windows separator);
 * leave an already-directory path unchanged (IDEMPOTENT). It is a pure path-
 * STRING transform — it never consults the filesystem (so an ORPHAN row whose
 * manifest is gone still gets re-valued) and it touches ONLY the `path` column,
 * NEVER `id`.
 *
 * This migration is now CHAINED (armed by the 2026-06-17 Phase-1 live-cutover):
 * applyMigration0054 runs in applyMigrations() and LATEST_MIGRATION_VERSION is 54.
 * This test still imports applyMigration0054 DIRECTLY (in-memory IDatabase) to
 * exercise its transform + reversibility in isolation from the full chain.
 *
 * Uses better-sqlite3 in-memory DB via an IDatabase adapter (mirrors runner.ts's
 * IDatabase), importing applyMigration0054 DIRECTLY — NOT via applyMigrations().
 *
 * Test ID Convention: MIG-0054-{SEQ}
 */

import { describe, it, expect, beforeEach } from "vitest";
import Database from "better-sqlite3";
import { applyMigration0054 } from "@/db/migrations/runner";

// ---------------------------------------------------------------------------
// Minimal IDatabase adapter wrapping better-sqlite3 (mirrors runner-atomicity.spec.ts)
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
// Baseline schema — the three migrated PARA tables (subset of the real schema,
// enough to exercise the UNIQUE(path) column + the re-value UPDATE) plus the
// two EXCLUDED tables (para_contacts, para_inbox_items) to prove they are not
// touched, plus schema_migrations.
// ---------------------------------------------------------------------------

function createBaselineSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS para_projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      status TEXT NOT NULL,
      priority TEXT NOT NULL,
      path TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_para_projects_path ON para_projects(path);

    CREATE TABLE IF NOT EXISTS para_areas (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      status TEXT NOT NULL,
      path TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_para_areas_path ON para_areas(path);

    CREATE TABLE IF NOT EXISTS para_resources (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      status TEXT NOT NULL,
      path TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_para_resources_path ON para_resources(path);

    CREATE TABLE IF NOT EXISTS para_contacts (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      path TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_para_contacts_path ON para_contacts(path);

    CREATE TABLE IF NOT EXISTS para_inbox_items (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      path TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_para_inbox_path ON para_inbox_items(path);

    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

// ---------------------------------------------------------------------------
// Fixture rows — THREE kinds per the VAL-1D spec:
//   (a) legacy FILE row:    <dir>/_meta.yaml
//   (b) already-DIR row:    <dir>
//   (c) orphan FILE row:    <dir>/_meta.yaml whose manifest file does NOT exist
//       (the migration never touches the filesystem, so it is re-valued too)
// Plus a future index.md FILE row to lock the second suffix arm.
// ---------------------------------------------------------------------------

const VAULT = "/Users/example/Orion/vaults/uid";

interface Row {
  id: string;
  name: string;
  path: string;
}

// para_projects fixture (the canonical table)
const PROJECT_LEGACY: Row = {
  id: "proj_legacy",
  name: "Legacy File Project",
  path: `${VAULT}/Projects/legacy-proj/_meta.yaml`,
};
const PROJECT_DIR: Row = {
  id: "proj_dir",
  name: "Already Dir Project",
  path: `${VAULT}/Projects/dir-proj`,
};
const PROJECT_ORPHAN: Row = {
  id: "proj_orphan",
  name: "Orphan File Project",
  path: `${VAULT}/Projects/orphan-proj/_meta.yaml`, // manifest does not exist on disk
};
const PROJECT_INDEX_MD: Row = {
  id: "proj_index_md",
  name: "Future index.md Project",
  path: `${VAULT}/Projects/indexmd-proj/index.md`,
};

function seedProjects(db: Database.Database): void {
  const insert = db.prepare(
    `INSERT INTO para_projects (id, name, status, priority, path, created_at, updated_at)
     VALUES (?, ?, 'active', 'medium', ?, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
  );
  for (const r of [PROJECT_LEGACY, PROJECT_DIR, PROJECT_ORPHAN, PROJECT_INDEX_MD]) {
    insert.run(r.id, r.name, r.path);
  }
}

function getProjectPath(db: Database.Database, id: string): string | undefined {
  const row = db
    .prepare("SELECT path FROM para_projects WHERE id = ?")
    .get(id) as { path: string } | undefined;
  return row?.path;
}

function getProjectRow(
  db: Database.Database,
  id: string,
): Record<string, unknown> | undefined {
  return db.prepare("SELECT * FROM para_projects WHERE id = ?").get(id) as
    | Record<string, unknown>
    | undefined;
}

function getVersionStamp(db: Database.Database): number | undefined {
  const row = db
    .prepare("SELECT version FROM schema_migrations WHERE version = 54")
    .get() as { version: number } | undefined;
  return row?.version;
}

// =============================================================================
// Test Suite
// =============================================================================

describe("Migration 0054: PARA entity path FILE -> DIR (CHAINED)", () => {
  let db: Database.Database;
  let adapter: IDatabase;

  beforeEach(() => {
    db = new Database(":memory:");
    db.pragma("foreign_keys = ON");
    createBaselineSchema(db);
    adapter = makeAdapter(db);
  });

  // ---------------------------------------------------------------------------
  // UP: every row's path becomes its dir
  // ---------------------------------------------------------------------------

  it("MIG-0054-001: up re-values a legacy FILE path (<dir>/_meta.yaml) to its dir", async () => {
    seedProjects(db);
    expect(getProjectPath(db, PROJECT_LEGACY.id)).toBe(PROJECT_LEGACY.path);

    await applyMigration0054(adapter);

    expect(getProjectPath(db, PROJECT_LEGACY.id)).toBe(
      `${VAULT}/Projects/legacy-proj`,
    );
  });

  it("MIG-0054-002: up leaves an already-DIR path unchanged", async () => {
    seedProjects(db);

    await applyMigration0054(adapter);

    expect(getProjectPath(db, PROJECT_DIR.id)).toBe(PROJECT_DIR.path);
  });

  it("MIG-0054-003: up re-values an ORPHAN FILE path (no filesystem check)", async () => {
    seedProjects(db);

    await applyMigration0054(adapter);

    // Filesystem never consulted -> orphan is re-valued like any other FILE row.
    expect(getProjectPath(db, PROJECT_ORPHAN.id)).toBe(
      `${VAULT}/Projects/orphan-proj`,
    );
  });

  it("MIG-0054-004: up re-values a future index.md FILE path to its dir", async () => {
    seedProjects(db);

    await applyMigration0054(adapter);

    expect(getProjectPath(db, PROJECT_INDEX_MD.id)).toBe(
      `${VAULT}/Projects/indexmd-proj`,
    );
  });

  it("MIG-0054-005: up touches ONLY the path column — id and every other column byte-identical", async () => {
    seedProjects(db);
    const before = getProjectRow(db, PROJECT_LEGACY.id)!;

    await applyMigration0054(adapter);

    const after = getProjectRow(db, PROJECT_LEGACY.id)!;
    // id never changes (zero id corruption)
    expect(after.id).toBe(before.id);
    // every non-path column unchanged
    expect(after.name).toBe(before.name);
    expect(after.status).toBe(before.status);
    expect(after.priority).toBe(before.priority);
    expect(after.created_at).toBe(before.created_at);
    expect(after.updated_at).toBe(before.updated_at);
    // only path changed
    expect(after.path).not.toBe(before.path);
    expect(after.path).toBe(`${VAULT}/Projects/legacy-proj`);
  });

  it("MIG-0054-006: up stamps schema_migrations with version 54", async () => {
    seedProjects(db);
    expect(getVersionStamp(db)).toBeUndefined();

    await applyMigration0054(adapter);

    expect(getVersionStamp(db)).toBe(54);
  });

  // ---------------------------------------------------------------------------
  // UP: applies across ALL THREE migrated tables; EXCLUDED tables untouched
  // ---------------------------------------------------------------------------

  it("MIG-0054-007: up re-values para_areas and para_resources too", async () => {
    db.prepare(
      `INSERT INTO para_areas (id, name, status, path, created_at, updated_at)
       VALUES ('area_legacy', 'Area', 'active', ?, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
    ).run(`${VAULT}/Areas/health/_meta.yaml`);
    db.prepare(
      `INSERT INTO para_resources (id, name, status, path, created_at, updated_at)
       VALUES ('res_legacy', 'Resource', 'active', ?, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
    ).run(`${VAULT}/Resources/recipes/_meta.yaml`);

    await applyMigration0054(adapter);

    const area = db
      .prepare("SELECT path FROM para_areas WHERE id = 'area_legacy'")
      .get() as { path: string };
    const res = db
      .prepare("SELECT path FROM para_resources WHERE id = 'res_legacy'")
      .get() as { path: string };
    expect(area.path).toBe(`${VAULT}/Areas/health`);
    expect(res.path).toBe(`${VAULT}/Resources/recipes`);
  });

  it("MIG-0054-008: up does NOT touch para_contacts or para_inbox_items (individual-file paths, not bundles)", async () => {
    // A contact's path IS the file (firstname-lastname.yaml). Stripping it would corrupt.
    const contactPath = `${VAULT}/Resources/contacts/jane-doe.yaml`;
    const inboxPath = `${VAULT}/Inbox/2026-01-01-note.md`;
    db.prepare(
      `INSERT INTO para_contacts (id, name, type, path, created_at, updated_at)
       VALUES ('cont_jane', 'Jane', 'person', ?, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
    ).run(contactPath);
    db.prepare(
      `INSERT INTO para_inbox_items (id, type, path, created_at, updated_at)
       VALUES ('inbox_1', 'note', ?, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
    ).run(inboxPath);

    await applyMigration0054(adapter);

    const contact = db
      .prepare("SELECT path FROM para_contacts WHERE id = 'cont_jane'")
      .get() as { path: string };
    const inbox = db
      .prepare("SELECT path FROM para_inbox_items WHERE id = 'inbox_1'")
      .get() as { path: string };
    expect(contact.path).toBe(contactPath);
    expect(inbox.path).toBe(inboxPath);
  });

  // ---------------------------------------------------------------------------
  // IDEMPOTENCY: running UP twice == once
  // ---------------------------------------------------------------------------

  it("MIG-0054-009: up is IDEMPOTENT (running twice == once)", async () => {
    seedProjects(db);

    await applyMigration0054(adapter);
    const afterFirst = {
      legacy: getProjectPath(db, PROJECT_LEGACY.id),
      dir: getProjectPath(db, PROJECT_DIR.id),
      orphan: getProjectPath(db, PROJECT_ORPHAN.id),
      indexMd: getProjectPath(db, PROJECT_INDEX_MD.id),
    };

    await applyMigration0054(adapter);
    const afterSecond = {
      legacy: getProjectPath(db, PROJECT_LEGACY.id),
      dir: getProjectPath(db, PROJECT_DIR.id),
      orphan: getProjectPath(db, PROJECT_ORPHAN.id),
      indexMd: getProjectPath(db, PROJECT_INDEX_MD.id),
    };

    expect(afterSecond).toEqual(afterFirst);
    // Concrete values: all four are dirs after either run.
    expect(afterSecond.legacy).toBe(`${VAULT}/Projects/legacy-proj`);
    expect(afterSecond.dir).toBe(`${VAULT}/Projects/dir-proj`);
    expect(afterSecond.orphan).toBe(`${VAULT}/Projects/orphan-proj`);
    expect(afterSecond.indexMd).toBe(`${VAULT}/Projects/indexmd-proj`);
    // Stamp not duplicated.
    const count = db
      .prepare("SELECT COUNT(*) AS c FROM schema_migrations WHERE version = 54")
      .get() as { c: number };
    expect(count.c).toBe(1);
  });

  // ---------------------------------------------------------------------------
  // ROUND-TRIP: DOWN after UP restores the original rows; zero id corruption
  // ---------------------------------------------------------------------------

  it("MIG-0054-010: DOWN after UP restores the original FILE rows (round-trip), dir-rows untouched", async () => {
    seedProjects(db);
    const originals = {
      legacy: getProjectPath(db, PROJECT_LEGACY.id),
      dir: getProjectPath(db, PROJECT_DIR.id),
      orphan: getProjectPath(db, PROJECT_ORPHAN.id),
    };

    await applyMigration0054(adapter);
    // DOWN is the .sql artifact (the runner fn is UP-only, matching every other
    // applyMigrationNNNN). Round-trip is defined by the up/down .sql pair.
    applyDownSql(db);

    // Legacy + orphan FILE rows restored to <dir>/_meta.yaml.
    expect(getProjectPath(db, PROJECT_LEGACY.id)).toBe(originals.legacy);
    expect(getProjectPath(db, PROJECT_ORPHAN.id)).toBe(originals.orphan);
    // Dir-row: it was already a dir before UP (UP no-op), so DOWN must NOT
    // append /_meta.yaml. The realistic legacy case is that all rows needing
    // restoration were _meta.yaml; a dir-row that pre-existed UP is left as-is.
    // (Round-trip fidelity is asserted for the FILE rows; the dir-row equality
    // below documents that DOWN does not corrupt an already-dir path it didn't
    // create — see the index.md caveat in the .sql header.)
    expect(getProjectPath(db, PROJECT_DIR.id)).toBe(originals.dir);
  });

  it("MIG-0054-011: round-trip preserves id and all columns (zero id corruption throughout)", async () => {
    seedProjects(db);
    const before = getProjectRow(db, PROJECT_LEGACY.id)!;

    await applyMigration0054(adapter);
    applyDownSql(db);

    const after = getProjectRow(db, PROJECT_LEGACY.id)!;
    expect(after).toEqual(before);
  });

  it("MIG-0054-012: DOWN removes the version-54 stamp", async () => {
    seedProjects(db);
    await applyMigration0054(adapter);
    expect(getVersionStamp(db)).toBe(54);

    applyDownSql(db);

    expect(getVersionStamp(db)).toBeUndefined();
  });

  // ---------------------------------------------------------------------------
  // .sql artifact pair — the UP .sql must match the runner fn's transform.
  // ---------------------------------------------------------------------------

  it("MIG-0054-013: the UP .sql artifact produces the SAME re-value as the runner fn", async () => {
    seedProjects(db);
    // Apply via the .sql artifact instead of the runner fn.
    applyUpSql(db);

    expect(getProjectPath(db, PROJECT_LEGACY.id)).toBe(
      `${VAULT}/Projects/legacy-proj`,
    );
    expect(getProjectPath(db, PROJECT_DIR.id)).toBe(PROJECT_DIR.path);
    expect(getProjectPath(db, PROJECT_ORPHAN.id)).toBe(
      `${VAULT}/Projects/orphan-proj`,
    );
    expect(getProjectPath(db, PROJECT_INDEX_MD.id)).toBe(
      `${VAULT}/Projects/indexmd-proj`,
    );
    expect(getVersionStamp(db)).toBe(54);
  });
});

// ---------------------------------------------------------------------------
// .sql artifact helpers (mirror the other migration specs)
// ---------------------------------------------------------------------------

import { readFileSync } from "fs";
import { join } from "path";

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

function applyUpSql(db: Database.Database): void {
  applySqlFile(db, "src/db/migrations/0054_para_path_file_to_dir_up.sql");
}

function applyDownSql(db: Database.Database): void {
  applySqlFile(db, "src/db/migrations/0054_para_path_file_to_dir_down.sql");
}
