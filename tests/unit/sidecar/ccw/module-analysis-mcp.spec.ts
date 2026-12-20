/**
 * module-analysis MCP tools integration test.
 *
 * Tests get_modules_by_depth, classify_folders, and detect_changed_modules
 * tool registration and handlers via the createOrionToolsMcpServer factory.
 * Uses a tmpdir fixture with a small dir tree.
 */

import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { mkdirSync, writeFileSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { randomUUID } from "crypto";

let tmpDir: string;

beforeAll(() => {
  tmpDir = join(tmpdir(), `module-analysis-test-${randomUUID().slice(0, 8)}`);
  mkdirSync(join(tmpDir, "src", "components"), { recursive: true });
  mkdirSync(join(tmpDir, "tests"), { recursive: true });
  mkdirSync(join(tmpDir, "docs"), { recursive: true });
  writeFileSync(join(tmpDir, "src", "index.ts"), "export const x = 1;\n");
  writeFileSync(
    join(tmpDir, "src", "components", "Button.tsx"),
    "export const Button = () => null;\n",
  );
  writeFileSync(
    join(tmpDir, "tests", "foo.spec.ts"),
    "import { x } from '../src/index';\n",
  );
  writeFileSync(join(tmpDir, "docs", "README.md"), "# Docs\n");
});

afterAll(() => {
  try {
    rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

/** Build tools array from the real server factory. */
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
    getRequestId: () => "req-test",
    ...overrides,
  });
  return tools;
}

// ── get_modules_by_depth ─────────────────────────────────────────────────────

describe("get_modules_by_depth MCP tool", () => {
  it("is registered in the tools list", async () => {
    const tools = await buildTools();
    expect(tools.find((t) => t.name === "get_modules_by_depth")).toBeDefined();
  });

  it("has readOnly: true annotation", async () => {
    const tools = await buildTools();
    const t = tools.find((t) => t.name === "get_modules_by_depth");
    expect(t?.annotations).toMatchObject({
      readOnly: true,
      destructive: false,
    });
  });

  it("returns valid JSON with module list for tmpDir", async () => {
    const tools = await buildTools();
    const t = tools.find((t) => t.name === "get_modules_by_depth")!;
    const result = await t.handler({ path: tmpDir, format: "json" });

    expect(result.isError).toBeFalsy();
    expect(result.content).toHaveLength(1);
    expect(result.content[0].type).toBe("text");

    const parsed = JSON.parse(result.content[0].text);
    expect(typeof parsed.total_modules).toBe("number");
    expect(parsed.total_modules).toBeGreaterThan(0);
  });

  it("returns isError: true for nonexistent path", async () => {
    const tools = await buildTools();
    const t = tools.find((t) => t.name === "get_modules_by_depth")!;
    const result = await t.handler({
      path: join(tmpDir, "does-not-exist"),
    });
    expect(result.isError).toBe(true);
  });
});

// ── classify_folders ─────────────────────────────────────────────────────────

describe("classify_folders MCP tool", () => {
  it("is registered in the tools list", async () => {
    const tools = await buildTools();
    expect(tools.find((t) => t.name === "classify_folders")).toBeDefined();
  });

  it("has readOnly: true annotation", async () => {
    const tools = await buildTools();
    const t = tools.find((t) => t.name === "classify_folders");
    expect(t?.annotations).toMatchObject({
      readOnly: true,
      destructive: false,
    });
  });

  it("returns valid JSON classification for tmpDir", async () => {
    const tools = await buildTools();
    const t = tools.find((t) => t.name === "classify_folders")!;
    const result = await t.handler({ path: tmpDir });

    expect(result.isError).toBeFalsy();
    expect(result.content[0].type).toBe("text");

    const parsed = JSON.parse(result.content[0].text);
    expect(typeof parsed.total).toBe("number");
    expect(parsed.by_type).toBeDefined();
    expect(typeof parsed.by_type.code).toBe("number");
  });

  it("returns isError: true for nonexistent path", async () => {
    const tools = await buildTools();
    const t = tools.find((t) => t.name === "classify_folders")!;
    const result = await t.handler({ path: join(tmpDir, "ghost-dir") });
    expect(result.isError).toBe(true);
  });
});

// ── detect_changed_modules ───────────────────────────────────────────────────

describe("detect_changed_modules MCP tool", () => {
  it("is registered in the tools list", async () => {
    const tools = await buildTools();
    expect(
      tools.find((t) => t.name === "detect_changed_modules"),
    ).toBeDefined();
  });

  it("has readOnly: true annotation", async () => {
    const tools = await buildTools();
    const t = tools.find((t) => t.name === "detect_changed_modules");
    expect(t?.annotations).toMatchObject({
      readOnly: true,
      destructive: false,
    });
  });

  it("returns valid JSON result for tmpDir (mtime fallback when no git)", async () => {
    const tools = await buildTools();
    const t = tools.find((t) => t.name === "detect_changed_modules")!;
    const result = await t.handler({ path: tmpDir, format: "paths" });

    expect(result.isError).toBeFalsy();
    expect(result.content[0].type).toBe("text");

    const parsed = JSON.parse(result.content[0].text);
    // mtime fallback or empty-change case — both have these fields
    expect(typeof parsed.changed_files_count).toBe("number");
    expect(typeof parsed.affected_modules_count).toBe("number");
    expect(Array.isArray(parsed.results)).toBe(true);
  });

  it("returns isError: true for nonexistent path", async () => {
    const tools = await buildTools();
    const t = tools.find((t) => t.name === "detect_changed_modules")!;
    const result = await t.handler({
      path: join(tmpDir, "not-a-real-dir"),
    });
    expect(result.isError).toBe(true);
  });
});
