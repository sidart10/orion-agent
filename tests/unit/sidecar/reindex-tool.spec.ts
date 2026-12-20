/**
 * R9 (Phase 8) — the `reindex` MCP tool.
 *
 * The capture sink (`orion para capture-resource`) runs in the CLI, which has
 * NO bridge to the in-process reindex queue, so it returns `needsReindex: true`
 * and stops. The capture SKILLS close that seam by calling the `reindex` tool —
 * which DOES have the invoke bridge — with the path the sink wrote. This tool
 * mirrors the VAL-003 enqueue-only `index_path` signal the `remember` tool
 * fires (see agent-memory-write-tool.spec.ts).
 *
 * Covers:
 *   (a) the tool is registered on the orion server (so BOTH engines bridge it)
 *   (b) the handler fires `invoke('index_path', {path, source, entityType})`
 *   (c) enqueued:false reports a "signal sent / queue not ready" message
 *   (d) a missing/empty path is rejected WITHOUT calling the bridge
 *   (e) a missing invoke bridge degrades gracefully (no throw)
 *   (f) fail-soft: a rejecting bridge yields an error result, never a throw
 *
 * Harness mirrors agent-memory-write-tool.spec.ts (mock tool() captures
 * name + handler; mock createSdkMcpServer; invoke is a spy).
 */

import { describe, it, expect, vi } from "vitest";

import { createMemoryMcpServer } from "../../../src-tauri/sidecar/memory/tools.mjs";

interface ToolDef {
  name: string;
  handler: (input: Record<string, unknown>) => Promise<{
    content: Array<{ type: string; text: string }>;
    isError?: boolean;
  }>;
}

function createMockDeps(extra: Record<string, unknown> = {}) {
  const tools: ToolDef[] = [];
  const mockTool = (
    name: string,
    _description: string,
    _schema: unknown,
    handler: ToolDef["handler"],
  ) => {
    const toolDef = { name, handler };
    tools.push(toolDef);
    return toolDef;
  };
  const mockCreateSdkMcpServer = (config: { name: string; tools: unknown[] }) => ({
    ...config,
    _type: "mock-mcp-server",
  });
  const invoke = vi.fn();
  return {
    deps: {
      tool: mockTool,
      createSdkMcpServer: mockCreateSdkMcpServer,
      log: vi.fn(),
      invoke,
      getConversationId: () => "conv-123",
      ...extra,
    },
    tools,
    invoke,
  };
}

function getHandler(tools: ToolDef[], name: string): ToolDef["handler"] {
  const t = tools.find((x) => x.name === name);
  if (!t) throw new Error(`tool ${name} not found`);
  return t.handler;
}

describe("R9 — reindex MCP tool", () => {
  it("(a) registers the `reindex` tool on the orion server (both engines bridge it)", () => {
    const { deps, tools } = createMockDeps();
    createMemoryMcpServer(deps);
    expect(tools.some((t) => t.name === "reindex")).toBe(true);
  });

  it("(b) the handler fires the enqueue-only index_path signal for the given path", async () => {
    const { deps, tools, invoke } = createMockDeps();
    invoke.mockResolvedValue({ enqueued: true, path: "/v/Resources/bookmark/x.md" });
    createMemoryMcpServer(deps);
    const handler = getHandler(tools, "reindex");
    const result = await handler({ path: "/v/Resources/bookmark/x.md" });

    expect(result.isError).toBeFalsy();
    expect(result.content[0].text).toContain("searchable");

    const call = invoke.mock.calls.find((c) => c[0] === "index_path");
    expect(call, "reindex must signal index_path").toBeTruthy();
    const args = call![1] as { path: string; source: string; entityType: string };
    expect(args.path).toBe("/v/Resources/bookmark/x.md");
    expect(args.source).toBe("capture");
    expect(args.entityType).toBe("resource");
  });

  it("(c) reports 'queue not ready' (still success) when enqueued is false", async () => {
    const { deps, tools, invoke } = createMockDeps();
    invoke.mockResolvedValue({ enqueued: false, path: "/v/Resources/note/y.md" });
    createMemoryMcpServer(deps);
    const handler = getHandler(tools, "reindex");
    const result = await handler({ path: "/v/Resources/note/y.md" });

    expect(result.isError).toBeFalsy();
    expect(result.content[0].text).toContain("next reindex");
  });

  it("(d) rejects a missing/empty path WITHOUT calling the bridge", async () => {
    const { deps, tools, invoke } = createMockDeps();
    createMemoryMcpServer(deps);
    const handler = getHandler(tools, "reindex");

    const empty = await handler({ path: "" });
    expect(empty.isError).toBe(true);
    const missing = await handler({});
    expect(missing.isError).toBe(true);

    expect(invoke.mock.calls.some((c) => c[0] === "index_path")).toBe(false);
  });

  it("(e) degrades gracefully when no invoke bridge is threaded (no throw)", async () => {
    const { deps, tools } = createMockDeps({ invoke: undefined });
    createMemoryMcpServer(deps);
    const handler = getHandler(tools, "reindex");
    const result = await handler({ path: "/v/Resources/bookmark/z.md" });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("next reindex");
  });

  it("(f) fail-soft: a rejecting bridge yields an error result, never a throw", async () => {
    const { deps, tools, invoke } = createMockDeps();
    invoke.mockRejectedValue(new Error("bridge down"));
    createMemoryMcpServer(deps);
    const handler = getHandler(tools, "reindex");
    const result = await handler({ path: "/v/Resources/bookmark/z.md" });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("bridge down");
    expect(result.content[0].text).toContain("saved");
  });

  // R9 follow-up (Phase 8): `scope: "entity"` makes a create-entity resource
  // searchable. A folder-entity's correct reindex target is the BUNDLE DIRECTORY
  // (manifest + body), so the handler resolves a `_meta.yaml`/`index.md` path to
  // its directory (mirroring Rust bundle_dir_for_reindex) and tags it
  // `source: "para"` — the queue's recursive walk then indexes the whole bundle.

  it("(g) scope:'entity' enqueues the bundle DIRECTORY verbatim, tagged source:'para'", async () => {
    const { deps, tools, invoke } = createMockDeps();
    invoke.mockResolvedValue({ enqueued: true, path: "/v/Resources/launch-notes" });
    createMemoryMcpServer(deps);
    const handler = getHandler(tools, "reindex");
    const result = await handler({ path: "/v/Resources/launch-notes", scope: "entity" });

    expect(result.isError).toBeFalsy();
    const call = invoke.mock.calls.find((c) => c[0] === "index_path");
    const args = call![1] as { path: string; source: string; entityType: string };
    expect(args.path).toBe("/v/Resources/launch-notes"); // dir passes through
    expect(args.source).toBe("para");
    expect(args.entityType).toBe("resource");
  });

  it("(h) scope:'entity' resolves a `_meta.yaml` path to its bundle directory", async () => {
    const { deps, tools, invoke } = createMockDeps();
    invoke.mockResolvedValue({ enqueued: true, path: "/v/Resources/launch-notes" });
    createMemoryMcpServer(deps);
    const handler = getHandler(tools, "reindex");
    await handler({ path: "/v/Resources/launch-notes/_meta.yaml", scope: "entity" });

    const call = invoke.mock.calls.find((c) => c[0] === "index_path");
    const args = call![1] as { path: string; source: string };
    expect(args.path).toBe("/v/Resources/launch-notes"); // _meta.yaml stripped
    expect(args.source).toBe("para");
  });

  it("(i) scope:'entity' resolves an `index.md` path to its bundle directory", async () => {
    const { deps, tools, invoke } = createMockDeps();
    invoke.mockResolvedValue({ enqueued: true, path: "/v/Resources/launch-notes" });
    createMemoryMcpServer(deps);
    const handler = getHandler(tools, "reindex");
    await handler({ path: "/v/Resources/launch-notes/index.md", scope: "entity" });

    const call = invoke.mock.calls.find((c) => c[0] === "index_path");
    const args = call![1] as { path: string };
    expect(args.path).toBe("/v/Resources/launch-notes"); // index.md stripped
  });

  it("(j) explicit scope:'file' keeps the verbatim-path / source:'capture' behavior", async () => {
    const { deps, tools, invoke } = createMockDeps();
    invoke.mockResolvedValue({ enqueued: true, path: "/v/Resources/bookmark/x.md" });
    createMemoryMcpServer(deps);
    const handler = getHandler(tools, "reindex");
    // A file path that ends in neither manifest name is NEVER bundle-resolved,
    // even under entity scope — guard that 'file' is the default + passes through.
    await handler({ path: "/v/Resources/bookmark/x.md", scope: "file" });

    const call = invoke.mock.calls.find((c) => c[0] === "index_path");
    const args = call![1] as { path: string; source: string };
    expect(args.path).toBe("/v/Resources/bookmark/x.md");
    expect(args.source).toBe("capture");
  });
});
