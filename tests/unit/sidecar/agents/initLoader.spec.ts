/**
 * agents/initLoader.mjs — unit tests for the in-process folder-aware reconcile.
 *
 * WFS-agent-folder-unification IMPL-005.
 *
 * Locked invariants under test:
 *   D4  vault overrides bundle by slug (resolveAgentLayered handles the merge)
 *   D7  DB is a derived index — INSERT OR REPLACE per slug, no preservation
 *       of user-edited columns; DELETE for slugs no longer on disk
 *   transactional: a partial failure rolls back to the prior state
 *   source_path stores the FOLDER path, not AGENTS.md
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "module";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
} from "fs";
import { join } from "path";
import { tmpdir } from "os";

const require_ = createRequire(import.meta.url);

import {
  initLoader,
  workspaceToDbRow,
} from "../../../../src-tauri/sidecar/agents/initLoader.mjs";

// ---------------------------------------------------------------------------
// Fixture helpers
// ---------------------------------------------------------------------------

function makeFolderAgent(
  baseDir: string,
  slug: string,
  config: Record<string, unknown>,
  agentsBody = "Body"
): string {
  const dir = join(baseDir, slug);
  mkdirSync(dir, { recursive: true });
  const yaml = Object.entries(config)
    .map(([k, v]) => {
      if (typeof v === "string") return `${k}: "${v}"`;
      if (Array.isArray(v))
        return `${k}: [${v.map((x) => `"${x}"`).join(", ")}]`;
      return `${k}: ${v}`;
    })
    .join("\n");
  writeFileSync(join(dir, "config.yaml"), yaml + "\n", "utf-8");
  writeFileSync(join(dir, "AGENTS.md"), agentsBody + "\n", "utf-8");
  return dir;
}

function setupTempDb(tmpRoot: string): { dbPath: string; close: () => void } {
  // Use Node's built-in node:sqlite (matches initLoader.mjs runtime).
  const { DatabaseSync } = require_("node:sqlite");
  const dbPath = join(tmpRoot, "test.db");
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE agents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      avatar_emoji TEXT,
      source_path TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'claude_sdk',
      model TEXT,
      custom_env TEXT,
      custom_args TEXT,
      mcp_config TEXT,
      visibility TEXT NOT NULL DEFAULT 'both',
      max_concurrent_runs INTEGER NOT NULL DEFAULT 1,
      is_archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  db.close();
  return {
    dbPath,
    close: () => {
      /* per-call close — initLoader opens its own handle */
    },
  };
}

function readAgents(dbPath: string): Array<{
  id: string;
  slug: string;
  name: string;
  description: string;
  avatar_emoji: string | null;
  source_path: string;
  provider: string;
  model: string | null;
}> {
  const { DatabaseSync } = require_("node:sqlite");
  const db = new DatabaseSync(dbPath);
  const rows = db.prepare("SELECT * FROM agents ORDER BY slug").all();
  db.close();
  return rows;
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe("agents/initLoader", () => {
  let tmpRoot: string;
  let builtinDir: string;
  let vaultDir: string;
  let dbPath: string;

  beforeEach(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), "orion-test-init-loader-"));
    builtinDir = join(tmpRoot, "prompts", "agents");
    vaultDir = join(tmpRoot, "vault", "agents");
    mkdirSync(builtinDir, { recursive: true });
    mkdirSync(vaultDir, { recursive: true });
    const ctx = setupTempDb(tmpRoot);
    dbPath = ctx.dbPath;
  });

  afterEach(() => {
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  // -------------------------------------------------------------------------
  // INIT-001: workspaceToDbRow maps cleanly
  // -------------------------------------------------------------------------

  it("INIT-001: workspaceToDbRow yields id=agent_<slug>, source_path=folder", () => {
    makeFolderAgent(builtinDir, "alpha", {
      name: "Alpha",
      description: "First agent",
      provider: "pi",
      model: "google/gemini-2.5-flash",
    });
    const folderPath = join(builtinDir, "alpha");
    const row = workspaceToDbRow({
      slug: "alpha",
      dir: folderPath,
      sourceLayer: "builtin",
      config: {
        name: "Alpha",
        description: "First agent",
        avatarEmoji: null,
        provider: "pi",
        model: "google/gemini-2.5-flash",
        tools: null,
        color: null,
        thinking: null,
        fallbackModels: null,
        output: null,
        defaultReads: null,
        defaultProgress: null,
        maxSubagentDepth: null,
      },
      agents: "body",
      soul: null,
      memory: null,
    });
    expect(row.id).toBe("agent_alpha");
    expect(row.slug).toBe("alpha");
    expect(row.sourcePath).toBe(folderPath);
    expect(row.provider).toBe("pi");
    expect(row.model).toBe("google/gemini-2.5-flash");
  });

  // -------------------------------------------------------------------------
  // INIT-095 (P3-c): plugin agents register in the DB index via pluginDir
  // -------------------------------------------------------------------------

  it("INIT-095: plugin agents (pluginDir) register in the DB index with visibility subagent", () => {
    makeFolderAgent(builtinDir, "alpha", { name: "Alpha", description: "first" });
    // The reconcile-materialized plugin staging dir, scanned as the 3rd layer.
    const pluginDir = join(tmpRoot, "plugin-agents-staging");
    mkdirSync(pluginDir, { recursive: true });
    makeFolderAgent(pluginDir, "acme__researcher", {
      name: "acme__researcher",
      description: "[Researcher] Plugin agent.",
      visibility: "subagent",
    });

    const result = initLoader({ dbPath, builtinDir, pluginDir, vaultDir });
    expect(result.scanned).toBe(2);
    expect(result.inserted).toBe(2);

    const rows = readAgents(dbPath);
    const plugin = rows.find((r) => r.slug === "acme__researcher");
    expect(plugin).toBeDefined();
    expect(plugin!.id).toBe("agent_acme__researcher");

    // D6: the explicit `subagent` visibility carries through the derived index.
    const { DatabaseSync } = require_("node:sqlite");
    const db = new DatabaseSync(dbPath);
    const vis = db
      .prepare("SELECT visibility FROM agents WHERE slug = ?")
      .get("acme__researcher") as { visibility: string };
    db.close();
    expect(vis.visibility).toBe("subagent");
  });

  // -------------------------------------------------------------------------
  // INIT-010: built-in only — inserts every workspace
  // -------------------------------------------------------------------------

  it("INIT-010: scans built-in only and inserts every valid workspace", () => {
    makeFolderAgent(builtinDir, "alpha", {
      name: "Alpha",
      description: "first",
    });
    makeFolderAgent(builtinDir, "beta", {
      name: "Beta",
      description: "second",
    });

    const result = initLoader({ dbPath, builtinDir, vaultDir: null });
    expect(result.dbAvailable).toBe(true);
    expect(result.scanned).toBe(2);
    expect(result.inserted).toBe(2);
    expect(result.replaced).toBe(0);
    expect(result.deleted).toBe(0);
    expect(result.total).toBe(2);

    const rows = readAgents(dbPath);
    expect(rows.map((r) => r.slug)).toEqual(["alpha", "beta"]);
    expect(rows[0].source_path).toBe(join(builtinDir, "alpha"));
  });

  // -------------------------------------------------------------------------
  // INIT-011: idempotent — re-run with same fs leaves DB stable
  // -------------------------------------------------------------------------

  it("INIT-011: re-running with unchanged filesystem is idempotent", () => {
    makeFolderAgent(builtinDir, "alpha", {
      name: "Alpha",
      description: "first",
    });
    initLoader({ dbPath, builtinDir, vaultDir: null });
    const before = readAgents(dbPath);
    const second = initLoader({ dbPath, builtinDir, vaultDir: null });
    const after = readAgents(dbPath);

    expect(second.inserted).toBe(0);
    // Replace counter increments because rows already exist; that's expected
    // under D7 — we INSERT OR REPLACE every scanned slug each run.
    expect(second.replaced).toBe(1);
    expect(second.deleted).toBe(0);
    expect(after.length).toBe(before.length);
    expect(after.map((r) => r.slug)).toEqual(before.map((r) => r.slug));
  });

  // -------------------------------------------------------------------------
  // INIT-020: vault overrides built-in by slug (D4)
  // -------------------------------------------------------------------------

  it("INIT-020: vault entry overrides built-in for the same slug (D4)", () => {
    makeFolderAgent(builtinDir, "alpha", {
      name: "Alpha (built-in)",
      description: "from bundle",
      provider: "claude_sdk",
    });
    makeFolderAgent(vaultDir, "alpha", {
      name: "Alpha (vault)",
      description: "user override",
      provider: "pi",
      model: "google/gemini-2.5-flash",
    });

    const result = initLoader({ dbPath, builtinDir, vaultDir });
    expect(result.scanned).toBe(1); // single slug, vault wins
    expect(result.inserted).toBe(1);

    const rows = readAgents(dbPath);
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe("Alpha (vault)");
    expect(rows[0].provider).toBe("pi");
    expect(rows[0].source_path).toBe(join(vaultDir, "alpha"));
  });

  // -------------------------------------------------------------------------
  // INIT-021: built-in + unique vault entries combine
  // -------------------------------------------------------------------------

  it("INIT-021: built-in and vault unique slugs combine", () => {
    makeFolderAgent(builtinDir, "alpha", {
      name: "Alpha",
      description: "built-in",
    });
    makeFolderAgent(vaultDir, "user-helper", {
      name: "User Helper",
      description: "user",
    });

    const result = initLoader({ dbPath, builtinDir, vaultDir });
    expect(result.scanned).toBe(2);
    expect(result.inserted).toBe(2);

    const rows = readAgents(dbPath);
    expect(rows.map((r) => r.slug).sort()).toEqual(["alpha", "user-helper"]);
  });

  // -------------------------------------------------------------------------
  // INIT-030: D7 — INSERT OR REPLACE overwrites user-edited DB columns
  // -------------------------------------------------------------------------

  it("INIT-030: D7 — re-run replaces config-yaml fields, no preservation", () => {
    makeFolderAgent(builtinDir, "alpha", {
      name: "Alpha",
      description: "first",
      provider: "claude_sdk",
    });
    initLoader({ dbPath, builtinDir, vaultDir: null });

    // Simulate a pre-IMPL-005 user edit landing directly in the DB.
    {
      const { DatabaseSync } = require_("node:sqlite");
      const db = new DatabaseSync(dbPath);
      db.prepare(
        `UPDATE agents SET provider='pi', model='openai/gpt-5' WHERE slug=?`,
      ).run("alpha");
      db.close();
    }

    // Change config.yaml on disk; rerun.
    makeFolderAgent(builtinDir, "alpha", {
      name: "Alpha v2",
      description: "second",
      provider: "claude_sdk",
    });
    initLoader({ dbPath, builtinDir, vaultDir: null });

    const rows = readAgents(dbPath);
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe("Alpha v2");
    expect(rows[0].description).toBe("second");
    // D7: previous user edit is OVERWRITTEN by the config.yaml-sourced value.
    expect(rows[0].provider).toBe("claude_sdk");
    expect(rows[0].model).toBeNull();
  });

  // -------------------------------------------------------------------------
  // INIT-031: orphan deletion — slug removed from disk gets DELETE'd
  // -------------------------------------------------------------------------

  it("INIT-031: rows whose slug disappears from disk are DELETE'd", () => {
    makeFolderAgent(builtinDir, "alpha", {
      name: "Alpha",
      description: "first",
    });
    makeFolderAgent(builtinDir, "beta", {
      name: "Beta",
      description: "second",
    });
    initLoader({ dbPath, builtinDir, vaultDir: null });
    expect(readAgents(dbPath)).toHaveLength(2);

    // Remove beta from disk.
    rmSync(join(builtinDir, "beta"), { recursive: true, force: true });

    const result = initLoader({ dbPath, builtinDir, vaultDir: null });
    expect(result.deleted).toBe(1);
    const rows = readAgents(dbPath);
    expect(rows).toHaveLength(1);
    expect(rows[0].slug).toBe("alpha");
  });

  // Merge-gate fix #2 (REVIEW-FINAL): if the scan returns ZERO workspaces
  // but the DB has rows, treat as a likely transient FS failure and SKIP
  // the DELETE-for-missing-slugs phase. The next reconcile will heal once
  // the FS read succeeds. Without this guard, a transient EACCES on
  // builtinDir during boot would wipe every agent row from the DB.
  // Combined with the loader.mjs::scanAgentDir throw-on-readdir-error
  // fix, this is belt-and-braces: the loader fix throws which the outer
  // try/catch catches; this guard handles the legitimate empty-scan case
  // (e.g. builtinDir intentionally missing because Pi-only mode).
  it("INIT-032 [merge-gate fix]: empty scan with non-empty DB skips DELETE phase", () => {
    // Seed DB with two agents from a real scan.
    makeFolderAgent(builtinDir, "alpha", {
      name: "Alpha",
      description: "first",
    });
    makeFolderAgent(builtinDir, "beta", {
      name: "Beta",
      description: "second",
    });
    initLoader({ dbPath, builtinDir, vaultDir: null });
    expect(readAgents(dbPath)).toHaveLength(2);

    // Wipe builtinDir entirely (simulates transient FS issue OR legitimate
    // 'no agents directory' state). Scan returns []. DB rows must SURVIVE.
    rmSync(builtinDir, { recursive: true, force: true });
    mkdirSync(builtinDir, { recursive: true }); // dir exists but is empty

    const result = initLoader({ dbPath, builtinDir, vaultDir: null });
    expect(result.scanned).toBe(0);
    expect(result.deleted).toBe(0); // GUARD: no DELETE despite missing slugs
    const rowsAfter = readAgents(dbPath);
    expect(rowsAfter).toHaveLength(2);
    const slugs = rowsAfter.map((r: { slug: string }) => r.slug).sort();
    expect(slugs).toEqual(["alpha", "beta"]);
  });

  // -------------------------------------------------------------------------
  // INIT-040: vault-only path works with no built-in dir
  // -------------------------------------------------------------------------

  it("INIT-040: vault-only scan succeeds when builtin dir is missing", () => {
    rmSync(builtinDir, { recursive: true, force: true });
    makeFolderAgent(vaultDir, "vault-agent", {
      name: "Vault Agent",
      description: "vault only",
    });

    const result = initLoader({ dbPath, builtinDir: undefined, vaultDir });
    expect(result.scanned).toBe(1);
    expect(result.inserted).toBe(1);
    const rows = readAgents(dbPath);
    expect(rows).toHaveLength(1);
    expect(rows[0].source_path).toBe(join(vaultDir, "vault-agent"));
  });

  // -------------------------------------------------------------------------
  // INIT-041: empty dirs return clean zero-row result
  // -------------------------------------------------------------------------

  it("INIT-041: empty dirs return zero rows (no errors)", () => {
    const result = initLoader({ dbPath, builtinDir, vaultDir });
    expect(result.scanned).toBe(0);
    expect(result.inserted).toBe(0);
    expect(result.replaced).toBe(0);
    expect(result.deleted).toBe(0);
    expect(result.total).toBe(0);
    expect(result.errors).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // INIT-050: missing AGENTS.md → silently skipped (not error)
  // -------------------------------------------------------------------------

  it("INIT-050: subdir missing AGENTS.md is silently skipped", () => {
    // Create a folder with only config.yaml — invalid workspace.
    const incompleteDir = join(builtinDir, "incomplete");
    mkdirSync(incompleteDir, { recursive: true });
    writeFileSync(
      join(incompleteDir, "config.yaml"),
      'name: "Incomplete"\ndescription: "missing AGENTS.md"\n',
      "utf-8",
    );
    // Plus one valid one.
    makeFolderAgent(builtinDir, "valid", {
      name: "Valid",
      description: "ok",
    });

    const result = initLoader({ dbPath, builtinDir, vaultDir: null });
    expect(result.scanned).toBe(1); // only `valid` recognized
    expect(result.errors).toEqual([]);
    expect(readAgents(dbPath).map((r) => r.slug)).toEqual(["valid"]);
  });

  // -------------------------------------------------------------------------
  // INIT-060: source_path is folder path, NOT AGENTS.md path
  // -------------------------------------------------------------------------

  it("INIT-060: source_path stores folder path (D7), not AGENTS.md", () => {
    makeFolderAgent(builtinDir, "alpha", {
      name: "Alpha",
      description: "first",
    });
    initLoader({ dbPath, builtinDir, vaultDir: null });
    const rows = readAgents(dbPath);
    expect(rows).toHaveLength(1);
    expect(rows[0].source_path).toBe(join(builtinDir, "alpha"));
    expect(rows[0].source_path).not.toMatch(/AGENTS\.md$/);
  });

  // -------------------------------------------------------------------------
  // INIT-070: missing DB → graceful no-op
  // -------------------------------------------------------------------------

  it("INIT-070: missing dbPath returns dbAvailable=false", () => {
    makeFolderAgent(builtinDir, "alpha", {
      name: "Alpha",
      description: "first",
    });
    const result = initLoader({
      dbPath: undefined,
      builtinDir,
      vaultDir: null,
    });
    expect(result.dbAvailable).toBe(false);
    expect(result.scanned).toBe(0);
    expect(result.inserted).toBe(0);
  });

  // -------------------------------------------------------------------------
  // INIT-080: missing agents table → graceful no-op (no crash)
  // -------------------------------------------------------------------------

  it("INIT-080: missing agents table returns clean result", () => {
    // Build a DB without the agents table.
    const { DatabaseSync } = require_("node:sqlite");
    const altDb = join(tmpRoot, "no-agents-table.db");
    const db = new DatabaseSync(altDb);
    db.exec("CREATE TABLE other (id INTEGER PRIMARY KEY)");
    db.close();

    makeFolderAgent(builtinDir, "alpha", {
      name: "Alpha",
      description: "first",
    });
    const result = initLoader({
      dbPath: altDb,
      builtinDir,
      vaultDir: null,
    });
    expect(result.dbAvailable).toBe(true);
    expect(result.scanned).toBe(0);
    expect(result.inserted).toBe(0);
    expect(result.errors).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // INIT-090..092: D4 FK-safe orphan handling (skip-and-soft-archive)
  // -------------------------------------------------------------------------

  function exec(dbPath: string, sql: string, params: unknown[] = []) {
    const { DatabaseSync } = require_("node:sqlite");
    const db = new DatabaseSync(dbPath);
    db.exec("PRAGMA foreign_keys = ON");
    if (params.length) db.prepare(sql).run(...(params as never[]));
    else db.exec(sql);
    db.close();
  }
  function queryOne<T = Record<string, unknown>>(dbPath: string, sql: string, params: unknown[] = []): T | undefined {
    const { DatabaseSync } = require_("node:sqlite");
    const db = new DatabaseSync(dbPath);
    const row = db.prepare(sql).get(...(params as never[])) as T | undefined;
    db.close();
    return row;
  }

  it("INIT-090: orphan with a live para_task_run (RESTRICT) is soft-archived, NOT deleted, and the reconcile does not abort", () => {
    // Minimal dependent table mirroring the real FK (ON DELETE RESTRICT).
    exec(dbPath, `CREATE TABLE para_task_runs (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE RESTRICT
    );`);
    // "keeper" stays on disk so the scan is non-empty (the INIT-032 empty-scan
    // guard would otherwise skip the whole DELETE phase).
    makeFolderAgent(builtinDir, "keeper", { name: "Keeper", description: "k" });
    makeFolderAgent(builtinDir, "alpha", { name: "Alpha", description: "a" });
    makeFolderAgent(builtinDir, "beta", { name: "Beta", description: "b" });
    initLoader({ dbPath, builtinDir, vaultDir: null });
    // A live run references agent_alpha.
    exec(dbPath, "INSERT INTO para_task_runs (id, agent_id) VALUES (?, ?)", ["run1", "agent_alpha"]);

    // Remove alpha (has a dependent → soft-archive) + beta (no dependent → delete); keeper stays.
    rmSync(join(builtinDir, "alpha"), { recursive: true, force: true });
    rmSync(join(builtinDir, "beta"), { recursive: true, force: true });

    const result = initLoader({ dbPath, builtinDir, vaultDir: null });
    expect(result.errors).toEqual([]); // reconcile did NOT abort
    expect(result.archived).toBe(1); // alpha soft-archived
    expect(result.deleted).toBe(1); // beta deleted (no dependents)

    // alpha row survives, archived; its run survives; beta gone.
    expect(queryOne(dbPath, "SELECT is_archived FROM agents WHERE slug=?", ["alpha"]))
      .toEqual({ is_archived: 1 });
    expect(queryOne(dbPath, "SELECT 1 AS x FROM agents WHERE slug=?", ["beta"])).toBeUndefined();
    expect(queryOne(dbPath, "SELECT COUNT(*) AS c FROM para_task_runs", [])).toEqual({ c: 1 });
  });

  it("INIT-091: orphan with a bound autopilot (CASCADE) is soft-archived so the autopilot SURVIVES", () => {
    exec(dbPath, `CREATE TABLE autopilots (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE
    );`);
    makeFolderAgent(builtinDir, "keeper", { name: "Keeper", description: "k" });
    makeFolderAgent(builtinDir, "alpha", { name: "Alpha", description: "a" });
    initLoader({ dbPath, builtinDir, vaultDir: null });
    exec(dbPath, "INSERT INTO autopilots (id, agent_id) VALUES (?, ?)", ["ap1", "agent_alpha"]);

    rmSync(join(builtinDir, "alpha"), { recursive: true, force: true });
    const result = initLoader({ dbPath, builtinDir, vaultDir: null });

    expect(result.deleted).toBe(0);
    expect(result.archived).toBe(1);
    // The autopilot was NOT cascade-deleted (the bug D4 prevents).
    expect(queryOne(dbPath, "SELECT COUNT(*) AS c FROM autopilots", [])).toEqual({ c: 1 });
    expect(queryOne(dbPath, "SELECT is_archived FROM agents WHERE slug=?", ["alpha"]))
      .toEqual({ is_archived: 1 });
  });

  it("INIT-092: orphan with NO dependents is still DELETE'd even when dependent tables exist", () => {
    exec(dbPath, `CREATE TABLE para_task_runs (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE RESTRICT
    );`);
    makeFolderAgent(builtinDir, "keeper", { name: "Keeper", description: "k" });
    makeFolderAgent(builtinDir, "alpha", { name: "Alpha", description: "a" });
    initLoader({ dbPath, builtinDir, vaultDir: null });
    // No para_task_runs row references alpha.

    rmSync(join(builtinDir, "alpha"), { recursive: true, force: true });
    const result = initLoader({ dbPath, builtinDir, vaultDir: null });

    expect(result.deleted).toBe(1);
    expect(result.archived).toBe(0);
    expect(queryOne(dbPath, "SELECT 1 AS x FROM agents WHERE slug=?", ["alpha"])).toBeUndefined();
  });

  // -------------------------------------------------------------------------
  // INIT-096 [DB-targeting race]: an explicit dbPath targets the FORWARDED DB,
  // never the (possibly stale) process.env.ORION_DB_PATH.
  //
  // Regression for the boot-reconcile DB race (2026-06-16): a `__system__`
  // sidecar prewarmed BEFORE vault activation has a frozen ORION_DB_PATH still
  // pointing at the legacy top-level DB. Rust's `set_active_vault` broadcasts
  // the live profile DB path; `runAgentsReconcile` adopts it (rewriting
  // process.env AND passing it as `dbPath`). This locks the load-bearing
  // contract those two layers rely on: the forwarded `dbPath` wins — rows land
  // in the profile DB, the stale-env DB is never touched. If someone later
  // "simplifies" the loader to read process.env directly, this fails loud.
  // -------------------------------------------------------------------------
  it("INIT-096: forwarded dbPath wins over a stale process.env.ORION_DB_PATH", () => {
    const { DatabaseSync } = require_("node:sqlite");
    // The "stale env" DB — what a race-losing __system__ sidecar would target.
    const staleDbPath = join(tmpRoot, "stale-top-level.db");
    const staleDb = new DatabaseSync(staleDbPath);
    staleDb.exec(`
      CREATE TABLE agents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        slug TEXT NOT NULL UNIQUE,
        description TEXT NOT NULL DEFAULT '',
        avatar_emoji TEXT,
        source_path TEXT NOT NULL,
        provider TEXT NOT NULL DEFAULT 'claude_sdk',
        model TEXT,
        custom_env TEXT,
        custom_args TEXT,
        mcp_config TEXT,
        visibility TEXT NOT NULL DEFAULT 'both',
        max_concurrent_runs INTEGER NOT NULL DEFAULT 1,
        is_archived INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
    staleDb.close();

    const prevEnv = process.env.ORION_DB_PATH;
    // Simulate the frozen, spawn-time-stale env of a race-losing sidecar.
    process.env.ORION_DB_PATH = staleDbPath;
    try {
      makeFolderAgent(builtinDir, "alpha", { name: "Alpha", description: "a" });

      // `dbPath` is the forwarded profile DB (the suite's test.db).
      const result = initLoader({ dbPath, builtinDir, vaultDir: null });
      expect(result.dbAvailable).toBe(true);
      expect(result.inserted).toBe(1);

      // Rows land in the FORWARDED DB...
      expect(readAgents(dbPath).map((r) => r.slug)).toEqual(["alpha"]);
      // ...and NEVER in the stale-env DB.
      expect(readAgents(staleDbPath)).toHaveLength(0);
    } finally {
      if (prevEnv === undefined) delete process.env.ORION_DB_PATH;
      else process.env.ORION_DB_PATH = prevEnv;
    }
  });
});
