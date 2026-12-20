/**
 * Tests for scripts/backfill-agents.mjs (Multica Backend Port — IMPL-000)
 *
 * Validates:
 *   - First run inserts one row per fixture agent file.
 *   - Second run is a no-op (metadata unchanged → nothing updated).
 *   - User-customized fields (provider, model, custom_env, custom_args,
 *     mcp_config) are NEVER overwritten by subsequent runs.
 *   - Description changes in the .md file DO trigger an UPDATE.
 *   - Malformed/frontmatter-less files are skipped without error.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Import pure helpers from the script — guarded against re-running main().
import {
  parseFrontmatter,
  buildAgentRow,
  upsertAgent,
} from "../../../scripts/backfill-agents.mjs";

// =============================================================================
// Helpers
// =============================================================================

/** Create the agents table the backfill script writes to. */
function createAgentsTable(db: Database.Database): void {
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
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

function makeAgentFile(
  dir: string,
  slug: string,
  frontmatter: Record<string, string>,
): string {
  const body = Object.entries(frontmatter)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
  const content = `---\n${body}\n---\n\nBody of ${slug}.\n`;
  const filePath = join(dir, `${slug}.md`);
  writeFileSync(filePath, content, "utf-8");
  return filePath;
}

function countAgents(db: Database.Database): number {
  return (db.prepare("SELECT COUNT(*) as c FROM agents").get() as { c: number })
    .c;
}

// =============================================================================
// Test Suite
// =============================================================================

describe("backfill-agents.mjs", () => {
  let tmpDir: string;
  let db: Database.Database;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "orion-test-backfill-agents-"));
    db = new Database(":memory:");
    db.pragma("foreign_keys = ON");
    createAgentsTable(db);
  });

  afterEach(() => {
    db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  // ---------------------------------------------------------------------------
  // BACKFILL-001: parseFrontmatter extracts YAML block
  // ---------------------------------------------------------------------------

  it("BACKFILL-001: parses valid frontmatter", () => {
    const content = `---\nname: scout\ndescription: A scout agent\n---\n\nBody text.\n`;
    const fm = parseFrontmatter(content, "scout.md");
    expect(fm).not.toBeNull();
    expect(fm.name).toBe("scout");
    expect(fm.description).toBe("A scout agent");
  });

  it("BACKFILL-002: returns null on missing frontmatter", () => {
    const content = "No frontmatter here.\n";
    expect(parseFrontmatter(content, "invalid.md")).toBeNull();
  });

  // ---------------------------------------------------------------------------
  // BACKFILL-003: buildAgentRow derives id / name / description correctly
  // ---------------------------------------------------------------------------

  it("BACKFILL-003: buildAgentRow derives id=agent_{slug} and first description line", () => {
    const row = buildAgentRow(
      { name: "Scout", description: "First line\nSecond line" },
      "scout",
      "/abs/path/scout.md",
    );
    expect(row.id).toBe("agent_scout");
    expect(row.name).toBe("Scout");
    expect(row.description).toBe("First line");
    expect(row.sourcePath).toBe("/abs/path/scout.md");
  });

  // ---------------------------------------------------------------------------
  // BACKFILL-010: first run inserts fixture rows
  // ---------------------------------------------------------------------------

  it("BACKFILL-010: first run inserts one row per fixture agent", () => {
    const dir = join(tmpDir, "agents");
    mkdirSync(dir);
    makeAgentFile(dir, "alpha", { name: "Alpha", description: "First agent" });
    makeAgentFile(dir, "beta", { name: "Beta", description: "Second agent" });
    makeAgentFile(dir, "gamma", { name: "Gamma", description: "Third agent" });

    // Simulate what main() does: parse each file, upsert.
    const { readFileSync, readdirSync } = require("node:fs");
    const files = readdirSync(dir).filter((f: string) => f.endsWith(".md"));
    let inserted = 0;
    for (const file of files) {
      const content = readFileSync(join(dir, file), "utf-8") as string;
      const fm = parseFrontmatter(content, file);
      if (!fm) continue;
      const slug = file.replace(/\.md$/, "");
      const row = buildAgentRow(fm, slug, join(dir, file));
      const result = upsertAgent(db, row);
      if (result === "inserted") inserted++;
    }
    expect(inserted).toBe(3);
    expect(countAgents(db)).toBe(3);
  });

  // ---------------------------------------------------------------------------
  // BACKFILL-011: second run is a no-op
  // ---------------------------------------------------------------------------

  it("BACKFILL-011: second run is no-op when metadata unchanged", () => {
    const dir = join(tmpDir, "agents");
    mkdirSync(dir);
    makeAgentFile(dir, "alpha", { name: "Alpha", description: "First agent" });
    const filePath = join(dir, "alpha.md");
    const content = require("node:fs").readFileSync(filePath, "utf-8");
    const fm = parseFrontmatter(content, "alpha.md");
    const row = buildAgentRow(fm, "alpha", filePath);

    expect(upsertAgent(db, row)).toBe("inserted");
    expect(upsertAgent(db, row)).toBe("noop");
    expect(upsertAgent(db, row)).toBe("noop");
    expect(countAgents(db)).toBe(1);
  });

  // ---------------------------------------------------------------------------
  // BACKFILL-012: user customizations survive re-run
  // ---------------------------------------------------------------------------

  it("BACKFILL-012: provider/model/custom_* are NEVER overwritten on re-run", () => {
    const dir = join(tmpDir, "agents");
    mkdirSync(dir);
    const filePath = makeAgentFile(dir, "custom", {
      name: "Custom",
      description: "Initial desc",
    });
    const fm1 = parseFrontmatter(
      require("node:fs").readFileSync(filePath, "utf-8"),
      "custom.md",
    );
    const row1 = buildAgentRow(fm1, "custom", filePath);
    upsertAgent(db, row1);

    // User customizes their agent row (simulating Studio UI customization).
    db.prepare(
      `UPDATE agents
         SET provider = 'pi',
             model = 'google/gemini-2.5-flash',
             custom_env = '{"MY_KEY":"secret"}',
             custom_args = '["--flag"]',
             mcp_config = '{"servers":{}}'
         WHERE slug = ?`,
    ).run("custom");

    // Change the file's description — should update description but preserve customizations.
    writeFileSync(
      filePath,
      `---\nname: Custom\ndescription: Updated desc\n---\n`,
      "utf-8",
    );
    const fm2 = parseFrontmatter(
      require("node:fs").readFileSync(filePath, "utf-8"),
      "custom.md",
    );
    const row2 = buildAgentRow(fm2, "custom", filePath);
    const result = upsertAgent(db, row2);

    expect(result).toBe("updated");
    const row = db
      .prepare(
        "SELECT description, provider, model, custom_env, custom_args, mcp_config FROM agents WHERE slug = ?",
      )
      .get("custom") as {
      description: string;
      provider: string;
      model: string;
      custom_env: string;
      custom_args: string;
      mcp_config: string;
    };
    expect(row.description).toBe("Updated desc");
    expect(row.provider).toBe("pi"); // preserved
    expect(row.model).toBe("google/gemini-2.5-flash"); // preserved
    expect(row.custom_env).toBe('{"MY_KEY":"secret"}'); // preserved
    expect(row.custom_args).toBe('["--flag"]'); // preserved
    expect(row.mcp_config).toBe('{"servers":{}}'); // preserved
  });

  // ---------------------------------------------------------------------------
  // BACKFILL-013: malformed frontmatter → skipped (no throw)
  // ---------------------------------------------------------------------------

  it("BACKFILL-013: file with no frontmatter skipped without error", () => {
    const dir = join(tmpDir, "agents");
    mkdirSync(dir);
    writeFileSync(join(dir, "no-fm.md"), "Hello, no frontmatter here.\n");

    const content = require("node:fs").readFileSync(
      join(dir, "no-fm.md"),
      "utf-8",
    );
    const fm = parseFrontmatter(content, "no-fm.md");
    expect(fm).toBeNull();
    expect(countAgents(db)).toBe(0);
  });
});
