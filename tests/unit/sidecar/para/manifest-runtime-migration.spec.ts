/**
 * Phase-1 "1e" — manifest runtime migration (`_meta.yaml` -> `index.md`).
 *
 * Unit coverage for src-tauri/sidecar/para/manifest-runtime-migration.mjs.
 * Mirrors the 0054 round-trip test's engine choice (better-sqlite3, injected)
 * and uses mkdtempSync temp vault dirs (Tier-4 temp convention; afterEach rm).
 *
 * SAFETY: every test injects an in-memory DB + a temp vault root. The module is
 * NEVER given the real ~/Orion vault or a real profile DB; it has no top-level
 * side effects, so merely importing it touches nothing.
 *
 * Test ID Convention: MIG-1E-{SEQ}
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Database from "better-sqlite3";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  rmSync,
} from "fs";
import { join } from "path";
import { tmpdir } from "os";

import {
  runManifestMigration,
  stripManifestSuffix,
  deepEqual,
} from "../../../../src-tauri/sidecar/para/manifest-runtime-migration.mjs";
import { readManifest } from "../../../../src-tauri/sidecar/para/manifest-frontmatter.mjs";

const CATEGORY = {
  para_projects: "Projects",
  para_areas: "Areas",
  para_resources: "Resources",
} as const;

const ENV_KEYS = [
  "ORION_PARA_MANIFEST_MIGRATION_DISABLED",
  "ORION_PARA_MANIFEST_MIGRATION_DRY_RUN",
] as const;

function makeDb(): Database.Database {
  const db = new Database(":memory:");
  for (const table of Object.keys(CATEGORY)) {
    db.exec(`CREATE TABLE ${table} (id TEXT PRIMARY KEY, path TEXT)`);
  }
  return db;
}

/**
 * Create an on-disk entity bundle + its DB row.
 * @returns the absolute entity dir.
 */
function seedEntity(
  db: Database.Database,
  vaultRoot: string,
  opts: {
    table: keyof typeof CATEGORY;
    slug: string;
    id: string;
    rawMeta?: string; // _meta.yaml bytes; omit for an orphan / index-only entity
    indexMd?: string; // pre-existing index.md (idempotency cases)
    pathStyle?: "file" | "dir"; // legacy FILE path vs post-0054 DIR path
  },
): string {
  const entityDir = join(vaultRoot, CATEGORY[opts.table], opts.slug);
  mkdirSync(entityDir, { recursive: true });
  if (opts.rawMeta !== undefined) {
    writeFileSync(join(entityDir, "_meta.yaml"), opts.rawMeta, "utf8");
  }
  if (opts.indexMd !== undefined) {
    writeFileSync(join(entityDir, "index.md"), opts.indexMd, "utf8");
  }
  const style = opts.pathStyle ?? "file";
  const path = style === "file" ? join(entityDir, "_meta.yaml") : entityDir;
  db.prepare(`INSERT INTO ${opts.table} (id, path) VALUES (?, ?)`).run(
    opts.id,
    path,
  );
  return entityDir;
}

const REALISTIC_META = `id: proj_abc123
type: project
name: "Acme: Q3 Launch"
slug: acme-q3-launch
status: active
description: |
  Multi-line description
  with a second line — café ☕ rocket 🚀
tags:
  - launch
  - q3
nested:
  owner: sid
  priority: high
  count: 3
`;

describe("manifest-runtime-migration (1e)", () => {
  let vaultRoot: string;
  let db: Database.Database;
  let savedEnv: Record<string, string | undefined>;

  beforeEach(() => {
    vaultRoot = mkdtempSync(join(tmpdir(), "orion-test-paramig-"));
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

  // MIG-1E-001 — FILE-path legacy row migrates to index.md (byte-faithful).
  it("migrates a legacy FILE-path _meta.yaml to index.md, archives the original", async () => {
    const raw = "id: p1\ntype: project\nname: Alpha\nstatus: active\n";
    const dir = seedEntity(db, vaultRoot, {
      table: "para_projects",
      slug: "alpha",
      id: "p1",
      rawMeta: raw,
      pathStyle: "file",
    });

    const res = await runManifestMigration(vaultRoot, { db });

    expect(res.reason).toBe("migrated");
    expect(res.migrated).toBe(1);
    expect(res.failed).toHaveLength(0);

    // index.md = verbatim fence wrap.
    const indexPath = join(dir, "index.md");
    expect(existsSync(indexPath)).toBe(true);
    expect(readFileSync(indexPath, "utf8")).toBe(`---\n${raw.replace(/\s+$/, "")}\n---\n`);

    // original removed from the bundle, present in the archive (reversible).
    expect(existsSync(join(dir, "_meta.yaml"))).toBe(false);
    const archived = join(
      res.archiveDir!,
      "para_projects",
      "p1",
      "_meta.yaml",
    );
    expect(existsSync(archived)).toBe(true);
    expect(readFileSync(archived, "utf8")).toBe(raw); // byte-identical pre-image

    // marker written; id resolves identically through the both-format reader.
    expect(existsSync(res.markerPath!)).toBe(true);
    expect(readManifest(readFileSync(indexPath, "utf8")).data?.id).toBe("p1");
  });

  // MIG-1E-002 — post-0054 DIR-path row migrates identically.
  it("migrates a post-0054 DIR-path row", async () => {
    const raw = "id: a1\ntype: area\nname: Health\n";
    const dir = seedEntity(db, vaultRoot, {
      table: "para_areas",
      slug: "health",
      id: "a1",
      rawMeta: raw,
      pathStyle: "dir",
    });

    const res = await runManifestMigration(vaultRoot, { db });

    expect(res.reason).toBe("migrated");
    expect(res.migrated).toBe(1);
    expect(readFileSync(join(dir, "index.md"), "utf8")).toBe(
      `---\n${raw.replace(/\s+$/, "")}\n---\n`,
    );
  });

  // MIG-1E-003 — realistic nested/array/unicode/colon manifest round-trips faithfully.
  it("migrates a realistic nested/array/unicode/colon manifest byte-faithfully", async () => {
    const dir = seedEntity(db, vaultRoot, {
      table: "para_projects",
      slug: "acme-q3-launch",
      id: "proj_abc123",
      rawMeta: REALISTIC_META,
      pathStyle: "file",
    });

    const res = await runManifestMigration(vaultRoot, { db });

    expect(res.reason).toBe("migrated");
    expect(res.failed).toHaveLength(0);

    const indexContent = readFileSync(join(dir, "index.md"), "utf8");
    expect(indexContent).toBe(`---\n${REALISTIC_META.replace(/\s+$/, "")}\n---\n`);

    // the ★ round-trip property the migration asserts internally.
    const data = readManifest(indexContent).data;
    expect(data).toEqual({
      id: "proj_abc123",
      type: "project",
      name: "Acme: Q3 Launch",
      slug: "acme-q3-launch",
      status: "active",
      description: "Multi-line description\nwith a second line — café ☕ rocket 🚀\n",
      tags: ["launch", "q3"],
      nested: { owner: "sid", priority: "high", count: 3 },
    });
  });

  // MIG-1E-004 — fail-closed on a fence-ambiguous / multi-document _meta.yaml.
  // A bare column-0 `---` line makes the file multi-document YAML; parseYaml
  // throws, so the entity lands in failed[], the ORIGINAL IS UNTOUCHED, no
  // index.md is written, and the completion marker is NOT written.
  it("fails closed on a fence-ambiguous manifest, leaving the original untouched", async () => {
    const raw = "id: bad\ntype: project\nname: Bad\n---\nrogue: second-document\n";
    const dir = seedEntity(db, vaultRoot, {
      table: "para_projects",
      slug: "bad",
      id: "bad",
      rawMeta: raw,
      pathStyle: "file",
    });

    const res = await runManifestMigration(vaultRoot, { db });

    expect(res.reason).toBe("partial");
    expect(res.migrated).toBe(0);
    expect(res.failed).toHaveLength(1);
    expect(res.failed[0].id).toBe("bad");

    // original untouched, no index.md, no marker → a corrected re-run retries.
    expect(readFileSync(join(dir, "_meta.yaml"), "utf8")).toBe(raw);
    expect(existsSync(join(dir, "index.md"))).toBe(false);
    expect(existsSync(res.markerPath!)).toBe(false);
  });

  // MIG-1E-005 — orphan row (no manifest on disk) is reported, not migrated.
  it("reports an orphan row (manifest gone) without writing anything", async () => {
    // entity dir exists but has neither _meta.yaml nor index.md.
    seedEntity(db, vaultRoot, {
      table: "para_resources",
      slug: "ghost",
      id: "r-ghost",
      pathStyle: "dir",
    });

    const res = await runManifestMigration(vaultRoot, { db });

    expect(res.migrated).toBe(0);
    expect(res.orphans).toHaveLength(1);
    expect(res.orphans[0]).toMatchObject({ table: "para_resources", id: "r-ghost" });
  });

  // MIG-1E-006 — already on index.md is a no-op skip; second run is marker-gated.
  it("skips an entity already on index.md and is idempotent across runs", async () => {
    const dir = seedEntity(db, vaultRoot, {
      table: "para_projects",
      slug: "done",
      id: "p-done",
      indexMd: "---\nid: p-done\ntype: project\nname: Done\n---\nbody\n",
      pathStyle: "dir",
    });

    const res1 = await runManifestMigration(vaultRoot, { db });
    expect(res1.migrated).toBe(0);
    expect(res1.skipped).toBe(1);
    // index.md untouched.
    expect(readFileSync(join(dir, "index.md"), "utf8")).toContain("id: p-done");

    // Second run short-circuits on the marker.
    const res2 = await runManifestMigration(vaultRoot, { db });
    expect(res2.reason).toBe("marker_present");
  });

  // MIG-1E-007 — straggler _meta.yaml beside an existing index.md is cleaned up.
  it("archives a straggler _meta.yaml when index.md already exists", async () => {
    const dir = seedEntity(db, vaultRoot, {
      table: "para_projects",
      slug: "partial",
      id: "p-partial",
      rawMeta: "id: p-partial\ntype: project\nname: Partial\n",
      indexMd: "---\nid: p-partial\ntype: project\nname: Partial\n---\n",
      pathStyle: "dir",
    });

    const res = await runManifestMigration(vaultRoot, { db });

    expect(res.reason).toBe("migrated");
    expect(existsSync(join(dir, "_meta.yaml"))).toBe(false); // straggler removed
    expect(existsSync(join(dir, "index.md"))).toBe(true); // index.md preserved
  });

  // MIG-1E-008 — dry-run writes nothing.
  it("dry-run prints the plan and writes nothing", async () => {
    const raw = "id: d1\ntype: project\nname: DryRun\n";
    const dir = seedEntity(db, vaultRoot, {
      table: "para_projects",
      slug: "dry",
      id: "d1",
      rawMeta: raw,
      pathStyle: "file",
    });

    const res = await runManifestMigration(vaultRoot, { db, dryRun: true });

    expect(res.reason).toBe("dry_run");
    expect(existsSync(join(dir, "index.md"))).toBe(false);
    expect(readFileSync(join(dir, "_meta.yaml"), "utf8")).toBe(raw); // untouched
    expect(existsSync(res.markerPath!)).toBe(false); // no marker on a dry-run
  });

  // MIG-1E-009 — disabled escape hatch.
  it("does nothing when ORION_PARA_MANIFEST_MIGRATION_DISABLED=1", async () => {
    process.env.ORION_PARA_MANIFEST_MIGRATION_DISABLED = "1";
    const dir = seedEntity(db, vaultRoot, {
      table: "para_projects",
      slug: "off",
      id: "p-off",
      rawMeta: "id: p-off\ntype: project\nname: Off\n",
      pathStyle: "file",
    });

    const res = await runManifestMigration(vaultRoot, { db });

    expect(res.reason).toBe("disabled");
    expect(existsSync(join(dir, "index.md"))).toBe(false);
  });

  // MIG-1E-010 — no vault root.
  it("returns no_vault for a missing vault root", async () => {
    const res = await runManifestMigration(join(vaultRoot, "does-not-exist"), {
      db,
    });
    expect(res.reason).toBe("no_vault");
  });

  // MIG-1E-011 — mixed batch: migrate + orphan + already-index in one pass.
  it("handles a mixed batch (migrate + orphan + already-index) correctly", async () => {
    seedEntity(db, vaultRoot, {
      table: "para_projects",
      slug: "m1",
      id: "m1",
      rawMeta: "id: m1\ntype: project\nname: M1\n",
      pathStyle: "file",
    });
    seedEntity(db, vaultRoot, {
      table: "para_areas",
      slug: "orph",
      id: "orph",
      pathStyle: "dir",
    });
    seedEntity(db, vaultRoot, {
      table: "para_resources",
      slug: "idx",
      id: "idx",
      indexMd: "---\nid: idx\ntype: resource\nname: Idx\n---\n",
      pathStyle: "dir",
    });

    const res = await runManifestMigration(vaultRoot, { db });

    expect(res.migrated).toBe(1);
    expect(res.skipped).toBe(1);
    expect(res.orphans).toHaveLength(1);
    expect(res.failed).toHaveLength(0);
    expect(res.reason).toBe("migrated");
  });
});

describe("stripManifestSuffix", () => {
  it("strips POSIX _meta.yaml / index.md suffixes", () => {
    expect(stripManifestSuffix("/v/Projects/a/_meta.yaml")).toBe("/v/Projects/a");
    expect(stripManifestSuffix("/v/Projects/a/index.md")).toBe("/v/Projects/a");
  });
  it("strips Windows-separator suffixes", () => {
    expect(stripManifestSuffix("C:\\v\\Projects\\a\\_meta.yaml")).toBe(
      "C:\\v\\Projects\\a",
    );
    expect(stripManifestSuffix("C:\\v\\Projects\\a\\index.md")).toBe(
      "C:\\v\\Projects\\a",
    );
  });
  it("is idempotent on a directory path", () => {
    expect(stripManifestSuffix("/v/Projects/a")).toBe("/v/Projects/a");
  });
  it("handles empty / non-string input", () => {
    expect(stripManifestSuffix("")).toBe("");
    // @ts-expect-error — defensive runtime guard
    expect(stripManifestSuffix(undefined)).toBe(undefined);
  });
});

describe("deepEqual (round-trip verify primitive)", () => {
  it("is true for structurally equal objects regardless of key order", () => {
    expect(deepEqual({ a: 1, b: [1, 2], c: { d: 3 } }, { c: { d: 3 }, b: [1, 2], a: 1 })).toBe(
      true,
    );
  });
  it("is false when a field is lost (the corruption signal)", () => {
    expect(deepEqual({ a: 1, b: 2 }, { a: 1 })).toBe(false);
  });
  it("is false for array order differences", () => {
    expect(deepEqual([1, 2], [2, 1])).toBe(false);
  });
  it("treats NaN as equal to NaN", () => {
    expect(deepEqual(NaN, NaN)).toBe(true);
  });
});
