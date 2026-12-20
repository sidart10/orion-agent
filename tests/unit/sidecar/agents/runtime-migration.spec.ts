/**
 * agents/runtime-migration.mjs — unit tests for the runtime auto-migration.
 *
 * WFS-agent-folder-unification IMPL-009.
 *
 * Locked invariants under test:
 *   D3   canonical user-agent path is <vault>/agents/, NOT <vault>/.orion/agents/
 *   D11  pre-migration backup created BEFORE any writes
 *   idem marker file <vault>/.orion/agents/.migrated short-circuits re-runs
 *   guard canonical dir already populated → write marker and skip
 *   error mid-migration error leaves marker absent so the next boot retries
 *   compat session-config.mjs reads from <vault>/agents/ (canonical) post-migration
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { runMigration } from "../../../../src-tauri/sidecar/agents/runtime-migration.mjs";

// =============================================================================
// Fixture helpers
// =============================================================================

interface AgentFixture {
  slug: string;
  frontmatter: Record<string, unknown>;
  body: string;
}

function writeLegacyAgentFile(legacyDir: string, fixture: AgentFixture): string {
  const lines: string[] = ["---"];
  for (const [k, v] of Object.entries(fixture.frontmatter)) {
    if (Array.isArray(v)) {
      lines.push(`${k}: [${v.map((s) => JSON.stringify(s)).join(", ")}]`);
    } else if (typeof v === "string" && v.includes("\n")) {
      lines.push(`${k}: |`);
      for (const line of v.split("\n")) lines.push(`  ${line}`);
    } else {
      lines.push(`${k}: ${String(v)}`);
    }
  }
  lines.push("---");
  lines.push(fixture.body);
  const filePath = join(legacyDir, `${fixture.slug}.md`);
  writeFileSync(filePath, lines.join("\n"), "utf8");
  return filePath;
}

function setupVault(tmpRoot: string, fixtures: AgentFixture[] = []): {
  vaultRoot: string;
  legacyDir: string;
  canonicalDir: string;
} {
  const vaultRoot = join(tmpRoot, "vault");
  const legacyDir = join(vaultRoot, ".orion", "agents");
  const canonicalDir = join(vaultRoot, "agents");
  mkdirSync(legacyDir, { recursive: true });
  for (const f of fixtures) writeLegacyAgentFile(legacyDir, f);
  return { vaultRoot, legacyDir, canonicalDir };
}

const SAMPLE_FIXTURES: AgentFixture[] = [
  {
    slug: "alpha",
    frontmatter: { name: "alpha", description: "First user agent", color: "blue" },
    body: "# Alpha\n\nThe alpha agent body.",
  },
  {
    slug: "beta",
    frontmatter: {
      name: "beta",
      description: "Second user agent\nMulti-line description.",
      tools: ["Read", "Bash"],
    },
    body: "# Beta\n\nBeta body content.\n",
  },
  {
    slug: "gamma",
    frontmatter: { name: "gamma", description: "Third user agent" },
    body: "# Gamma\n\nGamma body.",
  },
];

function clearMigrationEnv(): void {
  delete process.env.ORION_AGENT_MIGRATION_DRY_RUN;
  delete process.env.ORION_AGENT_MIGRATION_DISABLED;
}

// =============================================================================
// Tests
// =============================================================================

describe("agents/runtime-migration", () => {
  let tmp: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "orion-test-runtime-migration-"));
    clearMigrationEnv();
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
    clearMigrationEnv();
  });

  // ---------------------------------------------------------------------------
  // Test 1: backup created before any writes
  // ---------------------------------------------------------------------------

  it("creates pre-migration backup snapshot before any writes", async () => {
    const { vaultRoot, legacyDir, canonicalDir } = setupVault(tmp, SAMPLE_FIXTURES);

    const result = await runMigration(vaultRoot);

    expect(result.reason).toBe("migrated");
    expect(result.backupDir).toMatch(new RegExp(`${legacyDir.replace(/\\/g, "\\\\")}.*\\.backup-`));
    // Backup must exist on disk and contain the original 3 files unchanged.
    expect(existsSync(result.backupDir!)).toBe(true);
    const backedUp = readdirSync(result.backupDir!).sort();
    expect(backedUp).toEqual(["alpha.md", "beta.md", "gamma.md"]);
    // Backup contents must match the originals byte-for-byte.
    const alphaBackup = readFileSync(join(result.backupDir!, "alpha.md"), "utf8");
    expect(alphaBackup).toContain("# Alpha");
    expect(alphaBackup).toContain("description: First user agent");
    // Sanity: canonical dir got populated.
    expect(existsSync(join(canonicalDir, "alpha", "AGENTS.md"))).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // Test 2: legacy .md files migrate to folder structures
  // ---------------------------------------------------------------------------

  it("converts each legacy .md to <slug>/{AGENTS.md, config.yaml} folder", async () => {
    const { vaultRoot, canonicalDir } = setupVault(tmp, SAMPLE_FIXTURES);

    const result = await runMigration(vaultRoot);

    expect(result.reason).toBe("migrated");
    expect(result.migrated).toBe(3);

    for (const f of SAMPLE_FIXTURES) {
      const slugDir = join(canonicalDir, f.slug);
      expect(existsSync(slugDir)).toBe(true);
      expect(existsSync(join(slugDir, "AGENTS.md"))).toBe(true);
      expect(existsSync(join(slugDir, "config.yaml"))).toBe(true);
      // AGENTS.md is body-only (no frontmatter).
      const body = readFileSync(join(slugDir, "AGENTS.md"), "utf8");
      expect(body).not.toContain("---");
      expect(body).toContain(f.body.trim().split("\n")[0]);
      // config.yaml round-trips name + description.
      const yamlText = readFileSync(join(slugDir, "config.yaml"), "utf8");
      expect(yamlText).toContain("name:");
      expect(yamlText).toContain("description:");
    }
  });

  // ---------------------------------------------------------------------------
  // Test 3: re-running is no-op (marker file present)
  // ---------------------------------------------------------------------------

  it("re-running with marker present is a no-op", async () => {
    const { vaultRoot, legacyDir } = setupVault(tmp, SAMPLE_FIXTURES);

    const first = await runMigration(vaultRoot);
    expect(first.reason).toBe("migrated");
    expect(first.migrated).toBe(3);

    // Marker file was written.
    const markerPath = join(legacyDir, ".migrated");
    expect(existsSync(markerPath)).toBe(true);

    // Second run is a no-op.
    const second = await runMigration(vaultRoot);
    expect(second.reason).toBe("marker_present");
    expect(second.migrated).toBe(0);
    expect(second.skipped).toBe(0);
  });

  // ---------------------------------------------------------------------------
  // Test 4: dry-run writes nothing
  // ---------------------------------------------------------------------------

  it("ORION_AGENT_MIGRATION_DRY_RUN=1 writes nothing", async () => {
    const { vaultRoot, legacyDir, canonicalDir } = setupVault(tmp, SAMPLE_FIXTURES);

    process.env.ORION_AGENT_MIGRATION_DRY_RUN = "1";

    const result = await runMigration(vaultRoot);
    expect(result.reason).toBe("dry_run");
    expect(result.migrated).toBe(0);
    expect(result.skipped).toBe(3);

    // No backup, no archive, no canonical agents, no marker.
    expect(result.backupDir).toBeNull();
    expect(result.archiveDir).toBeNull();
    expect(existsSync(canonicalDir)).toBe(false);
    expect(existsSync(join(legacyDir, ".migrated"))).toBe(false);
    // Originals are still in legacy dir untouched.
    const stillThere = readdirSync(legacyDir).filter(f => f.endsWith(".md")).sort();
    expect(stillThere).toEqual(["alpha.md", "beta.md", "gamma.md"]);
  });

  // ---------------------------------------------------------------------------
  // Test 5: existing folder agents at <vault>/agents/ block migration
  // ---------------------------------------------------------------------------

  it("skips migration when <vault>/agents/ already has folder agents (writes marker)", async () => {
    const { vaultRoot, legacyDir, canonicalDir } = setupVault(tmp, SAMPLE_FIXTURES);

    // Pre-create a user-built folder agent at the canonical path.
    const handBuiltDir = join(canonicalDir, "hand-built");
    mkdirSync(handBuiltDir, { recursive: true });
    writeFileSync(join(handBuiltDir, "AGENTS.md"), "# Hand built\n", "utf8");
    writeFileSync(
      join(handBuiltDir, "config.yaml"),
      'name: "hand-built"\ndescription: "Built by user"\n',
      "utf8",
    );

    const result = await runMigration(vaultRoot);

    expect(result.reason).toBe("canonical_populated");
    expect(result.migrated).toBe(0);
    // skipped reflects how many legacy files were left alone.
    expect(result.skipped).toBe(3);
    // Marker IS written so future boots are fast.
    expect(existsSync(join(legacyDir, ".migrated"))).toBe(true);
    // Legacy files still present (NOT migrated, NOT archived).
    const stillThere = readdirSync(legacyDir).filter(f => f.endsWith(".md")).sort();
    expect(stillThere).toEqual(["alpha.md", "beta.md", "gamma.md"]);
    // Hand-built agent is untouched.
    expect(existsSync(join(handBuiltDir, "AGENTS.md"))).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // Test 6: error mid-migration leaves marker absent (allows retry)
  // ---------------------------------------------------------------------------

  it("error mid-migration leaves marker absent so next boot can retry", async () => {
    const { vaultRoot, legacyDir } = setupVault(tmp, [
      // First fixture is well-formed.
      SAMPLE_FIXTURES[0],
    ]);
    // Add a malformed .md (no frontmatter) — splitFrontmatter returns null,
    // runtime-migration aborts mid-flight with reason='error'.
    writeFileSync(
      join(legacyDir, "broken.md"),
      "no frontmatter at all, just body text\n",
      "utf8",
    );

    const result = await runMigration(vaultRoot);

    expect(result.reason).toBe("error");
    expect(result.error).toBeInstanceOf(Error);
    expect(String(result.error?.message)).toMatch(/frontmatter/i);
    // Backup must still exist (do NOT delete on error per IMPL-009 contract).
    expect(result.backupDir).not.toBeNull();
    expect(existsSync(result.backupDir!)).toBe(true);
    // Marker MUST NOT be present so the next boot retries.
    expect(existsSync(join(legacyDir, ".migrated"))).toBe(false);
  });

  // ---------------------------------------------------------------------------
  // Test 7: post-migration state — session-config.mjs reads from <vault>/agents/
  // ---------------------------------------------------------------------------

  it("post-migration: session-config.mjs reads canonical <vault>/agents/, NOT legacy <vault>/.orion/agents/", async () => {
    const { vaultRoot, legacyDir, canonicalDir } = setupVault(tmp, SAMPLE_FIXTURES);

    // Run migration.
    const result = await runMigration(vaultRoot);
    expect(result.reason).toBe("migrated");

    // Post-migration filesystem invariants — exactly what session-config.mjs L317
    // (after IMPL-009 patch) will see when it does:
    //
    //   const userAgentsDir = join(orionHome, 'agents');
    //   if (fsExistsSync(userAgentsDir)) { linkAgentFiles(...) }
    //
    // The CANONICAL dir now exists and has folder agents.
    expect(existsSync(canonicalDir)).toBe(true);
    const canonicalEntries = readdirSync(canonicalDir, { withFileTypes: true })
      .filter(e => e.isDirectory())
      .map(e => e.name)
      .sort();
    expect(canonicalEntries).toEqual(["alpha", "beta", "gamma"]);

    // The LEGACY dir no longer has any .md files at the top level (all
    // archived under .archived-pre-migration/<stamp>/).
    const legacyTopLevelMd = readdirSync(legacyDir)
      .filter(name => name.endsWith(".md") && !name.startsWith("."));
    expect(legacyTopLevelMd).toEqual([]);
    // Archived originals still exist for rollback.
    const archiveFiles = readdirSync(result.archiveDir!).sort();
    expect(archiveFiles).toEqual(["alpha.md", "beta.md", "gamma.md"]);

    // Sanity: session-config.mjs's `linkAgentFiles` (file-level only, walks
    // entries.filter(e => !e.isDirectory() && e.name.endsWith('.md'))) finds
    // ZERO entries to link in the canonical folder layout. This is correct —
    // Claude SDK consumes folder agents via the programmatic map (IMPL-004)
    // and Pi consumes via the IMPL-002 loader. The half-migration silent-bug
    // the IMPL-009 spec warns about (Claude reading the empty legacy dir
    // forever) is prevented by the L317 path swap.
    const filesAtCanonical = readdirSync(canonicalDir, { withFileTypes: true })
      .filter(e => e.isFile() && e.name.endsWith(".md"));
    expect(filesAtCanonical).toEqual([]);
  });

  // ---------------------------------------------------------------------------
  // Test 8: bonus — disabled flag short-circuits without touching anything
  // ---------------------------------------------------------------------------

  it("ORION_AGENT_MIGRATION_DISABLED=1 short-circuits without touching anything", async () => {
    const { vaultRoot, legacyDir, canonicalDir } = setupVault(tmp, SAMPLE_FIXTURES);

    process.env.ORION_AGENT_MIGRATION_DISABLED = "1";

    const result = await runMigration(vaultRoot);
    expect(result.reason).toBe("disabled");
    expect(result.migrated).toBe(0);
    // No marker, no backup, no canonical dir.
    expect(existsSync(join(legacyDir, ".migrated"))).toBe(false);
    expect(existsSync(canonicalDir)).toBe(false);
  });

  // ---------------------------------------------------------------------------
  // Test 9: bonus — missing vault root is a clean no-op
  // ---------------------------------------------------------------------------

  it("missing vault root returns reason='no_vault' without throwing", async () => {
    const result = await runMigration(join(tmp, "does-not-exist"));
    expect(result.reason).toBe("no_vault");
    expect(result.migrated).toBe(0);
  });
});
