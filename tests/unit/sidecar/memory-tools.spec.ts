/**
 * Memory MCP Tool Tests
 *
 * Tests the tool factory function that creates recall, remember, and user_profile
 * MCP tools. Uses mock invoke to verify IPC contract.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock dependencies matching canvas-tools.mjs pattern
function createMockDeps() {
  const tools: Array<{
    name: string;
    handler: (input: Record<string, unknown>) => Promise<unknown>;
  }> = [];

  const mockTool = (
    name: string,
    _description: string,
    schema: unknown,
    handler: (input: Record<string, unknown>) => Promise<unknown>,
  ) => {
    // Validate schema is a Zod object (has safeParseAsync) — catches string shorthand regressions
    if (
      schema &&
      typeof schema === "object" &&
      typeof (schema as any).safeParseAsync !== "function"
    ) {
      throw new Error(
        `Tool "${name}" schema must be a z.object() instance. Got: ${JSON.stringify(schema).substring(0, 100)}`,
      );
    }
    const toolDef = { name, handler };
    tools.push(toolDef);
    return toolDef;
  };

  const mockCreateSdkMcpServer = (config: {
    name: string;
    version: string;
    tools: unknown[];
  }) => ({
    ...config,
    _type: "mock-mcp-server",
  });

  return {
    tool: mockTool,
    createSdkMcpServer: mockCreateSdkMcpServer,
    log: vi.fn(),
    invoke: vi.fn(),
    tools, // for test access
  };
}

/** Get a tool handler by name from the created server */
function getToolHandler(
  deps: ReturnType<typeof createMockDeps>,
  toolName: string,
) {
  const toolDef = deps.tools.find((t) => t.name === toolName);
  if (!toolDef) throw new Error(`Tool ${toolName} not found`);
  return toolDef.handler;
}

describe("Memory MCP Tools", () => {
  let deps: ReturnType<typeof createMockDeps>;

  beforeEach(async () => {
    vi.clearAllMocks();
    deps = createMockDeps();
    const { createMemoryMcpServer } =
      await import("../../../src-tauri/sidecar/memory/tools.mjs");
    createMemoryMcpServer(deps);
  });

  // T10: createMemoryMcpServer Returns Valid MCP Server Config
  // IMPL-006 bumped the count from 10 -> 11 with the addition of proactive_context.
  // Later phases registered session read + cross-project feed tools (17 total).
  // IMPL-W1-B bumped the count to 18 with the addition of knowledge_graph.
  // Phase 3a (MEM-01) bumped the count to 19 with the `remember` write tool
  // (per-agent MARKDOWN accumulation — NOT memory_chunks).
  // R9 (Phase 8) bumped the count to 20 with the `reindex` tool (enqueue-only
  // index_path signal for CLI-captured files; see reindex-tool.spec.ts).
  it("MEM-TOOL-010: creates MCP server with 20 tools (incl. knowledge_graph, remember, reindex)", () => {
    // Count = all tool() definitions (incl. always-defined spawn_session), not the
    // gated array. recall + knowledge_insights removed 2026-05-28 (20 → 18 defs);
    // remember re-added 2026-06-17 (18 → 19 defs); reindex added 2026-06-20 (19 → 20 defs).
    expect(deps.tools).toHaveLength(20);

    const toolNames = deps.tools.map((t) => t.name);
    // Memory tools
    expect(toolNames).toContain("knowledge_search");
    expect(toolNames).toContain("remember"); // Phase 3a (MEM-01) — markdown write
    expect(toolNames).toContain("reindex"); // R9 (Phase 8) — enqueue-only index_path signal
    expect(toolNames).toContain("user_profile");
    expect(toolNames).toContain("select_project");
    expect(toolNames).toContain("proactive_context"); // IMPL-006 (this phase)
    // PARA tools (Phase 3)
    expect(toolNames).toContain("query_para");
    expect(toolNames).toContain("manage_task");
    expect(toolNames).toContain("manage_entity");
    expect(toolNames).toContain("link_entities");
    expect(toolNames).toContain("knowledge_graph"); // IMPL-W1-B
    expect(toolNames).toContain("manage_inbox");
    // Session read tools REMOVED in Phase 6 (migrated to CLI)
    expect(toolNames).not.toContain("sessions_list");
    expect(toolNames).not.toContain("session_history");
    expect(toolNames).not.toContain("session_context");
  });

  // T11: knowledge_search Tool Invokes memory_search with Correct Args
  describe("knowledge_search tool", () => {
    it("MEM-TOOL-011: invokes memory_search with correct arguments", async () => {
      deps.invoke.mockResolvedValue([
        {
          chunkId: "chk_abc_0",
          source: "learning",
          snippet: "User prefers dark mode",
          score: 0.85,
          path: null,
          entityId: null,
        },
      ]);

      const handler = getToolHandler(deps, "knowledge_search");
      const result = await handler({
        query: "dark mode preferences",
        maxResults: 5,
        source: "all",
      });

      expect(deps.invoke).toHaveBeenCalledWith("memory_search", {
        query: "dark mode preferences",
        maxResults: 5,
        source: undefined, // 'all' maps to undefined (no filter)
        entityId: undefined,
      });

      const text = (result as { content: Array<{ text: string }> }).content[0]
        .text;
      expect(text).toContain("dark mode");
      expect(text).toContain("score: 0.85");
    });

    // T12: knowledge_search Tool Returns "No memories" for Empty Results
    it("MEM-TOOL-012: returns no-memories message for empty results", async () => {
      deps.invoke.mockResolvedValue([]);

      const handler = getToolHandler(deps, "knowledge_search");
      const result = await handler({
        query: "something never stored",
        maxResults: 5,
        source: "all",
      });

      expect(result).toEqual({
        content: [{ type: "text", text: "No relevant memories found." }],
      });
    });

    // IMPL-008: includeRelated flag must forward through to memory_search invoke.
    // camelCase at the JS boundary; memory_invoke.rs maps it to SearchFilters.include_related.
    it("MEM-TOOL-013: forwards includeRelated to memory_search invoke payload", async () => {
      deps.invoke.mockResolvedValue([
        {
          chunkId: "chk_primary",
          source: "para",
          snippet: "primary hit",
          score: 0.5,
          path: null,
          entityId: "proj_alpha",
        },
      ]);

      const handler = getToolHandler(deps, "knowledge_search");
      await handler({
        query: "wiki alpha",
        maxResults: 5,
        source: "para",
        includeRelated: true,
      });

      expect(deps.invoke).toHaveBeenCalledWith(
        "memory_search",
        expect.objectContaining({
          query: "wiki alpha",
          maxResults: 5,
          source: "para",
          includeRelated: true,
        }),
      );
    });
  });

  // remember tool REMOVED — write operations moved to CLI: `orion knowledge store`

  // T15: user_profile Tool Combines Search + Type Query
  describe("user_profile tool", () => {
    it("MEM-TOOL-015: combines search and type-based query", async () => {
      // user_profile calls both in parallel via Promise.all
      deps.invoke
        .mockResolvedValueOnce([
          // memory_get_by_type
          {
            id: "chk_2",
            text: "Uses bun",
            memoryType: "USER_PREFERENCE",
            createdAt: "2026-02-11",
          },
        ])
        .mockResolvedValueOnce([
          // memory_search
          {
            chunkId: "chk_1",
            source: "learning",
            snippet: "Prefers dark mode",
            score: 0.8,
          },
        ]);

      const handler = getToolHandler(deps, "user_profile");
      const result = await handler({});

      // Should call memory_get_by_type for USER_PREFERENCE
      expect(deps.invoke).toHaveBeenCalledWith(
        "memory_get_by_type",
        expect.objectContaining({
          memoryType: "USER_PREFERENCE",
        }),
      );

      // Should call memory_search for broad context
      expect(deps.invoke).toHaveBeenCalledWith(
        "memory_search",
        expect.objectContaining({
          query: expect.any(String),
          source: "learning",
        }),
      );

      // Result should be a CallToolResult object
      expect(typeof result).toBe("object");
      const text = (result as { content: Array<{ text: string }> }).content[0]
        .text;
      expect(text.length).toBeGreaterThan(0);
    });

    // T16: user_profile Tool Returns Graceful Message When Empty
    it("MEM-TOOL-016: returns empty profile gracefully", async () => {
      deps.invoke.mockResolvedValue([]);

      const handler = getToolHandler(deps, "user_profile");
      const result = await handler({});

      expect(typeof result).toBe("object");
      const text = (result as { content: Array<{ text: string }> }).content[0]
        .text;
      expect(text.toLowerCase()).toMatch(/no|empty|not yet|none/);
    });
  });

  // Session read tool tests (sessions_list, session_history, session_context) REMOVED in Phase 6.
  // Migrated to CLI: `orion session list|history|context`.
  // CLI tests are in tests/unit/cli/session-cli.spec.ts.

  // IMPL-006: proactive_context — read-only wrapper over memory_search + memory_edge_query.
  describe("proactive_context tool", () => {
    it("MEM-TOOL-020: rejects input with missing required `context` field", async () => {
      // Find the tool registration by its name — we need the schema it was
      // created with, not just the handler. Re-import the factory to get
      // access to the raw Zod schema by hooking into a custom mockTool.
      const capturedSchemas: Array<{ name: string; schema: unknown }> = [];
      const customMockTool = (
        name: string,
        _description: string,
        schema: unknown,
        handler: (input: Record<string, unknown>) => Promise<unknown>,
      ) => {
        capturedSchemas.push({ name, schema });
        return { name, handler };
      };
      const customDeps = {
        tool: customMockTool,
        createSdkMcpServer: (c: {
          name: string;
          version: string;
          tools: unknown[];
        }) => ({ ...c, _type: "mock-mcp-server" }),
        log: vi.fn(),
        invoke: vi.fn(),
      };
      const { createMemoryMcpServer } =
        await import("../../../src-tauri/sidecar/memory/tools.mjs");
      createMemoryMcpServer(customDeps);

      const entry = capturedSchemas.find((s) => s.name === "proactive_context");
      expect(entry).toBeDefined();
      const schema = entry!.schema as {
        safeParseAsync: (v: unknown) => Promise<{ success: boolean }>;
      };

      // Missing `context` — must fail validation.
      const missing = await schema.safeParseAsync({});
      expect(missing.success).toBe(false);

      // Empty `context` (min(1)) — must also fail.
      const empty = await schema.safeParseAsync({ context: "" });
      expect(empty.success).toBe(false);

      // Valid input — must succeed.
      const ok = await schema.safeParseAsync({ context: "hello world" });
      expect(ok.success).toBe(true);
    });

    it("MEM-TOOL-021: invokes memory_search with tokenized keywords + activeEntityId", async () => {
      // Dispatch invoke by command name so handler's optional second call
      // (memory_edge_query) would also be routed correctly, but with
      // includeRelated omitted we should only ever see memory_search.
      deps.invoke.mockImplementation(async (cmd: string) => {
        if (cmd === "memory_search") {
          return [
            {
              chunkId: "chk_auth_01",
              source: "para",
              snippet: "Notes on authentication patterns used in Orion.",
              score: 0.77,
              path: "/Orion/vaults/uid/Projects/orion/auth.md",
              entityId: "proj_orion",
            },
          ];
        }
        throw new Error(`unexpected invoke: ${cmd}`);
      });

      const handler = getToolHandler(deps, "proactive_context");
      const result = await handler({
        context: "user asked about auth patterns",
        activeEntityId: "proj_orion",
      });

      // memory_search called exactly once.
      const searchCalls = deps.invoke.mock.calls.filter(
        (c: unknown[]) => c[0] === "memory_search",
      );
      expect(searchCalls).toHaveLength(1);

      const [, args] = searchCalls[0] as [string, Record<string, unknown>];
      // Tokenizer drops "user", "asked", "about" are NOT all stopwords —
      // "user" and "asked" survive (>= 3 chars, not in STOPWORDS),
      // "about" — is NOT in this tool's small stopword set, so it also
      // survives. "auth" and "patterns" survive. Order preserved.
      expect(args.query).toBe("user asked about auth patterns");
      expect(args.entityId).toBe("proj_orion");
      expect(args.maxResults).toBe(10);
      expect(args.includeConsolidations).toBe(true);

      // memory_edge_query NOT called when includeRelated is absent.
      const edgeCalls = deps.invoke.mock.calls.filter(
        (c: unknown[]) => c[0] === "memory_edge_query",
      );
      expect(edgeCalls).toHaveLength(0);

      // Output contains the hit snippet and individual keywords in the header.
      const text = (result as { content: Array<{ text: string }> }).content[0]
        .text;
      expect(text).toContain("authentication patterns");
      expect(text).toContain("keywords:");
      expect(text).toContain("auth"); // survives tokenization
      expect(text).toContain("patterns"); // survives tokenization
    });

    it("MEM-TOOL-022: with includeRelated=true, invokes memory_edge_query for top hit's entity_id", async () => {
      deps.invoke.mockImplementation(
        async (cmd: string, args: Record<string, unknown>) => {
          if (cmd === "memory_search") {
            return [
              {
                chunkId: "chk_top",
                source: "para",
                snippet: "Root hit about the orion project.",
                score: 0.9,
                path: null,
                entityId: "proj_orion",
              },
            ];
          }
          if (cmd === "memory_edge_query") {
            // Verify the invoke was called with the top hit's entity_id.
            expect(args.entityId).toBe("proj_orion");
            return [
              {
                fromId: "proj_orion",
                toId: "res_api_docs",
                edgeType: "related_to",
                strength: 0.72,
                source: "inferred",
                conversationId: null,
                createdAt: "2026-04-17T00:00:00Z",
                updatedAt: "2026-04-17T00:00:00Z",
              },
            ];
          }
          throw new Error(`unexpected invoke: ${cmd}`);
        },
      );

      const handler = getToolHandler(deps, "proactive_context");
      const result = await handler({
        context: "project orion memory architecture",
        includeRelated: true,
      });

      // Both commands invoked.
      const searchCalls = deps.invoke.mock.calls.filter(
        (c: unknown[]) => c[0] === "memory_search",
      );
      const edgeCalls = deps.invoke.mock.calls.filter(
        (c: unknown[]) => c[0] === "memory_edge_query",
      );
      expect(searchCalls).toHaveLength(1);
      expect(edgeCalls).toHaveLength(1);

      // memory_edge_query got the top hit's entity_id.
      const [, edgeArgs] = edgeCalls[0] as [string, Record<string, unknown>];
      expect(edgeArgs.entityId).toBe("proj_orion");

      // Output text contains the neighbor's to_id.
      const text = (result as { content: Array<{ text: string }> }).content[0]
        .text;
      expect(text).toContain("res_api_docs");
      expect(text).toContain("Related (1-hop");
    });
  });
});
