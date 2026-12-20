/**
 * read_outline MCP tool integration test.
 *
 * Tests the read_outline tool registration and handler via the
 * createOrionToolsMcpServer factory, using a tmpdir fixture.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdirSync, writeFileSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { randomUUID } from "crypto";

let tmpDir: string;

beforeEach(() => {
  tmpDir = join(tmpdir(), `ccw-outline-mcp-test-${randomUUID().slice(0, 8)}`);
  mkdirSync(tmpDir, { recursive: true });
});

afterEach(() => {
  try {
    rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

async function buildServer(overrides: Record<string, unknown> = {}) {
  const tools: Array<{
    name: string;
    handler: (input: any) => Promise<any>;
    annotations?: unknown;
  }> = [];
  const tool = (
    name: string,
    _desc: string,
    _schema: unknown,
    handler: (input: any) => Promise<any>,
    opts?: { annotations?: unknown },
  ) => {
    const entry = { name, handler, annotations: opts?.annotations };
    tools.push(entry);
    return entry;
  };
  const createSdkMcpServer = (config: any) => ({ ...config, tools });

  const { createOrionToolsMcpServer } = await vi.importActual<any>(
    "../../../../src-tauri/sidecar/ccw/orion-tools-mcp-server.mjs",
  );

  createOrionToolsMcpServer({
    log: vi.fn(),
    tool,
    createSdkMcpServer,
    cwd: tmpDir,
    getRequestId: () => "test-req",
    ...overrides,
  });

  return tools;
}

describe("read_outline MCP tool", () => {
  it("is registered in the tools list", async () => {
    const { createOrionToolsMcpServer } =
      await import("../../../../src-tauri/sidecar/ccw/orion-tools-mcp-server.mjs");
    const tools: any[] = [];
    createOrionToolsMcpServer({
      log: vi.fn(),
      tool: (
        name: string,
        _d: string,
        _s: unknown,
        handler: any,
        opts?: any,
      ) => {
        const t = { name, handler, annotations: opts?.annotations };
        tools.push(t);
        return t;
      },
      createSdkMcpServer: (cfg: any) => cfg,
      cwd: tmpDir,
      getRequestId: () => "req-test",
    });

    const outlineTool = tools.find((t) => t.name === "read_outline");
    expect(outlineTool).toBeDefined();
  });

  it("has readOnly: true annotation", async () => {
    const { createOrionToolsMcpServer } =
      await import("../../../../src-tauri/sidecar/ccw/orion-tools-mcp-server.mjs");
    const tools: any[] = [];
    createOrionToolsMcpServer({
      log: vi.fn(),
      tool: (
        name: string,
        _d: string,
        _s: unknown,
        handler: any,
        opts?: any,
      ) => {
        const t = { name, handler, annotations: opts?.annotations };
        tools.push(t);
        return t;
      },
      createSdkMcpServer: (cfg: any) => cfg,
      cwd: tmpDir,
      getRequestId: () => "req-test",
    });

    const outlineTool = tools.find((t) => t.name === "read_outline");
    expect(outlineTool?.annotations).toMatchObject({
      readOnly: true,
      destructive: false,
    });
  });

  it("returns non-empty JSON outline for a .ts fixture file", async () => {
    const fixture = join(tmpDir, "sample.ts");
    writeFileSync(
      fixture,
      [
        "/** A simple class */",
        "export class MyService {",
        "  greet(name: string): string {",
        "    return `Hello ${name}`;",
        "  }",
        "}",
        "",
        "export function helper(): void {}",
      ].join("\n"),
    );

    const { createOrionToolsMcpServer } =
      await import("../../../../src-tauri/sidecar/ccw/orion-tools-mcp-server.mjs");
    const tools: any[] = [];
    createOrionToolsMcpServer({
      log: vi.fn(),
      tool: (
        name: string,
        _d: string,
        _s: unknown,
        handler: any,
        opts?: any,
      ) => {
        const t = { name, handler, annotations: opts?.annotations };
        tools.push(t);
        return t;
      },
      createSdkMcpServer: (cfg: any) => cfg,
      cwd: tmpDir,
      getRequestId: () => "req-test",
    });

    const outlineTool = tools.find((t) => t.name === "read_outline");
    const result = await outlineTool.handler({ path: fixture });

    // Must be CallToolResult shape
    expect(result.content).toHaveLength(1);
    expect(result.content[0].type).toBe("text");
    expect(result.isError).toBeFalsy();

    // Must parse as valid JSON with symbols
    const outline = JSON.parse(result.content[0].text);
    expect(outline.symbols).toBeDefined();
    expect(Array.isArray(outline.symbols)).toBe(true);
    expect(outline.symbols.length).toBeGreaterThan(0);
    expect(outline.totalSymbols).toBeGreaterThan(0);
  }, 30_000); // WASM init can be slow on first load

  it("returns error for unsupported file type", async () => {
    const fixture = join(tmpDir, "file.txt");
    writeFileSync(fixture, "plain text");

    const { createOrionToolsMcpServer } =
      await import("../../../../src-tauri/sidecar/ccw/orion-tools-mcp-server.mjs");
    const tools: any[] = [];
    createOrionToolsMcpServer({
      log: vi.fn(),
      tool: (
        name: string,
        _d: string,
        _s: unknown,
        handler: any,
        opts?: any,
      ) => {
        const t = { name, handler, annotations: opts?.annotations };
        tools.push(t);
        return t;
      },
      createSdkMcpServer: (cfg: any) => cfg,
      cwd: tmpDir,
      getRequestId: () => "req-test",
    });

    const outlineTool = tools.find((t) => t.name === "read_outline");
    const result = await outlineTool.handler({ path: fixture });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Unsupported file type");
  });

  it("returns error for nonexistent path", async () => {
    const { createOrionToolsMcpServer } =
      await import("../../../../src-tauri/sidecar/ccw/orion-tools-mcp-server.mjs");
    const tools: any[] = [];
    createOrionToolsMcpServer({
      log: vi.fn(),
      tool: (
        name: string,
        _d: string,
        _s: unknown,
        handler: any,
        opts?: any,
      ) => {
        const t = { name, handler, annotations: opts?.annotations };
        tools.push(t);
        return t;
      },
      createSdkMcpServer: (cfg: any) => cfg,
      cwd: tmpDir,
      getRequestId: () => "req-test",
    });

    const outlineTool = tools.find((t) => t.name === "read_outline");
    const result = await outlineTool.handler({
      path: join(tmpDir, "does-not-exist.ts"),
    });

    expect(result.isError).toBe(true);
  });
});
