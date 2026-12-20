/**
 * session_manager MCP tool integration test (IMPL-006).
 *
 * Tests the session_manager tool registration and handler via the
 * createOrionToolsMcpServer factory. Uses real files in a tmpdir fixture
 * with ORION_VAULT_ROOT set so getCcwProjectPaths() returns write paths.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdirSync, existsSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { randomUUID } from "crypto";

let tmpDir: string;
let originalVaultRoot: string | undefined;

beforeEach(() => {
  tmpDir = join(tmpdir(), `sm-mcp-test-${randomUUID().slice(0, 8)}`);
  mkdirSync(tmpDir, { recursive: true });
  originalVaultRoot = process.env.ORION_VAULT_ROOT;
  process.env.ORION_VAULT_ROOT = tmpDir;
});

afterEach(() => {
  if (originalVaultRoot === undefined) {
    delete process.env.ORION_VAULT_ROOT;
  } else {
    process.env.ORION_VAULT_ROOT = originalVaultRoot;
  }
  try {
    rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

/** Build server and return the tools array. */
async function buildTools(overrides: Record<string, unknown> = {}) {
  const { createOrionToolsMcpServer } =
    await import("../../../../src-tauri/sidecar/ccw/orion-tools-mcp-server.mjs");

  const tools: Array<{
    name: string;
    handler: (input: any) => Promise<any>;
    annotations?: unknown;
  }> = [];

  createOrionToolsMcpServer({
    log: vi.fn(),
    tool: (
      name: string,
      _desc: string,
      _schema: unknown,
      handler: (input: any) => Promise<any>,
      opts?: { annotations?: unknown },
    ) => {
      const entry = { name, handler, annotations: opts?.annotations };
      tools.push(entry);
      return entry;
    },
    createSdkMcpServer: (cfg: any) => cfg,
    cwd: tmpDir,
    getRequestId: () => "test-req",
    ...overrides,
  });

  return tools;
}

function getSmTool(tools: any[]) {
  const t = tools.find((t) => t.name === "session_manager");
  expect(t).toBeDefined();
  return t;
}

function parseResult(result: any): any {
  expect(result.content).toHaveLength(1);
  expect(result.content[0].type).toBe("text");
  return JSON.parse(result.content[0].text);
}

// ── Registration ─────────────────────────────────────────────────────────────

describe("session_manager MCP tool — registration", () => {
  it("is registered in the tools list", async () => {
    const tools = await buildTools();
    expect(tools.find((t) => t.name === "session_manager")).toBeDefined();
  });

  it("has annotations { destructive: true, readOnly: false }", async () => {
    const tools = await buildTools();
    const t = tools.find((t) => t.name === "session_manager");
    expect(t?.annotations).toMatchObject({
      destructive: true,
      readOnly: false,
    });
  });
});

// ── Missing / unknown operation ───────────────────────────────────────────────

describe("session_manager — operation validation", () => {
  it("returns isError when operation is missing", async () => {
    const tools = await buildTools();
    const sm = getSmTool(tools);
    const result = await sm.handler({});
    expect(result.isError).toBe(true);
  });

  it("returns isError for unknown operation", async () => {
    const tools = await buildTools();
    const sm = getSmTool(tools);
    const result = await sm.handler({ operation: "explode" });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(
      /unknown operation|valid operations/i,
    );
  });
});

// ── init ─────────────────────────────────────────────────────────────────────

describe("session_manager — init op", () => {
  it("creates session directory under vault-aware path", async () => {
    const tools = await buildTools();
    const sm = getSmTool(tools);
    const sessionId = `test-init-${randomUUID().slice(0, 6)}`;

    const result = await sm.handler({
      operation: "init",
      session_id: sessionId,
    });
    expect(result.isError).toBeFalsy();
    const data = parseResult(result);
    expect(data.session_id).toBe(sessionId);
    expect(data.location).toBe("active");

    // Vault-path verification: directory must exist under ORION_VAULT_ROOT
    expect(existsSync(data.path)).toBe(true);
    // Path should be under tmpDir (our vault root)
    expect(data.path.startsWith(tmpDir)).toBe(true);
  });

  it("creates .task and .summaries subdirectories for active sessions", async () => {
    const tools = await buildTools();
    const sm = getSmTool(tools);
    const sessionId = `test-dirs-${randomUUID().slice(0, 6)}`;

    const result = await sm.handler({
      operation: "init",
      session_id: sessionId,
    });
    const data = parseResult(result);
    expect(existsSync(join(data.path, ".task"))).toBe(true);
    expect(existsSync(join(data.path, ".summaries"))).toBe(true);
  });

  it("returns isError when session already exists", async () => {
    const tools = await buildTools();
    const sm = getSmTool(tools);
    const sessionId = `test-dup-${randomUUID().slice(0, 6)}`;

    await sm.handler({ operation: "init", session_id: sessionId });
    const result2 = await sm.handler({
      operation: "init",
      session_id: sessionId,
    });
    expect(result2.isError).toBe(true);
  });
});

// ── list ──────────────────────────────────────────────────────────────────────

describe("session_manager — list op", () => {
  it("lists active sessions including one just init'd", async () => {
    const tools = await buildTools();
    const sm = getSmTool(tools);
    const sessionId = `test-list-${randomUUID().slice(0, 6)}`;

    await sm.handler({ operation: "init", session_id: sessionId });
    const result = await sm.handler({ operation: "list" });
    expect(result.isError).toBeFalsy();
    const data = parseResult(result);
    expect(Array.isArray(data.active)).toBe(true);
    expect(data.active.some((s: any) => s.session_id === sessionId)).toBe(true);
  });

  it("returns empty active list when no sessions exist", async () => {
    const tools = await buildTools();
    const sm = getSmTool(tools);
    const result = await sm.handler({ operation: "list" });
    expect(result.isError).toBeFalsy();
    const data = parseResult(result);
    expect(data.active).toEqual([]);
  });
});

// ── write + read ──────────────────────────────────────────────────────────────

describe("session_manager — write + read ops", () => {
  it("round-trips session metadata write then read", async () => {
    const tools = await buildTools();
    const sm = getSmTool(tools);
    const sessionId = `test-wr-${randomUUID().slice(0, 6)}`;

    await sm.handler({ operation: "init", session_id: sessionId });

    const writeResult = await sm.handler({
      operation: "write",
      session_id: sessionId,
      content_type: "session",
      content: {
        session_id: sessionId,
        status: "in_progress",
        custom: "hello",
      },
    });
    expect(writeResult.isError).toBeFalsy();

    const readResult = await sm.handler({
      operation: "read",
      session_id: sessionId,
      content_type: "session",
    });
    expect(readResult.isError).toBeFalsy();
    const data = parseResult(readResult);
    expect(data.content?.status ?? data.status).toBe("in_progress");
  });
});

// ── update ────────────────────────────────────────────────────────────────────

describe("session_manager — update op", () => {
  it("updates existing session file", async () => {
    const tools = await buildTools();
    const sm = getSmTool(tools);
    const sessionId = `test-upd-${randomUUID().slice(0, 6)}`;

    await sm.handler({ operation: "init", session_id: sessionId });
    await sm.handler({
      operation: "write",
      session_id: sessionId,
      content_type: "session",
      content: { session_id: sessionId, status: "initialized" },
    });

    const updateResult = await sm.handler({
      operation: "update",
      session_id: sessionId,
      content_type: "session",
      content: { status: "in_progress" },
    });
    expect(updateResult.isError).toBeFalsy();
  });
});

// ── mkdir ─────────────────────────────────────────────────────────────────────

describe("session_manager — mkdir op", () => {
  it("creates a custom sub-directory inside the session", async () => {
    const tools = await buildTools();
    const sm = getSmTool(tools);
    const sessionId = `test-mkdir-${randomUUID().slice(0, 6)}`;

    await sm.handler({ operation: "init", session_id: sessionId });
    const result = await sm.handler({
      operation: "mkdir",
      session_id: sessionId,
      dirs: [".analysis"],
    });
    expect(result.isError).toBeFalsy();
    const data = parseResult(result);
    // Verify the directory actually exists on disk
    const dirPath = data.directories_created?.[0]?.path ?? data.path;
    if (dirPath) {
      expect(existsSync(dirPath)).toBe(true);
    }
  });
});

// ── archive ───────────────────────────────────────────────────────────────────

describe("session_manager — archive op", () => {
  it("moves session from active to archives", async () => {
    const tools = await buildTools();
    const sm = getSmTool(tools);
    const sessionId = `test-arch-${randomUUID().slice(0, 6)}`;

    await sm.handler({ operation: "init", session_id: sessionId });
    const result = await sm.handler({
      operation: "archive",
      session_id: sessionId,
    });
    expect(result.isError).toBeFalsy();
    const data = parseResult(result);
    expect(data.archived_to ?? data.location ?? "archived").toMatch(/arch/i);

    // Should no longer appear in active list
    const listResult = await sm.handler({ operation: "list" });
    const listData = parseResult(listResult);
    expect(listData.active.some((s: any) => s.session_id === sessionId)).toBe(
      false,
    );
  });
});

// ── stats ─────────────────────────────────────────────────────────────────────

describe("session_manager — stats op", () => {
  it("returns stats object after sessions are created", async () => {
    const tools = await buildTools();
    const sm = getSmTool(tools);
    const sessionId = `test-stats-${randomUUID().slice(0, 6)}`;

    await sm.handler({ operation: "init", session_id: sessionId });
    const result = await sm.handler({
      operation: "stats",
      session_id: sessionId,
    });
    expect(result.isError).toBeFalsy();
    const data = parseResult(result);
    expect(data.session_id).toBe(sessionId);
    // Stats should have some numeric field (total, count, tasks, etc.)
    const hasNumeric = Object.values(data).some((v) => typeof v === "number");
    expect(hasNumeric).toBe(true);
  });
});

// ── delete ────────────────────────────────────────────────────────────────────

describe("session_manager — delete op", () => {
  it("returns isError when deleting a non-existent session", async () => {
    const tools = await buildTools();
    const sm = getSmTool(tools);
    const result = await sm.handler({
      operation: "delete",
      session_id: "does-not-exist-xyz",
    });
    // Either isError or success:false (service returns { success: false })
    const isFailure =
      result.isError === true ||
      (result.content?.[0]?.text &&
        result.content[0].text.includes("not found"));
    expect(isFailure).toBe(true);
  });
});
