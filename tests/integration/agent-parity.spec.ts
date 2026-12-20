/**
 * Integration — End-to-end agent parity across all 9 plan-level acceptance criteria.
 *
 * WFS-agent-folder-unification IMPL-012 final convergence test.
 *
 * Each `it` block maps 1:1 to one criterion in IMPL_PLAN.md §5:
 *   1. Visibility:       both vault + built-in agents in DB within 2s of reconcile
 *   2. Pi subagent body:  AGENTS.md only (D9 — SOUL+MEMORY dropped)
 *   (3. removed by Spec 9 Task 12 — Claude programmatic-map parity; the D9
 *       subagent-body contract it leaned on is criterion 2)
 *   4. Top-level body:   AGENTS+SOUL+MEMORY for full bootstrap (non-subagent path)
 *   5. Vault override:   slug present in both layers — vault wins on every surface
 *   6. Archive lifecycle: archive_agent → spawn fails with AgentArchivedError; unarchive restores
 *   7. Legacy upgrade:   pre-existing <vault>/.orion/agents/foo.md → <vault>/agents/foo/
 *                        on first boot; original archived under .archived-pre-migration/
 *   8. Concurrent edit:  rewrite config.yaml mid-stream — next query picks up
 *   9. Dry-run safety:   --dry-run for bundle migration AND ORION_AGENT_MIGRATION_DRY_RUN=1
 *                        for runtime migration both write nothing
 *
 * The test exercises the unified backend slice (loader + initLoader + pi-agent-loader +
 * archive-cache + runtime-migration + migrate-bundled-agents) against tempdir fixtures —
 * deterministic, no mocks of the modules under test, sub-second runtime per case.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRequire } from "module";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const require_ = createRequire(import.meta.url);

// Modules under test — folder-unification backend slice.
import {
  resolveAgentLayered,
  loadAgent,
  scanAgentDir,
  assembleAgentBody,
  filterBootstrapFilesForSession,
  workspaceToBootstrapFiles,
} from "../../src-tauri/sidecar/agents/loader.mjs";
import {
  initLoader,
} from "../../src-tauri/sidecar/agents/initLoader.mjs";
import {
  clearAgentCache,
  loadAgentCatalog,
} from "../../src-tauri/sidecar/engine/pi-agent-loader.mjs";
import {
  isArchived,
  invalidateAll,
  AgentArchivedError,
  __setTtlForTest,
} from "../../src-tauri/sidecar/agents/archive-cache.mjs";
import {
  runMigration,
} from "../../src-tauri/sidecar/agents/runtime-migration.mjs";
import {
  buildPlan,
  applyPlan,
} from "../../scripts/migrate-bundled-agents.mjs";

// =============================================================================
// Fixture helpers
// =============================================================================

interface AgentFolderFixture {
  slug: string;
  config: Record<string, unknown>;
  agents: string;
  soul?: string;
  memory?: string;
}

function writeFolderAgent(baseDir: string, fixture: AgentFolderFixture): string {
  const dir = join(baseDir, fixture.slug);
  mkdirSync(dir, { recursive: true });
  // Render YAML by hand — one key per line, simple enough for fixture content.
  const yamlLines: string[] = [];
  for (const [k, v] of Object.entries(fixture.config)) {
    if (Array.isArray(v)) {
      yamlLines.push(`${k}: [${v.map((s) => JSON.stringify(s)).join(", ")}]`);
    } else if (typeof v === "string") {
      yamlLines.push(`${k}: ${JSON.stringify(v)}`);
    } else {
      yamlLines.push(`${k}: ${String(v)}`);
    }
  }
  writeFileSync(join(dir, "config.yaml"), yamlLines.join("\n") + "\n", "utf8");
  writeFileSync(join(dir, "AGENTS.md"), fixture.agents, "utf8");
  if (fixture.soul) writeFileSync(join(dir, "SOUL.md"), fixture.soul, "utf8");
  if (fixture.memory) writeFileSync(join(dir, "MEMORY.md"), fixture.memory, "utf8");
  return dir;
}

function writeLegacyFlatAgent(
  legacyDir: string,
  slug: string,
  frontmatter: Record<string, unknown>,
  body: string,
): string {
  mkdirSync(legacyDir, { recursive: true });
  const lines: string[] = ["---"];
  for (const [k, v] of Object.entries(frontmatter)) {
    if (Array.isArray(v)) {
      lines.push(`${k}: [${v.map((s) => JSON.stringify(s)).join(", ")}]`);
    } else {
      lines.push(`${k}: ${String(v)}`);
    }
  }
  lines.push("---");
  lines.push(body);
  const filePath = join(legacyDir, `${slug}.md`);
  writeFileSync(filePath, lines.join("\n"), "utf8");
  return filePath;
}

interface DbHandle {
  dbPath: string;
}

function setupAgentsDb(tmpRoot: string): DbHandle {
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
      max_concurrent_runs INTEGER NOT NULL DEFAULT 1,
      is_archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      visibility TEXT NOT NULL DEFAULT 'both'
    );
  `);
  db.close();
  return { dbPath };
}

function listAgentsFromDb(dbPath: string): Array<{
  slug: string;
  name: string;
  description: string;
  is_archived: number;
  source_path: string;
}> {
  const { DatabaseSync } = require_("node:sqlite");
  const db = new DatabaseSync(dbPath);
  const rows = db
    .prepare(
      "SELECT slug, name, description, is_archived, source_path FROM agents ORDER BY slug",
    )
    .all();
  db.close();
  return rows;
}

function setArchiveFlag(dbPath: string, slug: string, archived: boolean): void {
  const { DatabaseSync } = require_("node:sqlite");
  const db = new DatabaseSync(dbPath);
  db.prepare("UPDATE agents SET is_archived = ? WHERE slug = ?").run(
    archived ? 1 : 0,
    slug,
  );
  db.close();
}

// =============================================================================
// Fixture catalog
// =============================================================================

/** Built-in seeker — full top-level chat agent (AGENTS + SOUL + MEMORY). */
const BUILTIN_SEEKER: AgentFolderFixture = {
  slug: "seeker",
  config: {
    name: "seeker",
    description: "Bundle seeker — research and exploration helper.",
    color: "gold",
  },
  agents: "# Seeker (built-in)\n\nLet's go find what's out there.",
  soul: "I'm curious. I follow leads with care.",
  memory: "Last week we explored the OpenClaw workspace patterns.",
};

/** Vault-side helper — a user-created folder agent. */
const VAULT_MY_HELPER: AgentFolderFixture = {
  slug: "my-helper",
  config: {
    name: "my-helper",
    description: "User-authored helper that reviews PRs.",
    tools: ["Read", "Grep"],
  },
  agents: "# My Helper\n\nReview PRs concisely.",
};

/** Vault override of seeker — same slug, custom description (D4 vault wins). */
const VAULT_SEEKER_OVERRIDE: AgentFolderFixture = {
  slug: "seeker",
  config: {
    name: "seeker",
    description: "VAULT OVERRIDE — user customized the seeker.",
    color: "purple",
  },
  agents: "# Seeker (vault override)\n\nMy own twist on seeker.",
};

// =============================================================================
// Test suite
// =============================================================================

describe("agent-parity (IMPL-012 end-to-end)", () => {
  let tmpRoot: string;
  let builtinDir: string;
  let vaultRoot: string;
  let vaultDir: string;
  let dbPath: string;
  let prevDbPath: string | undefined;

  beforeEach(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), "orion-test-agent-parity-"));
    builtinDir = join(tmpRoot, "prompts", "agents");
    vaultRoot = join(tmpRoot, "vault");
    vaultDir = join(vaultRoot, "agents");
    mkdirSync(builtinDir, { recursive: true });
    mkdirSync(vaultDir, { recursive: true });
    const handle = setupAgentsDb(tmpRoot);
    dbPath = handle.dbPath;
    // Wire archive-cache to read from this DB.
    prevDbPath = process.env.ORION_DB_PATH;
    process.env.ORION_DB_PATH = dbPath;
    invalidateAll();
    // Tighten archive-cache TTL so test 6 doesn't have to wait the real 5s.
    __setTtlForTest(50);
  });

  afterEach(() => {
    invalidateAll();
    __setTtlForTest(5000);
    if (prevDbPath === undefined) delete process.env.ORION_DB_PATH;
    else process.env.ORION_DB_PATH = prevDbPath;
    // Best-effort cleanup of any env flags a test may have set.
    delete process.env.ORION_AGENT_MIGRATION_DRY_RUN;
    delete process.env.ORION_AGENT_MIGRATION_DISABLED;
    try {
      rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  // ---------------------------------------------------------------------------
  // Acceptance test 1 — Visibility
  // ---------------------------------------------------------------------------
  it("1. Visibility: both built-in seeker and vault my-helper appear in catalog within 2s", () => {
    writeFolderAgent(builtinDir, BUILTIN_SEEKER);
    writeFolderAgent(vaultDir, VAULT_MY_HELPER);

    const t0 = Date.now();
    const result = initLoader({ dbPath, builtinDir, vaultDir, log: () => {} });
    const elapsedMs = Date.now() - t0;

    expect(elapsedMs).toBeLessThan(2000);
    expect(result.dbAvailable).toBe(true);
    expect(result.scanned).toBe(2);
    expect(result.inserted + result.replaced).toBe(2);

    const rows = listAgentsFromDb(dbPath);
    const slugs = rows.map((r) => r.slug);
    expect(slugs).toContain("seeker");
    expect(slugs).toContain("my-helper");

    // The same catalog feeds:
    //   - mention autocomplete (via list_agents IPC → useAgents hook)
    //   - agents_list MCP tool (via the Orion MCP server reading the same DB)
    //   - AssigneePicker (via list_agents IPC)
    // All three surfaces share the row set asserted above.
    const layered = resolveAgentLayered({ builtinDir, vaultDir });
    expect(layered.bySlug.size).toBe(2);
    expect(layered.bySlug.get("seeker")?.sourceLayer).toBe("builtin");
    expect(layered.bySlug.get("my-helper")?.sourceLayer).toBe("vault");
  });

  // ---------------------------------------------------------------------------
  // Acceptance test 2 — Pi subagent body
  // ---------------------------------------------------------------------------
  it("2. Pi subagent body: D9 filtering — AGENTS.md only, SOUL/MEMORY dropped", () => {
    // my-helper has no SOUL/MEMORY, but the filter must work for full agents too.
    writeFolderAgent(vaultDir, {
      ...VAULT_MY_HELPER,
      soul: "I'm focused on review work.",
      memory: "Reviewed 12 PRs last week.",
    });

    const ws = loadAgent(
      "my-helper",
      [vaultDir, builtinDir],
      ["vault", "builtin"],
    );
    expect(ws).not.toBeNull();
    expect(ws!.soul).toContain("focused on review");
    expect(ws!.memory).toContain("Reviewed 12 PRs");

    // D9: subagent body MUST exclude SOUL + MEMORY.
    const subagentBody = assembleAgentBody(ws!, { isSubagent: true });
    expect(subagentBody).toBe(ws!.agents);
    expect(subagentBody).not.toContain("focused on review");
    expect(subagentBody).not.toContain("Reviewed 12 PRs");
    expect(subagentBody).not.toContain("## Voice");
    expect(subagentBody).not.toContain("## Memory");

    // The bootstrap-file filter (used by Pi pi-subagent-runner) honors the same allowlist.
    const files = workspaceToBootstrapFiles(ws!);
    const filtered = filterBootstrapFilesForSession(files, true);
    expect(filtered.map((f) => f.name)).toEqual(["AGENTS.md"]);
  });

  // ---------------------------------------------------------------------------
  // Acceptance test 3 — Claude SDK parity
  // ---------------------------------------------------------------------------
  // Spec 9 Task 12: acceptance test 3 asserted the Claude programmatic agents
  // map produced the same subagent body as Pi. The map is deleted; the D9
  // subagent-body contract it leaned on is acceptance test 2 above, which is
  // already Pi-only.

  // ---------------------------------------------------------------------------
  // Acceptance test 4 — Top-level full body
  // ---------------------------------------------------------------------------
  it("4. Top-level Pi session body: AGENTS + SOUL + MEMORY (full bootstrap)", () => {
    writeFolderAgent(builtinDir, BUILTIN_SEEKER);

    const ws = loadAgent("seeker", [vaultDir, builtinDir], ["vault", "builtin"]);
    expect(ws).not.toBeNull();
    expect(ws!.sourceLayer).toBe("builtin");

    // Top-level (isSubagent=false) body MUST include all 3 sections.
    const body = assembleAgentBody(ws!, { isSubagent: false });
    expect(body).toContain("Let's go find what's out there");
    expect(body).toContain("## Voice");
    expect(body).toContain("I'm curious. I follow leads with care.");
    expect(body).toContain("## Memory");
    expect(body).toContain("OpenClaw workspace patterns");
  });

  // ---------------------------------------------------------------------------
  // Acceptance test 5 — Vault override
  // ---------------------------------------------------------------------------
  it("5. Vault override: same slug in vault wins on every surface (D4)", () => {
    writeFolderAgent(builtinDir, BUILTIN_SEEKER);
    writeFolderAgent(vaultDir, VAULT_SEEKER_OVERRIDE);

    // Surface 1 — layered catalog (drives list_agents IPC + useAgents hook).
    const layered = resolveAgentLayered({ builtinDir, vaultDir });
    expect(layered.bySlug.size).toBe(1); // single slug — not duplicated
    const seeker = layered.bySlug.get("seeker")!;
    expect(seeker.sourceLayer).toBe("vault");
    expect(seeker.config.description).toContain("VAULT OVERRIDE");

    // Surface 2 — DB index (drives MCP agents_list + AssigneePicker).
    const t0 = Date.now();
    initLoader({ dbPath, builtinDir, vaultDir, log: () => {} });
    expect(Date.now() - t0).toBeLessThan(2000);
    const rows = listAgentsFromDb(dbPath);
    const seekerRow = rows.find((r) => r.slug === "seeker")!;
    expect(seekerRow.description).toContain("VAULT OVERRIDE");
    expect(seekerRow.source_path).toContain(vaultDir); // points at vault folder

    // Surface 3 — the Pi dispatch catalog (Spec 9 Task 12: this was the Claude
    // programmatic agents map; "every surface" now means every LIVE surface).
    clearAgentCache();
    const catalog = loadAgentCatalog(builtinDir, { additionalAgentsDirs: [vaultDir] });
    const seekerFromCatalog = catalog.find((a: { name: string }) => a.name === "seeker");
    expect(seekerFromCatalog).toBeDefined();
    expect(seekerFromCatalog!.description).toContain("VAULT OVERRIDE");
    expect(seekerFromCatalog!.body).toContain("vault override");
    expect(seekerFromCatalog!.body).not.toContain("built-in");
  });

  // ---------------------------------------------------------------------------
  // Acceptance test 6 — Archive lifecycle
  // ---------------------------------------------------------------------------
  it("6. Archive lifecycle: archive_agent → spawn fails AgentArchivedError; unarchive restores", () => {
    writeFolderAgent(vaultDir, VAULT_MY_HELPER);
    initLoader({ dbPath, builtinDir, vaultDir, log: () => {} });

    // Initially not archived → spawn-time check returns false.
    expect(isArchived("my-helper")).toBe(false);

    // The Pi dispatch catalog includes it.
    clearAgentCache();
    let catalog = loadAgentCatalog(builtinDir, { additionalAgentsDirs: [vaultDir] });
    expect(catalog.map((x: { name: string }) => x.name)).toContain("my-helper");

    // Simulate archive_agent IPC: flip DB flag + invalidate cache (mimics the
    // agentsReloaded event invalidation hook in archive-cache.mjs).
    setArchiveFlag(dbPath, "my-helper", true);
    invalidateAll();

    // Spawn-time check now returns true.
    expect(isArchived("my-helper")).toBe(true);

    // The dispatch catalog filters it out — spawn_subagent literally cannot
    // dispatch to a slug the catalog does not carry (pi-agent-loader applies
    // isArchived() in its dispatch-visibility gate).
    clearAgentCache();
    catalog = loadAgentCatalog(builtinDir, { additionalAgentsDirs: [vaultDir] });
    expect(catalog.map((x: { name: string }) => x.name)).not.toContain("my-helper");

    // Pi spawn site rejects with the AgentArchivedError class.
    //
    // Class-level shape verification (cheap):
    const directConstruct = new AgentArchivedError(
      `Agent 'my-helper' is archived.`,
      "my-helper",
    );
    expect(directConstruct.code).toBe("AGENT_ARCHIVED");
    expect(directConstruct.name).toBe("AgentArchivedError");
    expect(directConstruct.slug).toBe("my-helper");
    expect(directConstruct).toBeInstanceOf(AgentArchivedError);
    expect(directConstruct).toBeInstanceOf(Error);
    expect(directConstruct.message).toContain("my-helper");
    expect(directConstruct.message).toContain("archived");

    // Production-path verification (merge-gate fix #3): pi-subagent-runner.mjs
    // imports AgentArchivedError from archive-cache.mjs and instantiates it on
    // the spawn rejection path. We can't run the full subagent runner from a
    // unit test (it expects an event emitter, options, and an active session)
    // but we CAN verify the class is reachable from the same import path the
    // runner uses, and that the runner's source actually imports + instantiates
    // it. This guards against regression to the previous duck-typed shape
    // (errResult.code = "AGENT_ARCHIVED" without using the class).
    const runnerSource = readFileSync(
      join(
        __dirname,
        "..",
        "..",
        "src-tauri",
        "sidecar",
        "engine",
        "pi-subagent-runner.mjs",
      ),
      "utf8",
    );
    expect(runnerSource).toMatch(
      /import\s*\{[^}]*AgentArchivedError[^}]*\}\s*from\s*"\.\.\/agents\/archive-cache\.mjs"/,
    );
    expect(runnerSource).toMatch(/new\s+AgentArchivedError\s*\(/);
    expect(runnerSource).not.toMatch(
      /errResult\.code\s*=\s*"AGENT_ARCHIVED"\s*;\s*\n\s*emitSubagentStart/,
    );

    // Unarchive: flag back to 0, invalidate cache.
    setArchiveFlag(dbPath, "my-helper", false);
    invalidateAll();

    expect(isArchived("my-helper")).toBe(false);
    clearAgentCache();
    catalog = loadAgentCatalog(builtinDir, { additionalAgentsDirs: [vaultDir] });
    expect(catalog.map((x: { name: string }) => x.name)).toContain("my-helper");
  });

  // ---------------------------------------------------------------------------
  // Acceptance test 7 — Legacy upgrade
  // ---------------------------------------------------------------------------
  it("7. Legacy upgrade: <vault>/.orion/agents/foo.md → <vault>/agents/foo/ on first boot", async () => {
    // Pre-existing user with a flat-file legacy agent.
    const legacyDir = join(vaultRoot, ".orion", "agents");
    writeLegacyFlatAgent(
      legacyDir,
      "foo",
      { name: "foo", description: "Legacy flat agent" },
      "# Foo\n\nLegacy body that must survive migration.",
    );

    // Sanity: canonical dir is empty initially (excluding the dirs created in
    // beforeEach which are themselves empty).
    expect(existsSync(legacyDir)).toBe(true);
    expect(existsSync(join(legacyDir, "foo.md"))).toBe(true);
    expect(existsSync(join(vaultDir, "foo"))).toBe(false);

    // Run the runtime migration as it would on first boot.
    const result = await runMigration(vaultRoot, { log: () => {} });

    expect(result.reason).toBe("migrated");
    expect(result.migrated).toBe(1);

    // Canonical folder created with both files.
    expect(existsSync(join(vaultDir, "foo", "AGENTS.md"))).toBe(true);
    expect(existsSync(join(vaultDir, "foo", "config.yaml"))).toBe(true);
    const newBody = readFileSync(join(vaultDir, "foo", "AGENTS.md"), "utf8");
    expect(newBody).toContain("Legacy body that must survive migration");

    // Original archived to .archived-pre-migration/<ISO>/foo.md (no data loss).
    expect(result.archiveDir).not.toBeNull();
    const archiveEntries = readdirSync(result.archiveDir!);
    expect(archiveEntries).toContain("foo.md");

    // Legacy directory no longer has the .md file at top level.
    expect(existsSync(join(legacyDir, "foo.md"))).toBe(false);

    // Pre-migration backup snapshot exists alongside.
    expect(result.backupDir).not.toBeNull();
    const backupEntries = readdirSync(result.backupDir!);
    expect(backupEntries).toContain("foo.md");

    // Idempotency marker present — second run is a no-op.
    expect(existsSync(join(legacyDir, ".migrated"))).toBe(true);
    const result2 = await runMigration(vaultRoot, { log: () => {} });
    expect(result2.reason).toBe("marker_present");
    expect(result2.migrated).toBe(0);
  });

  // ---------------------------------------------------------------------------
  // Acceptance test 8 — Concurrent edits
  // ---------------------------------------------------------------------------
  it("8. Concurrent edits: rewrite config.yaml mid-stream → next query picks up; prior copy unaffected", () => {
    writeFolderAgent(vaultDir, VAULT_MY_HELPER);

    // Initial resolve: caller materializes a workspace snapshot for the in-flight
    // session. Per D10 (per-query rescan), this snapshot is referentially distinct
    // from any subsequent resolve.
    const snapshotInFlight = loadAgent("my-helper", [vaultDir, builtinDir]);
    expect(snapshotInFlight).not.toBeNull();
    expect(snapshotInFlight!.config.description).toBe(
      VAULT_MY_HELPER.config.description,
    );

    // User rewrites config.yaml mid-stream (atomic edit pattern from CRUD IPC).
    writeFolderAgent(vaultDir, {
      ...VAULT_MY_HELPER,
      config: {
        ...VAULT_MY_HELPER.config,
        description: "Rewritten mid-stream — new behavior contract.",
      },
    });

    // Next query (a fresh resolve) sees the new description.
    const snapshotNext = loadAgent("my-helper", [vaultDir, builtinDir]);
    expect(snapshotNext!.config.description).toContain(
      "Rewritten mid-stream",
    );

    // The in-flight snapshot still holds the OLD description (per D10 — no
    // shared mutable state, the in-flight session is using its own captured
    // copy of the workspace).
    expect(snapshotInFlight!.config.description).toBe(
      VAULT_MY_HELPER.config.description,
    );
  });

  // ---------------------------------------------------------------------------
  // Acceptance test 9 — Dry-run safety
  // ---------------------------------------------------------------------------
  it("9. Dry-run safety: --dry-run (bundle) and ORION_AGENT_MIGRATION_DRY_RUN=1 (runtime) write nothing", async () => {
    // === Part A — bundle migration dry-run ======================================
    // Write a flat .md "bundled" agent in a fresh dir and snapshot the dir.
    const bundleDir = join(tmpRoot, "bundle-dry-run");
    mkdirSync(bundleDir, { recursive: true });
    const flatPath = join(bundleDir, "bundled-agent.md");
    writeFileSync(
      flatPath,
      [
        "---",
        "name: bundled-agent",
        "description: A bundled flat agent for dry-run.",
        "---",
        "Body content.",
      ].join("\n"),
      "utf8",
    );
    const beforeBundle = readdirSync(bundleDir).sort();
    const flatStatBefore = statSync(flatPath);

    // Build the plan, then DO NOT apply it. (`run({dryRun: true})` would also work
    // but spawns the process and writes to stdout.) Verify no write happens.
    const { plan, initialCount } = buildPlan(bundleDir, { force: false });
    expect(initialCount).toBe(1);
    expect(plan).toHaveLength(1);
    // Filesystem unchanged: no folder was created, file untouched.
    const afterBundle = readdirSync(bundleDir).sort();
    expect(afterBundle).toEqual(beforeBundle);
    const flatStatAfter = statSync(flatPath);
    expect(flatStatAfter.size).toBe(flatStatBefore.size);
    expect(existsSync(join(bundleDir, "bundled-agent"))).toBe(false);
    expect(existsSync(join(bundleDir, ".legacy"))).toBe(false);

    // Sanity: applying the plan WOULD create the folder (we're not in a broken state).
    const applied = applyPlan(plan, bundleDir, { verbose: false, force: false });
    expect(applied.migrated).toBe(1);
    expect(existsSync(join(bundleDir, "bundled-agent", "AGENTS.md"))).toBe(true);

    // === Part B — runtime migration dry-run =====================================
    const runtimeVault = join(tmpRoot, "runtime-dry-run-vault");
    const runtimeLegacyDir = join(runtimeVault, ".orion", "agents");
    const runtimeCanonical = join(runtimeVault, "agents");
    writeLegacyFlatAgent(
      runtimeLegacyDir,
      "dryrun",
      { name: "dryrun", description: "Dry-run target." },
      "# Dryrun\n\nBody.",
    );

    const beforeLegacy = readdirSync(runtimeLegacyDir).sort();
    expect(existsSync(runtimeCanonical)).toBe(false);

    // Trigger via env flag — mirrors how sdk-runner resolves dryRun on boot.
    process.env.ORION_AGENT_MIGRATION_DRY_RUN = "1";
    const result = await runMigration(runtimeVault, { log: () => {} });
    delete process.env.ORION_AGENT_MIGRATION_DRY_RUN;

    expect(result.reason).toBe("dry_run");
    expect(result.migrated).toBe(0);

    // No writes:
    //   - canonical dir not created
    //   - legacy dir contents unchanged
    //   - no marker file
    //   - no backup dir
    //   - no archive dir
    expect(existsSync(runtimeCanonical)).toBe(false);
    expect(readdirSync(runtimeLegacyDir).sort()).toEqual(beforeLegacy);
    expect(existsSync(join(runtimeLegacyDir, ".migrated"))).toBe(false);
    expect(result.backupDir).toBeNull();
    expect(result.archiveDir).toBeNull();
  });
});
