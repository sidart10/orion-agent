/**
 * Tests for scripts/migrate-bundled-agents.mjs (IMPL-008).
 *
 * Validates the build-time bundle migration:
 *   - --dry-run does not write any files
 *   - migration converts <slug>.md -> <slug>/{AGENTS.md, config.yaml}
 *   - originals are moved to .legacy/<slug>.md
 *   - re-running is idempotent (no-op when folders already exist)
 *   - --force flag overwrites an existing folder
 *   - bodies and frontmatter round-trip correctly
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
import { parse as parseYaml } from "yaml";

import {
  buildPlan,
  applyPlan,
  countPostMigration,
  run,
} from "../../../scripts/migrate-bundled-agents.mjs";

// =============================================================================
// Fixture helpers
// =============================================================================

interface AgentFixture {
  slug: string;
  frontmatter: Record<string, unknown>;
  body: string;
}

function writeAgentFile(dir: string, fixture: AgentFixture): string {
  const lines: string[] = ["---"];
  for (const [k, v] of Object.entries(fixture.frontmatter)) {
    if (Array.isArray(v)) {
      // Use YAML flow sequence so the value round-trips as a real array.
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
  const filePath = join(dir, `${fixture.slug}.md`);
  writeFileSync(filePath, lines.join("\n"), "utf8");
  return filePath;
}

function makeFixtures(dir: string, fixtures: AgentFixture[]): void {
  mkdirSync(dir, { recursive: true });
  for (const f of fixtures) writeAgentFile(dir, f);
}

const SAMPLE_FIXTURES: AgentFixture[] = [
  {
    slug: "alpha",
    frontmatter: { name: "alpha", description: "First agent", color: "blue" },
    body: "# Alpha\n\nThe alpha agent body.",
  },
  {
    slug: "beta",
    frontmatter: {
      name: "beta",
      description: "Second agent\nMulti-line description.",
      tools: ["Read", "Bash"],
    },
    body: "# Beta\n\nBeta body content.\n",
  },
  {
    slug: "gamma",
    frontmatter: { name: "gamma", description: "Third agent" },
    body: "# Gamma\n\nGamma body.",
  },
];

// =============================================================================
// Tests
// =============================================================================

describe("migrate-bundled-agents", () => {
  let tmp: string;
  let agentsDir: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "orion-test-migrate-agents-"));
    agentsDir = join(tmp, "agents");
    makeFixtures(agentsDir, SAMPLE_FIXTURES);
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  // ---------------------------------------------------------------------------
  // --dry-run
  // ---------------------------------------------------------------------------

  describe("--dry-run", () => {
    it("does not write any files", () => {
      const before = readdirSync(agentsDir).sort();
      const code = run({ dir: agentsDir, dryRun: true });
      expect(code).toBe(0);

      const after = readdirSync(agentsDir).sort();
      expect(after).toEqual(before);

      // No folders created, no .legacy created.
      expect(existsSync(join(agentsDir, "alpha"))).toBe(false);
      expect(existsSync(join(agentsDir, ".legacy"))).toBe(false);
    });

    it("plans the correct number of migrations", () => {
      const { plan, initialCount } = buildPlan(agentsDir, { force: false });
      expect(initialCount).toBe(SAMPLE_FIXTURES.length);
      expect(plan.filter((p) => p.action === "migrate")).toHaveLength(
        SAMPLE_FIXTURES.length,
      );
    });
  });

  // ---------------------------------------------------------------------------
  // Migration
  // ---------------------------------------------------------------------------

  describe("migration", () => {
    it("converts every .md to <slug>/{AGENTS.md, config.yaml}", () => {
      const code = run({ dir: agentsDir });
      expect(code).toBe(0);

      for (const f of SAMPLE_FIXTURES) {
        const folder = join(agentsDir, f.slug);
        expect(existsSync(folder)).toBe(true);
        expect(existsSync(join(folder, "AGENTS.md"))).toBe(true);
        expect(existsSync(join(folder, "config.yaml"))).toBe(true);
      }

      // Folder count + legacy count == initial count.
      const { folderCount, legacyCount } = countPostMigration(agentsDir);
      expect(folderCount).toBe(SAMPLE_FIXTURES.length);
      expect(legacyCount).toBe(SAMPLE_FIXTURES.length);
    });

    it("moves the original .md into .legacy/", () => {
      run({ dir: agentsDir });

      for (const f of SAMPLE_FIXTURES) {
        // Original location no longer has the .md.
        expect(existsSync(join(agentsDir, `${f.slug}.md`))).toBe(false);
        // .legacy/ has it.
        expect(existsSync(join(agentsDir, ".legacy", `${f.slug}.md`))).toBe(
          true,
        );
      }
    });

    it("preserves the body byte-for-byte (frontmatter stripped)", () => {
      run({ dir: agentsDir });
      for (const f of SAMPLE_FIXTURES) {
        const written = readFileSync(
          join(agentsDir, f.slug, "AGENTS.md"),
          "utf8",
        );
        expect(written).toBe(f.body);
      }
    });

    it("config.yaml round-trips required frontmatter fields", () => {
      run({ dir: agentsDir });
      for (const f of SAMPLE_FIXTURES) {
        const yamlText = readFileSync(
          join(agentsDir, f.slug, "config.yaml"),
          "utf8",
        );
        const parsed = parseYaml(yamlText) as Record<string, unknown>;
        expect(parsed.name).toBe(f.frontmatter.name);
        // YAML "|" block scalars preserve the trailing newline; the parsed
        // value may have an extra "\n" relative to the raw string we wrote.
        // Compare on the trimmed-right form so single-line and multi-line
        // descriptions both round-trip correctly.
        const expected = String(f.frontmatter.description).replace(/\n+$/, "");
        const actual = String(parsed.description).replace(/\n+$/, "");
        expect(actual).toBe(expected);
        if (f.frontmatter.color) {
          expect(parsed.color).toBe(f.frontmatter.color);
        }
        if (f.frontmatter.tools) {
          expect(parsed.tools).toEqual(f.frontmatter.tools);
        }
      }
    });
  });

  // ---------------------------------------------------------------------------
  // Idempotency
  // ---------------------------------------------------------------------------

  describe("idempotency", () => {
    it("re-running is a no-op", () => {
      const first = run({ dir: agentsDir });
      expect(first).toBe(0);

      // Snapshot the on-disk state.
      const snapshot = readFileSync(
        join(agentsDir, "alpha", "AGENTS.md"),
        "utf8",
      );
      const snapshotConfig = readFileSync(
        join(agentsDir, "alpha", "config.yaml"),
        "utf8",
      );

      const second = run({ dir: agentsDir });
      expect(second).toBe(0);

      // Files unchanged.
      expect(readFileSync(join(agentsDir, "alpha", "AGENTS.md"), "utf8")).toBe(
        snapshot,
      );
      expect(
        readFileSync(join(agentsDir, "alpha", "config.yaml"), "utf8"),
      ).toBe(snapshotConfig);

      // Counts still match.
      const { folderCount, legacyCount } = countPostMigration(agentsDir);
      expect(folderCount).toBe(SAMPLE_FIXTURES.length);
      expect(legacyCount).toBe(SAMPLE_FIXTURES.length);
    });

    it("plan reports skip when folder already migrated", () => {
      run({ dir: agentsDir });

      // Re-add a flat .md alongside an existing migrated folder. The plan
      // for that slug must be 'skip' (folder + AGENTS.md + config.yaml all
      // exist).
      writeAgentFile(agentsDir, SAMPLE_FIXTURES[0]);
      const { plan } = buildPlan(agentsDir, { force: false });
      const alphaEntry = plan.find((e) => e.slug === SAMPLE_FIXTURES[0].slug);
      expect(alphaEntry?.action).toBe("skip");
    });
  });

  // ---------------------------------------------------------------------------
  // --force
  // ---------------------------------------------------------------------------

  describe("--force", () => {
    it("overwrites an existing folder", () => {
      run({ dir: agentsDir });

      // Mutate AGENTS.md to detect overwrite.
      writeFileSync(
        join(agentsDir, "alpha", "AGENTS.md"),
        "STALE",
        "utf8",
      );

      // Re-add a flat .md so there's something to migrate from.
      writeAgentFile(agentsDir, SAMPLE_FIXTURES[0]);

      const code = run({ dir: agentsDir, force: true });
      expect(code).toBe(0);

      const after = readFileSync(
        join(agentsDir, "alpha", "AGENTS.md"),
        "utf8",
      );
      expect(after).toBe(SAMPLE_FIXTURES[0].body);
    });
  });

  // ---------------------------------------------------------------------------
  // Edge cases
  // ---------------------------------------------------------------------------

  describe("edge cases", () => {
    it("returns 0 with no flat .md files (steady state)", () => {
      // Empty agents dir.
      const empty = join(tmp, "empty-agents");
      mkdirSync(empty, { recursive: true });
      const code = run({ dir: empty });
      expect(code).toBe(0);
    });

    it("errors on a flat .md with no frontmatter", () => {
      writeFileSync(
        join(agentsDir, "broken.md"),
        "no frontmatter here",
        "utf8",
      );
      const code = run({ dir: agentsDir });
      // Verification fails because the broken file errors out.
      expect(code).toBe(1);
    });

    it("errors when a folder exists without AGENTS.md+config.yaml and no --force", () => {
      // Pre-create a partial folder.
      mkdirSync(join(agentsDir, SAMPLE_FIXTURES[0].slug));
      const { plan } = buildPlan(agentsDir, { force: false });
      const entry = plan.find((e) => e.slug === SAMPLE_FIXTURES[0].slug);
      expect(entry?.action).toBe("error");
    });
  });

  // ---------------------------------------------------------------------------
  // applyPlan smoke
  // ---------------------------------------------------------------------------

  describe("applyPlan", () => {
    it("returns accurate migrated/skipped/errored counts", () => {
      const { plan } = buildPlan(agentsDir, { force: false });
      const result = applyPlan(plan, agentsDir, { verbose: false, force: false });
      expect(result.migrated).toBe(SAMPLE_FIXTURES.length);
      expect(result.skipped).toBe(0);
      expect(result.errored).toBe(0);
    });
  });
});
