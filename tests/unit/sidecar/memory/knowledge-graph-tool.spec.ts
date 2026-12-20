/**
 * IMPL-W1-B — knowledge_graph MCP Tool Tests
 *
 * Covers the new `mcp__orion__knowledge_graph` tool registered in
 * `src-tauri/sidecar/memory/tools.mjs`. Two ops:
 *   - op='query' — 1-hop or 2-hop neighborhood over memory_edges.
 *   - op='link'  — upsert an edge with source forced to 'agent'.
 *
 * Uses mocked invoke/tool/createSdkMcpServer (same DI pattern as
 * memory-tools.spec.ts) to verify:
 *   1. link writes via memory_edge_upsert with correct argument shape.
 *   2. link forces source='agent' regardless of caller-supplied source.
 *   3. query with depth=1 returns direct neighbors.
 *   4. query with depth=2 returns 2-hop and deduplicates.
 *   5. query with edge_types filter drops non-matching edges.
 *   6. Invalid edge_type is rejected by Zod before the handler runs.
 *   7. Missing from_id on link op returns a structured error (no throw).
 *   8. Missing entity_id on query op returns a structured error (no throw).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

interface CapturedTool {
  name: string;
  schema: {
    safeParseAsync: (v: unknown) => Promise<{ success: boolean }>;
  };
  handler: (input: Record<string, unknown>) => Promise<unknown>;
  annotations?: Record<string, unknown>;
}

function createMockDeps() {
  const tools: CapturedTool[] = [];

  const mockTool = (
    name: string,
    _description: string,
    schema: unknown,
    handler: (input: Record<string, unknown>) => Promise<unknown>,
    options?: { annotations?: Record<string, unknown> },
  ) => {
    const toolDef: CapturedTool = {
      name,
      schema: schema as CapturedTool["schema"],
      handler,
      annotations: options?.annotations,
    };
    tools.push(toolDef);
    return toolDef;
  };

  const mockCreateSdkMcpServer = (config: {
    name: string;
    version: string;
    tools: unknown[];
  }) => ({ ...config, _type: "mock-mcp-server" });

  return {
    tool: mockTool,
    createSdkMcpServer: mockCreateSdkMcpServer,
    log: vi.fn(),
    invoke: vi.fn(),
    tools,
  };
}

function getTool(
  deps: ReturnType<typeof createMockDeps>,
  name: string,
): CapturedTool {
  const t = deps.tools.find((x) => x.name === name);
  if (!t) throw new Error(`Tool ${name} not found in mock server`);
  return t;
}

function extractJson(result: unknown): unknown {
  const r = result as { content: Array<{ text: string }>; isError?: boolean };
  return JSON.parse(r.content[0].text);
}

function isErrorResult(result: unknown): boolean {
  return Boolean((result as { isError?: boolean }).isError);
}

describe("knowledge_graph MCP tool (IMPL-W1-B)", () => {
  let deps: ReturnType<typeof createMockDeps>;

  beforeEach(async () => {
    vi.clearAllMocks();
    deps = createMockDeps();
    const { createMemoryMcpServer } =
      await import("../../../../src-tauri/sidecar/memory/tools.mjs");
    createMemoryMcpServer(deps);
  });

  describe("registration", () => {
    it("registers knowledge_graph under the orion server", () => {
      const t = deps.tools.find((x) => x.name === "knowledge_graph");
      expect(t).toBeDefined();
    });

    it("carries annotations { readOnly: false, destructive: false, openWorld: false }", () => {
      const t = getTool(deps, "knowledge_graph");
      expect(t.annotations).toEqual({
        readOnly: false,
        destructive: false,
        openWorld: false,
      });
    });
  });

  describe("op='link'", () => {
    it("writes via memory_edge_upsert with correct shape", async () => {
      deps.invoke.mockResolvedValue({
        fromId: "proj_alpha",
        toId: "res_handbook",
        edgeType: "references",
        upserted: true,
      });

      const t = getTool(deps, "knowledge_graph");
      const result = await t.handler({
        op: "link",
        from_id: "proj_alpha",
        to_id: "res_handbook",
        edge_type: "references",
        strength: 0.7,
        conversation_id: "conv_123",
      });

      expect(deps.invoke).toHaveBeenCalledWith("memory_edge_upsert", {
        fromId: "proj_alpha",
        toId: "res_handbook",
        edgeType: "references",
        strength: 0.7,
        source: "agent",
        conversationId: "conv_123",
      });

      const body = extractJson(result) as {
        created: boolean;
        edge: Record<string, unknown>;
      };
      expect(body.created).toBe(true);
      expect(body.edge).toMatchObject({
        fromId: "proj_alpha",
        toId: "res_handbook",
        edgeType: "references",
        strength: 0.7,
        source: "agent",
      });
    });

    it("forces source='agent' regardless of caller-supplied source", async () => {
      deps.invoke.mockResolvedValue({ upserted: true });

      const t = getTool(deps, "knowledge_graph");
      // A prompt-injection-style attempt: caller tries to masquerade as 'user'.
      await t.handler({
        op: "link",
        from_id: "proj_x",
        to_id: "res_y",
        edge_type: "related_to",
        strength: 0.5,
        // NOTE: `source` is NOT in the tool's Zod schema, so Zod strips it on
        // parse. The handler also hardcodes 'agent' — belt-and-suspenders.
        source: "user",
      } as unknown as Record<string, unknown>);

      const callArgs = deps.invoke.mock.calls[0][1] as Record<string, unknown>;
      expect(callArgs.source).toBe("agent");
      expect(callArgs.source).not.toBe("user");
    });

    it("omits conversationId from the upsert payload when not provided", async () => {
      deps.invoke.mockResolvedValue({ upserted: true });

      const t = getTool(deps, "knowledge_graph");
      await t.handler({
        op: "link",
        from_id: "proj_x",
        to_id: "res_y",
        edge_type: "related_to",
        strength: 0.4,
      });

      const callArgs = deps.invoke.mock.calls[0][1] as Record<string, unknown>;
      expect("conversationId" in callArgs).toBe(false);
    });

    it("returns structured error when from_id is missing", async () => {
      const t = getTool(deps, "knowledge_graph");
      const result = await t.handler({
        op: "link",
        to_id: "res_y",
        edge_type: "related_to",
        strength: 0.5,
      });

      expect(isErrorResult(result)).toBe(true);
      expect(deps.invoke).not.toHaveBeenCalled();
      const text = (result as { content: Array<{ text: string }> }).content[0]
        .text;
      expect(text).toMatch(/requires from_id/i);
    });

    it("returns structured error when strength is missing", async () => {
      const t = getTool(deps, "knowledge_graph");
      const result = await t.handler({
        op: "link",
        from_id: "proj_x",
        to_id: "res_y",
        edge_type: "related_to",
      });

      expect(isErrorResult(result)).toBe(true);
      expect(deps.invoke).not.toHaveBeenCalled();
      const text = (result as { content: Array<{ text: string }> }).content[0]
        .text;
      expect(text).toMatch(/strength/i);
    });
  });

  describe("op='query'", () => {
    const hop1Rows = [
      {
        fromId: "proj_alpha",
        toId: "res_handbook",
        edgeType: "references",
        strength: 0.7,
        source: "agent",
        conversationId: null,
        createdAt: "2026-04-20T00:00:00Z",
        updatedAt: "2026-04-20T00:00:00Z",
      },
      {
        fromId: "proj_alpha",
        toId: "res_design",
        edgeType: "related_to",
        strength: 0.4,
        source: "yaml_sync",
        conversationId: null,
        createdAt: "2026-04-20T00:00:00Z",
        updatedAt: "2026-04-20T00:00:00Z",
      },
    ];

    it("depth=1 returns direct neighbors", async () => {
      deps.invoke.mockResolvedValue(hop1Rows);

      const t = getTool(deps, "knowledge_graph");
      const result = await t.handler({
        op: "query",
        entity_id: "proj_alpha",
      });

      expect(deps.invoke).toHaveBeenCalledTimes(1);
      expect(deps.invoke).toHaveBeenCalledWith("memory_edge_query", {
        entityId: "proj_alpha",
      });

      const body = extractJson(result) as {
        edges: Array<Record<string, unknown>>;
        entities: string[];
      };
      expect(body.edges).toHaveLength(2);
      expect(body.entities).toContain("proj_alpha");
      expect(body.entities).toContain("res_handbook");
      expect(body.entities).toContain("res_design");
    });

    it("depth=2 fans out and deduplicates by (fromId,toId,edgeType)", async () => {
      // Seed returns two neighbors. Each neighbor, when queried, returns one
      // extra edge plus one overlapping edge. The overlapping edge must appear
      // exactly once in the merged result.
      const hop2ForHandbook = [
        {
          fromId: "res_handbook",
          toId: "res_glossary",
          edgeType: "references",
          strength: 0.5,
          source: "agent",
          conversationId: null,
          createdAt: "2026-04-20",
          updatedAt: "2026-04-20",
        },
        // Overlap: same composite key as hop1Rows[0].
        {
          fromId: "proj_alpha",
          toId: "res_handbook",
          edgeType: "references",
          strength: 0.7,
          source: "agent",
          conversationId: null,
          createdAt: "2026-04-20",
          updatedAt: "2026-04-20",
        },
      ];
      const hop2ForDesign = [
        {
          fromId: "res_design",
          toId: "res_glossary",
          edgeType: "related_to",
          strength: 0.3,
          source: "inferred",
          conversationId: null,
          createdAt: "2026-04-20",
          updatedAt: "2026-04-20",
        },
      ];

      deps.invoke.mockImplementation(
        async (_cmd: string, args: Record<string, unknown>) => {
          if (args.entityId === "proj_alpha") return hop1Rows;
          if (args.entityId === "res_handbook") return hop2ForHandbook;
          if (args.entityId === "res_design") return hop2ForDesign;
          return [];
        },
      );

      const t = getTool(deps, "knowledge_graph");
      const result = await t.handler({
        op: "query",
        entity_id: "proj_alpha",
        depth: 2,
      });

      // 3 invokes: seed + 2 neighbors.
      expect(deps.invoke).toHaveBeenCalledTimes(3);

      const body = extractJson(result) as {
        edges: Array<{ fromId: string; toId: string; edgeType: string }>;
      };
      // Expected unique edges:
      //   (proj_alpha, res_handbook, references)       from hop1
      //   (proj_alpha, res_design, related_to)         from hop1
      //   (res_handbook, res_glossary, references)     from hop2
      //   (res_design, res_glossary, related_to)       from hop2
      // The overlapping (proj_alpha, res_handbook, references) must NOT dup.
      expect(body.edges).toHaveLength(4);
      const keys = body.edges.map((e) => `${e.fromId}|${e.toId}|${e.edgeType}`);
      expect(new Set(keys).size).toBe(4);
      expect(keys).toContain("proj_alpha|res_handbook|references");
      expect(keys).toContain("proj_alpha|res_design|related_to");
      expect(keys).toContain("res_handbook|res_glossary|references");
      expect(keys).toContain("res_design|res_glossary|related_to");
    });

    it("edge_types filter drops non-matching edges", async () => {
      deps.invoke.mockResolvedValue(hop1Rows);

      const t = getTool(deps, "knowledge_graph");
      const result = await t.handler({
        op: "query",
        entity_id: "proj_alpha",
        edge_types: ["references"],
      });

      const body = extractJson(result) as {
        edges: Array<{ edgeType: string }>;
      };
      expect(body.edges).toHaveLength(1);
      expect(body.edges[0].edgeType).toBe("references");
    });

    it("min_strength filter drops weak edges", async () => {
      deps.invoke.mockResolvedValue(hop1Rows);

      const t = getTool(deps, "knowledge_graph");
      const result = await t.handler({
        op: "query",
        entity_id: "proj_alpha",
        min_strength: 0.5,
      });

      const body = extractJson(result) as {
        edges: Array<{ strength: number }>;
      };
      expect(body.edges).toHaveLength(1);
      expect(body.edges[0].strength).toBeGreaterThanOrEqual(0.5);
    });

    it("depth=2 survives a sub-query failure (best-effort)", async () => {
      deps.invoke.mockImplementation(
        async (_cmd: string, args: Record<string, unknown>) => {
          if (args.entityId === "proj_alpha") return hop1Rows;
          if (args.entityId === "res_handbook")
            throw new Error("simulated sub-query failure");
          if (args.entityId === "res_design") return [];
          return [];
        },
      );

      const t = getTool(deps, "knowledge_graph");
      const result = await t.handler({
        op: "query",
        entity_id: "proj_alpha",
        depth: 2,
      });

      // Hop1 edges still present; hop2 failure is swallowed.
      expect(isErrorResult(result)).toBeFalsy();
      const body = extractJson(result) as {
        edges: Array<Record<string, unknown>>;
      };
      expect(body.edges).toHaveLength(2);
      expect(deps.log).toHaveBeenCalled();
    });

    it("returns structured error when entity_id is missing", async () => {
      const t = getTool(deps, "knowledge_graph");
      const result = await t.handler({ op: "query" });

      expect(isErrorResult(result)).toBe(true);
      expect(deps.invoke).not.toHaveBeenCalled();
      const text = (result as { content: Array<{ text: string }> }).content[0]
        .text;
      expect(text).toMatch(/requires entity_id/i);
    });
  });

  describe("schema validation", () => {
    it("rejects invalid edge_type before handler runs", async () => {
      const t = getTool(deps, "knowledge_graph");
      const parse = await t.schema.safeParseAsync({
        op: "link",
        from_id: "proj_x",
        to_id: "res_y",
        edge_type: "invalid_type", // not in the enum
        strength: 0.5,
      });
      expect(parse.success).toBe(false);
    });

    it("accepts all six allowed edge_type values", async () => {
      const t = getTool(deps, "knowledge_graph");
      const allowed = [
        "belongs_to",
        "depends_on",
        "references",
        "related_to",
        "spawned_from",
        "uses",
      ];
      for (const edge_type of allowed) {
        const parse = await t.schema.safeParseAsync({
          op: "link",
          from_id: "proj_x",
          to_id: "res_y",
          edge_type,
          strength: 0.5,
        });
        expect(parse.success).toBe(true);
      }
    });

    it("rejects strength outside [0, 1]", async () => {
      const t = getTool(deps, "knowledge_graph");
      const tooHigh = await t.schema.safeParseAsync({
        op: "link",
        from_id: "proj_x",
        to_id: "res_y",
        edge_type: "related_to",
        strength: 1.5,
      });
      expect(tooHigh.success).toBe(false);

      const tooLow = await t.schema.safeParseAsync({
        op: "link",
        from_id: "proj_x",
        to_id: "res_y",
        edge_type: "related_to",
        strength: -0.1,
      });
      expect(tooLow.success).toBe(false);
    });

    it("rejects depth values outside {1, 2}", async () => {
      const t = getTool(deps, "knowledge_graph");
      const parse = await t.schema.safeParseAsync({
        op: "query",
        entity_id: "proj_x",
        depth: 3,
      });
      expect(parse.success).toBe(false);
    });

    it("rejects unknown op values", async () => {
      const t = getTool(deps, "knowledge_graph");
      const parse = await t.schema.safeParseAsync({
        op: "delete",
        entity_id: "proj_x",
      });
      expect(parse.success).toBe(false);
    });
  });
});
