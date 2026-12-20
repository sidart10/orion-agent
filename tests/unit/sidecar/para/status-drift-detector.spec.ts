/**
 * READ-ONLY PARA status-drift detector.
 *
 * Unit coverage for src-tauri/sidecar/para/status-drift-detector.mjs.
 * Mirrors the 1e manifest-runtime-migration spec harness: an injected in-memory
 * better-sqlite3 DB + a mkdtempSync temp vault root (Tier-4 temp convention;
 * afterEach rm). The module is NEVER given the real ~/Orion vault or a real
 * profile DB; it has no top-level side effects, so merely importing it touches
 * nothing.
 *
 * The cornerstone proof is DRIFT-006: the detector writes NOTHING — the para_*
 * status rows are byte-identical before and after a run.
 *
 * Test ID Convention: DRIFT-{SEQ}
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Database from "better-sqlite3";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";

import { detectStatusDrift } from "../../../../src-tauri/sidecar/para/status-drift-detector.mjs";

const CATEGORY = {
  para_projects: "Projects",
  para_areas: "Areas",
  para_resources: "Resources",
} as const;

const ENV_KEYS = ["ORION_PARA_DRIFT_DETECT_DISABLED"] as const;

function makeDb(): Database.Database {
  const db = new Database(":memory:");
  for (const table of Object.keys(CATEGORY)) {
    db.exec(
      `CREATE TABLE ${table} (id TEXT PRIMARY KEY, name TEXT, status TEXT, path TEXT)`,
    );
  }
  return db;
}

/**
 * Seed an on-disk entity bundle + its DB row.
 *
 * @returns the absolute entity dir.
 */
function seedEntity(
  db: Database.Database,
  vaultRoot: string,
  opts: {
    table: keyof typeof CATEGORY;
    slug: string;
    id: string;
    name?: string;
    dbStatus: string; // status as stored in the DB row
    location?: "active" | "archive"; // where the dir lives on disk
    manifest?: string | null; // index.md contents; null = no manifest on disk; undefined = create dir but no manifest
    createDir?: boolean; // false => orphan (DB row but no dir)
    pathStyle?: "file" | "dir";
  },
): string {
  const categoryDir =
    opts.location === "archive" ? "Archive" : CATEGORY[opts.table];
  const entityDir = join(vaultRoot, categoryDir, opts.slug);

  const createDir = opts.createDir ?? true;
  if (createDir) {
    mkdirSync(entityDir, { recursive: true });
    if (opts.manifest) {
      writeFileSync(join(entityDir, "index.md"), opts.manifest, "utf8");
    }
  }

  const style = opts.pathStyle ?? "dir";
  const path = style === "file" ? join(entityDir, "index.md") : entityDir;
  db.prepare(
    `INSERT INTO ${opts.table} (id, name, status, path) VALUES (?, ?, ?, ?)`,
  ).run(opts.id, opts.name ?? opts.slug, opts.dbStatus, path);
  return entityDir;
}

/** Build a valid index.md (frontmatter fence + empty body) for a given status. */
function indexMd(id: string, status: string): string {
  return `---\nid: ${id}\nname: Test ${id}\nstatus: ${status}\n---\n`;
}

describe("status-drift-detector", () => {
  let vaultRoot: string;
  let db: Database.Database;
  let savedEnv: Record<string, string | undefined>;

  beforeEach(() => {
    vaultRoot = mkdtempSync(join(tmpdir(), "orion-test-drift-"));
    db = makeDb();
    savedEnv = {};
    for (const k of ENV_KEYS) {
      savedEnv[k] = process.env[k];
      delete process.env[k];
    }
  });

  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    try {
      db.close();
    } catch {
      /* ignore */
    }
    rmSync(vaultRoot, { recursive: true, force: true });
  });

  // DRIFT-001 — THE BUG: dir in Projects/, DB says archived -> drift reported.
  it("reports drift when an active-location dir is marked archived in the DB", async () => {
    seedEntity(db, vaultRoot, {
      table: "para_projects",
      slug: "regressed",
      id: "p1",
      dbStatus: "archived",
      location: "active",
      manifest: indexMd("p1", "active"),
    });

    const res = await detectStatusDrift(vaultRoot, { db });

    expect(res.reason).toBe("drift");
    expect(res.checked).toBe(1);
    expect(res.orphans).toHaveLength(0);
    expect(res.drifts).toHaveLength(1);
    expect(res.drifts[0]).toMatchObject({
      table: "para_projects",
      id: "p1",
      dbStatus: "archived",
      fsStatus: "active",
    });
  });

  // DRIFT-002 — dir in Archive/ + DB archived -> NO drift (consistent).
  it("reports no drift when an archive-location dir is archived in the DB", async () => {
    seedEntity(db, vaultRoot, {
      table: "para_projects",
      slug: "shelved",
      id: "p2",
      dbStatus: "archived",
      location: "archive",
      manifest: indexMd("p2", "archived"),
    });

    const res = await detectStatusDrift(vaultRoot, { db });

    expect(res.reason).toBe("clean");
    expect(res.checked).toBe(1);
    expect(res.drifts).toHaveLength(0);
    expect(res.orphans).toHaveLength(0);
  });

  // DRIFT-003 — active dir + manifest paused + DB paused -> NO drift (paused preserved).
  it("preserves paused: active dir with manifest paused and DB paused is clean", async () => {
    seedEntity(db, vaultRoot, {
      table: "para_projects",
      slug: "on-hold",
      id: "p3",
      dbStatus: "paused",
      location: "active",
      manifest: indexMd("p3", "paused"),
    });

    const res = await detectStatusDrift(vaultRoot, { db });

    expect(res.reason).toBe("clean");
    expect(res.checked).toBe(1);
    expect(res.drifts).toHaveLength(0);
  });

  // DRIFT-004 — orphan: DB row but the dir is gone -> reported as orphan, NOT drift.
  it("reports a missing dir as an orphan, never as drift", async () => {
    seedEntity(db, vaultRoot, {
      table: "para_areas",
      slug: "ghost",
      id: "a1",
      dbStatus: "active",
      location: "active",
      createDir: false, // no dir on disk -> orphan
    });

    const res = await detectStatusDrift(vaultRoot, { db });

    expect(res.reason).toBe("clean"); // no drift
    expect(res.checked).toBe(0); // orphan not counted as checked
    expect(res.drifts).toHaveLength(0);
    expect(res.orphans).toHaveLength(1);
    expect(res.orphans[0]).toMatchObject({ table: "para_areas", id: "a1" });
  });

  // DRIFT-005 — fully consistent vault across all three tables -> drifts: [].
  it("reports drifts: [] for a fully consistent vault", async () => {
    seedEntity(db, vaultRoot, {
      table: "para_projects",
      slug: "proj-ok",
      id: "p10",
      dbStatus: "active",
      location: "active",
      manifest: indexMd("p10", "active"),
    });
    seedEntity(db, vaultRoot, {
      table: "para_areas",
      slug: "area-ok",
      id: "a10",
      dbStatus: "archived",
      location: "archive",
      manifest: indexMd("a10", "archived"),
    });
    seedEntity(db, vaultRoot, {
      table: "para_resources",
      slug: "res-ok",
      id: "r10",
      dbStatus: "active",
      location: "active",
      manifest: indexMd("r10", "active"),
    });

    const res = await detectStatusDrift(vaultRoot, { db });

    expect(res.reason).toBe("clean");
    expect(res.checked).toBe(3);
    expect(res.drifts).toHaveLength(0);
    expect(res.orphans).toHaveLength(0);
  });

  // DRIFT-006 — READ-ONLY PROOF: para_* status rows are byte-identical after a run.
  it("writes NOTHING — para_* status rows are identical before and after", async () => {
    // Seed a mix including a drifting row (which a buggy detector might "fix").
    seedEntity(db, vaultRoot, {
      table: "para_projects",
      slug: "regressed",
      id: "p1",
      dbStatus: "archived", // drift vs active-location dir
      location: "active",
      manifest: indexMd("p1", "active"),
    });
    seedEntity(db, vaultRoot, {
      table: "para_areas",
      slug: "area-ok",
      id: "a1",
      dbStatus: "active",
      location: "active",
      manifest: indexMd("a1", "active"),
    });
    seedEntity(db, vaultRoot, {
      table: "para_resources",
      slug: "res-archived",
      id: "r1",
      dbStatus: "archived",
      location: "archive",
      manifest: indexMd("r1", "archived"),
    });

    const snapshot = () =>
      Object.keys(CATEGORY)
        .flatMap((table) =>
          (
            db
              .prepare(`SELECT id, status FROM ${table} ORDER BY id`)
              .all() as Array<{ id: string; status: string }>
          ).map((row) => `${table}:${row.id}=${row.status}`),
        )
        .sort();

    const before = snapshot();
    const res = await detectStatusDrift(vaultRoot, { db });
    const after = snapshot();

    // Detected the drift but changed no row.
    expect(res.drifts).toHaveLength(1);
    expect(after).toEqual(before);
  });

  // DRIFT-007 — escape hatch: ORION_PARA_DRIFT_DETECT_DISABLED=1 -> zero work.
  it("short-circuits with reason 'disabled' when the env flag is set", async () => {
    process.env.ORION_PARA_DRIFT_DETECT_DISABLED = "1";

    seedEntity(db, vaultRoot, {
      table: "para_projects",
      slug: "regressed",
      id: "p1",
      dbStatus: "archived",
      location: "active",
      manifest: indexMd("p1", "active"),
    });

    const res = await detectStatusDrift(vaultRoot, { db });

    expect(res.reason).toBe("disabled");
    expect(res.checked).toBe(0);
    expect(res.drifts).toHaveLength(0);
    expect(res.orphans).toHaveLength(0);
  });

  // DRIFT-008 — guard: nonexistent vault root -> reason 'no_vault'.
  it("returns reason 'no_vault' for a missing vault root", async () => {
    const res = await detectStatusDrift(join(vaultRoot, "does-not-exist"), {
      db,
    });

    expect(res.reason).toBe("no_vault");
    expect(res.checked).toBe(0);
    expect(res.drifts).toHaveLength(0);
  });

  // DRIFT-009 — active dir, no manifest on disk -> defaults to 'active' (location wins).
  it("defaults a manifest-less active-location dir to 'active'", async () => {
    seedEntity(db, vaultRoot, {
      table: "para_projects",
      slug: "no-manifest",
      id: "p4",
      dbStatus: "archived", // drift: dir is active-location, so fs=active
      location: "active",
      manifest: null, // dir exists, but no index.md / _meta.yaml
    });

    const res = await detectStatusDrift(vaultRoot, { db });

    expect(res.reason).toBe("drift");
    expect(res.drifts).toHaveLength(1);
    expect(res.drifts[0]).toMatchObject({
      dbStatus: "archived",
      fsStatus: "active",
    });
  });

  // DRIFT-010 — REGRESSION GUARD: legitimate non-archived DB statuses on an
  // active-location dir are NOT drift. 'completed'/'cancelled' (projects) and
  // 'dormant' (areas) coexist with a non-Archive folder; archived-ness agrees
  // (both not-archived), so the detector must stay silent. Previously the naive
  // dbStatus!=fsStatus check false-flagged every one of these.
  it("does not flag completed/cancelled/dormant active-location entities as drift", async () => {
    seedEntity(db, vaultRoot, {
      table: "para_projects",
      slug: "shipped",
      id: "p20",
      dbStatus: "completed",
      location: "active",
      manifest: indexMd("p20", "active"),
    });
    seedEntity(db, vaultRoot, {
      table: "para_projects",
      slug: "scrapped",
      id: "p21",
      dbStatus: "cancelled",
      location: "active",
      manifest: indexMd("p21", "active"),
    });
    seedEntity(db, vaultRoot, {
      table: "para_areas",
      slug: "resting",
      id: "a20",
      dbStatus: "dormant",
      location: "active",
      manifest: indexMd("a20", "active"),
    });

    const res = await detectStatusDrift(vaultRoot, { db });

    expect(res.reason).toBe("clean");
    expect(res.checked).toBe(3);
    expect(res.drifts).toHaveLength(0);
    expect(res.orphans).toHaveLength(0);
  });

  // DRIFT-011 — INVERSE archived-ness mismatch: DB 'active' but the dir lives
  // under Archive/ -> drift. The XOR fires in both directions.
  it("reports drift when an archive-location dir is still active in the DB", async () => {
    seedEntity(db, vaultRoot, {
      table: "para_projects",
      slug: "stranded",
      id: "p22",
      dbStatus: "active",
      location: "archive",
      manifest: indexMd("p22", "archived"),
    });

    const res = await detectStatusDrift(vaultRoot, { db });

    expect(res.reason).toBe("drift");
    expect(res.checked).toBe(1);
    expect(res.drifts).toHaveLength(1);
    expect(res.drifts[0]).toMatchObject({
      table: "para_projects",
      id: "p22",
      dbStatus: "active",
      fsStatus: "archived",
    });
    expect(res.orphans).toHaveLength(0);
  });
});
