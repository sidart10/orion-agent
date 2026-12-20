/**
 * context_cache MCP tool integration test.
 *
 * Tests the context_cache tool registration and handler via the
 * createOrionToolsMcpServer factory. Uses real files in a tmpdir fixture
 * and the real ContextCacheStore (reset between tests via resetContextCacheStore).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdirSync, writeFileSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { randomUUID } from "crypto";

let tmpDir: string;

beforeEach(() => {
  tmpDir = join(tmpdir(), `ctx-cache-test-${randomUUID().slice(0, 8)}`);
  mkdirSync(tmpDir, { recursive: true });
  // Write 2 fixture files used across tests
  writeFileSync(join(tmpDir, "alpha.txt"), "hello from alpha\n".repeat(10));
  writeFileSync(join(tmpDir, "beta.txt"), "hello from beta\n".repeat(10));
});

afterEach(() => {
  try {
    rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

/** Build server and return the tools array. */
async function buildTools(overrides: Record<string, unknown> = {}) {
  // Reset the singleton cache store so tests don't bleed into each other
  const { resetContextCacheStore } =
    await import("../../../../src-tauri/sidecar/ccw/tools/context-cache-store.mjs");
  resetContextCacheStore();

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

function getCacheTool(tools: any[]) {
  const t = tools.find((t) => t.name === "context_cache");
  expect(t).toBeDefined();
  return t;
}

function parseText(result: any): any {
  expect(result.content).toHaveLength(1);
  expect(result.content[0].type).toBe("text");
  return JSON.parse(result.content[0].text);
}

// ── Registration ────────────────────────────────────────────────────────────

describe("context_cache MCP tool — registration", () => {
  it("is registered in the tools list", async () => {
    const tools = await buildTools();
    expect(tools.find((t) => t.name === "context_cache")).toBeDefined();
  });

  it("has annotations { destructive: false, readOnly: false }", async () => {
    const tools = await buildTools();
    const t = tools.find((t) => t.name === "context_cache");
    expect(t?.annotations).toMatchObject({
      destructive: false,
      readOnly: false,
    });
  });
});

// ── pack ────────────────────────────────────────────────────────────────────

describe("context_cache — pack op", () => {
  it("returns session_id + file_count + total_bytes for fixture files", async () => {
    const tools = await buildTools();
    const cache = getCacheTool(tools);

    const result = await cache.handler({
      op: "pack",
      patterns: [
        `@${join(tmpDir, "alpha.txt")}`,
        `@${join(tmpDir, "beta.txt")}`,
      ],
    });

    expect(result.isError).toBeFalsy();
    const data = parseText(result);
    expect(typeof data.session_id).toBe("string");
    expect(data.session_id.length).toBeGreaterThan(0);
    expect(data.file_count).toBe(2);
    expect(data.total_bytes).toBeGreaterThan(0);
  });

  it("uses provided session_id when given", async () => {
    const tools = await buildTools();
    const cache = getCacheTool(tools);
    const sid = "my-custom-session-id";

    const result = await cache.handler({
      op: "pack",
      session_id: sid,
      patterns: [`@${join(tmpDir, "alpha.txt")}`],
    });

    expect(result.isError).toBeFalsy();
    const data = parseText(result);
    expect(data.session_id).toBe(sid);
  });

  it("returns isError for missing patterns", async () => {
    const tools = await buildTools();
    const cache = getCacheTool(tools);

    const result = await cache.handler({ op: "pack", patterns: [] });
    expect(result.isError).toBe(true);
  });
});

// ── read ────────────────────────────────────────────────────────────────────

describe("context_cache — read op", () => {
  it("returns cached content after pack", async () => {
    const tools = await buildTools();
    const cache = getCacheTool(tools);

    const packResult = await cache.handler({
      op: "pack",
      patterns: [`@${join(tmpDir, "alpha.txt")}`],
    });
    const { session_id } = parseText(packResult);

    const readResult = await cache.handler({ op: "read", session_id });
    expect(readResult.isError).toBeFalsy();
    const data = parseText(readResult);
    expect(typeof data.content).toBe("string");
    expect(data.content.length).toBeGreaterThan(0);
    expect(data.total_bytes).toBeGreaterThan(0);
  });

  it("paginates correctly with offset and limit", async () => {
    const tools = await buildTools();
    const cache = getCacheTool(tools);

    const packResult = await cache.handler({
      op: "pack",
      patterns: [
        `@${join(tmpDir, "alpha.txt")}`,
        `@${join(tmpDir, "beta.txt")}`,
      ],
    });
    const { session_id } = parseText(packResult);

    // Read first 10 bytes
    const page1 = await cache.handler({
      op: "read",
      session_id,
      offset: 0,
      limit: 10,
    });
    expect(page1.isError).toBeFalsy();
    const p1 = parseText(page1);
    expect(p1.content.length).toBeLessThanOrEqual(10);
    expect(typeof p1.has_more).toBe("boolean");
    expect(typeof p1.total_bytes).toBe("number");

    if (p1.has_more) {
      // Read next page
      const page2 = await cache.handler({
        op: "read",
        session_id,
        offset: p1.next_offset,
        limit: 10,
      });
      expect(page2.isError).toBeFalsy();
      const p2 = parseText(page2);
      expect(p2.offset).toBe(p1.next_offset);
    }
  });

  it("returns isError for unknown session_id", async () => {
    const tools = await buildTools();
    const cache = getCacheTool(tools);

    const result = await cache.handler({
      op: "read",
      session_id: "does-not-exist",
    });
    expect(result.isError).toBe(true);
  });
});

// ── status ──────────────────────────────────────────────────────────────────

describe("context_cache — status op", () => {
  it("global status returns entries count and total_bytes", async () => {
    const tools = await buildTools();
    const cache = getCacheTool(tools);

    await cache.handler({
      op: "pack",
      patterns: [`@${join(tmpDir, "alpha.txt")}`],
    });

    const result = await cache.handler({ op: "status" });
    expect(result.isError).toBeFalsy();
    const data = parseText(result);
    expect(typeof data.entries).toBe("number");
    expect(data.entries).toBeGreaterThanOrEqual(1);
    expect(typeof data.total_bytes).toBe("number");
  });

  it("per-session status returns exists:true for known session", async () => {
    const tools = await buildTools();
    const cache = getCacheTool(tools);

    const packResult = await cache.handler({
      op: "pack",
      patterns: [`@${join(tmpDir, "alpha.txt")}`],
    });
    const { session_id } = parseText(packResult);

    const result = await cache.handler({ op: "status", session_id });
    expect(result.isError).toBeFalsy();
    const data = parseText(result);
    expect(data.session_id).toBe(session_id);
    expect(data.exists).toBe(true);
    expect(typeof data.file_count).toBe("number");
    expect(typeof data.ttl_remaining_ms).toBe("number");
  });

  it("per-session status returns exists:false for unknown session", async () => {
    const tools = await buildTools();
    const cache = getCacheTool(tools);

    const result = await cache.handler({
      op: "status",
      session_id: "ghost-session",
    });
    expect(result.isError).toBeFalsy();
    const data = parseText(result);
    expect(data.exists).toBe(false);
  });
});

// ── release ──────────────────────────────────────────────────────────────────

describe("context_cache — release op", () => {
  it("removes entry; subsequent read returns isError", async () => {
    const tools = await buildTools();
    const cache = getCacheTool(tools);

    const packResult = await cache.handler({
      op: "pack",
      patterns: [`@${join(tmpDir, "alpha.txt")}`],
    });
    const { session_id } = parseText(packResult);

    const releaseResult = await cache.handler({ op: "release", session_id });
    expect(releaseResult.isError).toBeFalsy();
    const rel = parseText(releaseResult);
    expect(rel.released).toBe(true);

    // Now read should fail
    const readResult = await cache.handler({ op: "read", session_id });
    expect(readResult.isError).toBe(true);
  });
});

// ── cleanup ──────────────────────────────────────────────────────────────────

describe("context_cache — cleanup op", () => {
  it("removes expired entries after TTL elapses", async () => {
    const tools = await buildTools();
    const cache = getCacheTool(tools);

    // Pack with a 10ms TTL so it expires immediately
    await cache.handler({
      op: "pack",
      patterns: [`@${join(tmpDir, "alpha.txt")}`],
      ttl_ms: 10,
    });

    // Wait for TTL to expire
    await new Promise((r) => setTimeout(r, 50));

    const cleanupResult = await cache.handler({ op: "cleanup" });
    expect(cleanupResult.isError).toBeFalsy();
    const data = parseText(cleanupResult);
    expect(data.removed).toBeGreaterThanOrEqual(1);

    // Global status should show 0 entries
    const statusResult = await cache.handler({ op: "status" });
    const status = parseText(statusResult);
    expect(status.entries).toBe(0);
  });
});
