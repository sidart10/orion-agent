/**
 * agents/resolver.mjs — unit tests (VAL-A6, Milestone A.5 pi-parity-restore).
 *
 * Verifies that resolveAgent correctly loads system prompts from the
 * folder-layout `source_path` (per D7 invariant — source_path stores the
 * FOLDER, not the AGENTS.md file path) and that read failures emit logged
 * warnings rather than being silently swallowed.
 *
 * Return-contract guarantee preserved: resolveAgent returns a ResolvedAgent
 * object (truthy) even on read failure so callers like
 * dispatchAutopilotRun (autopilot/dispatcher.mjs:389-398) whose null-check
 * is `if (!resolved) throw` keep working. Only a NULL DB row yields a null
 * return.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createRequire } from "module";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
} from "fs";
import { join } from "path";
import { tmpdir } from "os";

import { resolveAgent } from "../../../../src-tauri/sidecar/agents/resolver.mjs";

const require_ = createRequire(import.meta.url);

let tempDir: string;
let dbPath: string;
let warnSpy: ReturnType<typeof vi.spyOn>;

function createAgentsDb(path: string): void {
  const { DatabaseSync } = require_("node:sqlite");
  const db = new DatabaseSync(path);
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
  db.close();
}

function insertAgent(
  path: string,
  slug: string,
  sourcePath: string,
  name = slug,
): void {
  const { DatabaseSync } = require_("node:sqlite");
  const db = new DatabaseSync(path);
  db.prepare(
    `INSERT INTO agents (id, name, slug, description, source_path, provider, model)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(`agent_${slug}`, name, slug, "test agent", sourcePath, "claude_sdk", null);
  db.close();
}

type ResolvedAgentLike = {
  agent: { slug: string };
  systemPrompt: string;
};

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "orion-resolver-test-"));
  dbPath = join(tempDir, "test.db");
  createAgentsDb(dbPath);
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  warnSpy.mockRestore();
  rmSync(tempDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Case 1: Folder-layout — reads AGENTS.md inside source_path folder.
// ---------------------------------------------------------------------------

describe("resolveAgent — folder-layout (D7 invariant)", () => {
  it("loads systemPrompt from AGENTS.md inside source_path folder", () => {
    const slug = "folder-agent";
    const agentDir = join(tempDir, "agents", slug);
    mkdirSync(agentDir, { recursive: true });
    const body = "You are a test agent.\n\nDo testing things.";
    writeFileSync(join(agentDir, "AGENTS.md"), body, "utf8");

    insertAgent(dbPath, slug, agentDir);

    const resolved = resolveAgent(slug, { dbPath }) as ResolvedAgentLike | null;

    expect(resolved).not.toBeNull();
    expect(resolved!.systemPrompt).toBe(body);
    expect(resolved!.agent.slug).toBe(slug);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("strips YAML frontmatter from AGENTS.md content", () => {
    const slug = "frontmatter-agent";
    const agentDir = join(tempDir, "agents", slug);
    mkdirSync(agentDir, { recursive: true });
    const body = "Real prompt body here.";
    const content = `---\nname: frontmatter-agent\nmodel: claude-sonnet-4-6\n---\n${body}`;
    writeFileSync(join(agentDir, "AGENTS.md"), content, "utf8");

    insertAgent(dbPath, slug, agentDir);

    const resolved = resolveAgent(slug, { dbPath }) as ResolvedAgentLike | null;

    expect(resolved).not.toBeNull();
    expect(resolved!.systemPrompt).toBe(body);
  });
});

// ---------------------------------------------------------------------------
// Case 2: Folder exists but AGENTS.md missing → empty prompt + warning.
// ---------------------------------------------------------------------------

describe("resolveAgent — missing AGENTS.md inside folder", () => {
  it("returns ResolvedAgent with systemPrompt='' and emits warning (not silent)", () => {
    const slug = "empty-folder-agent";
    const agentDir = join(tempDir, "agents", slug);
    mkdirSync(agentDir, { recursive: true });
    // Intentionally do NOT write AGENTS.md.

    insertAgent(dbPath, slug, agentDir);

    const resolved = resolveAgent(slug, { dbPath }) as ResolvedAgentLike | null;

    expect(resolved).not.toBeNull();
    expect(resolved!.systemPrompt).toBe("");
    expect(resolved!.agent.slug).toBe(slug);
    expect(warnSpy).toHaveBeenCalled();
    const warnMsg = warnSpy.mock.calls
      .map((c: unknown[]) => String(c[0]))
      .join("\n");
    expect(warnMsg).toMatch(/\[resolver\]/);
    expect(warnMsg).toMatch(/AGENTS\.md/);
    expect(warnMsg).toMatch(slug);
  });
});

// ---------------------------------------------------------------------------
// Case 3: Folder itself missing → empty prompt + warning.
// ---------------------------------------------------------------------------

describe("resolveAgent — source_path does not exist on disk", () => {
  it("returns ResolvedAgent with systemPrompt='' and emits warning", () => {
    const slug = "ghost-agent";
    const ghostDir = join(tempDir, "does-not-exist", slug);
    // Do NOT create ghostDir.

    insertAgent(dbPath, slug, ghostDir);

    const resolved = resolveAgent(slug, { dbPath }) as ResolvedAgentLike | null;

    expect(resolved).not.toBeNull();
    expect(resolved!.systemPrompt).toBe("");
    expect(warnSpy).toHaveBeenCalled();
    const warnMsg = warnSpy.mock.calls
      .map((c: unknown[]) => String(c[0]))
      .join("\n");
    expect(warnMsg).toMatch(/\[resolver\]/);
    expect(warnMsg).toMatch(/does not exist/);
  });
});

// ---------------------------------------------------------------------------
// Case 4: Legacy file-path back-compat (source_path points to .md file).
// ---------------------------------------------------------------------------

describe("resolveAgent — legacy file-path source_path", () => {
  it("reads the file directly when source_path points to an .md file", () => {
    const slug = "legacy-agent";
    const agentsRoot = join(tempDir, "legacy-agents");
    mkdirSync(agentsRoot, { recursive: true });
    const filePath = join(agentsRoot, `${slug}.md`);
    const body = "Legacy flat-file agent body.";
    writeFileSync(filePath, body, "utf8");

    insertAgent(dbPath, slug, filePath);

    const resolved = resolveAgent(slug, { dbPath }) as ResolvedAgentLike | null;

    expect(resolved).not.toBeNull();
    expect(resolved!.systemPrompt).toBe(body);
    expect(warnSpy).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Case 5: NULL DB row — preserves existing null-return behavior.
// ---------------------------------------------------------------------------

describe("resolveAgent — slug not found in DB", () => {
  it("returns null when slug has no matching row (existing contract)", () => {
    const resolved = resolveAgent("nonexistent-slug", { dbPath });
    expect(resolved).toBeNull();
  });

  it("returns null for invalid slug input", () => {
    expect(resolveAgent("", { dbPath })).toBeNull();
    // @ts-expect-error — exercising defensive non-string guard
    expect(resolveAgent(null, { dbPath })).toBeNull();
  });
});
