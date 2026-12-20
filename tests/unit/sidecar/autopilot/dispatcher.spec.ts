import { beforeEach, describe, expect, it, vi } from "vitest";
import { BACKGROUND_MODEL_DEFAULTS } from "../../../../src-tauri/sidecar/config/constants.mjs";

const hoisted = vi.hoisted(() => {
  const activeQueries = new Map<string, any>();
  const runStatus = new Map<string, { status: string }>();

  const updateStatus = vi.fn((taskRunId: string, status: string) => {
    runStatus.set(taskRunId, { status });
  });
  const getRun = vi.fn((taskRunId: string) => {
    return runStatus.get(taskRunId) || { status: "running" };
  });
  const completeRun = vi.fn((taskRunId: string, params: { status: string }) => {
    runStatus.set(taskRunId, { status: params.status });
  });

  return {
    activeQueries,
    runStatus,
    resolveAgent: vi.fn(),
    resolveAgentById: vi.fn(),
    routeModel: vi.fn(),
    // Phase 5b (lite-plan/mcp-proxy-model-gate-2026-04-29): default to false
    // (legacy bridged-37 surface) so existing dispatcher tests keep passing —
    // tests that need proxy-mode behavior can override per-case.
    isOpenAiResponsesModel: vi.fn(() => false),
    runPiAgentQuery: vi.fn(),
    runPiSession: vi.fn(),
    mintBackgroundRunPolicyContext: vi.fn((input: any) => ({
      __minted: true,
      policyIdentity: "bg-policy-autopilot",
      executionCwd: input?.containmentRoot,
      containmentRoot: input?.containmentRoot,
      userAvailable: false,
      accessMode: "sandboxed",
      activeRules: input?.activeRules ?? [],
    })),
    buildBackgroundCanUseTool: vi.fn(() => vi.fn(async () => ({ behavior: "deny" }))),
    runClaudeForPrecreatedRun: vi.fn(),
    updateStatus,
    getRun,
    completeRun,
    appendMessage: vi.fn(),
    createComment: vi.fn(),
    buildPiCustomTools: vi.fn(
      async (_options?: Record<string, unknown>): Promise<{
        tools: Array<{ name: string; description: string }>;
        sessionRef: Record<string, unknown>;
        // P1.4: optional — populated by the toolsRef tests; legacy shapes omit both.
        toolsRef?: { current: Array<{ name: string }> };
        mcpToolDefs?: Record<string, unknown>;
      }> => ({
        tools: [{ name: "mcp", description: "proxy" }],
        sessionRef: {},
      }),
    ),
    getOrionHome: vi.fn(() => "/tmp/orion"),
    getDefaultSystemPrompt: vi.fn(() => ({
      type: "preset",
      preset: "claude_code",
      append: "BASE",
    })),
    loadFullSystemPrompt: vi.fn(() => "PI_BASE"),
    loadToolsDoc: vi.fn(() => "PI_TOOLS"),
    buildOrionSystemPrompt: vi.fn((_options?: Record<string, unknown>) => "PI_SYSTEM"),
    setActiveQuery: vi.fn((id: string, query: any) => activeQueries.set(id, query)),
    getActiveQuery: vi.fn((id: string) => activeQueries.get(id)),
    deleteActiveQuery: vi.fn((id: string) => activeQueries.delete(id)),
    createRun: vi.fn(() => "run_created"),
  };
});

vi.mock("../../../../src-tauri/sidecar/agents/resolver.mjs", () => ({
  resolveAgent: hoisted.resolveAgent,
  resolveAgentById: hoisted.resolveAgentById,
}));

vi.mock("../../../../src-tauri/sidecar/engine/model-router.mjs", () => ({
  routeModel: hoisted.routeModel,
  isOpenAiResponsesModel: hoisted.isOpenAiResponsesModel,
}));

vi.mock("../../../../src-tauri/sidecar/engine/pi-query-lifecycle.mjs", () => ({
  runPiAgentQuery: hoisted.runPiAgentQuery,
}));
// Spec 6 (B4): autopilot dispatches through the PiSessionHost with minted
// background authority.
vi.mock("../../../../src-tauri/sidecar/engine/pi-session-host.mjs", () => ({
  runPiSession: hoisted.runPiSession,
}));
vi.mock("../../../../src-tauri/sidecar/permissions/background-policy.mjs", () => ({
  mintBackgroundRunPolicyContext: hoisted.mintBackgroundRunPolicyContext,
  buildBackgroundCanUseTool: hoisted.buildBackgroundCanUseTool,
}));

vi.mock("../../../../src-tauri/sidecar/query/handler.mjs", () => ({
  runClaudeForPrecreatedRun: hoisted.runClaudeForPrecreatedRun,
}));

vi.mock("../../../../src-tauri/sidecar/tasks/runs.mjs", () => ({
  updateStatus: hoisted.updateStatus,
  getRun: hoisted.getRun,
  completeRun: hoisted.completeRun,
  createRun: hoisted.createRun,
  setSessionId: vi.fn(),
}));

vi.mock("../../../../src-tauri/sidecar/tasks/message-log.mjs", () => ({
  appendMessage: hoisted.appendMessage,
}));

vi.mock("../../../../src-tauri/sidecar/tasks/comments.mjs", () => ({
  createComment: hoisted.createComment,
}));

vi.mock("../../../../src-tauri/sidecar/engine/mcp-bridge.mjs", () => ({
  buildPiCustomTools: hoisted.buildPiCustomTools,
  // P1.4: dispatcher.mjs now statically imports the REAL pi-tools.mjs (for
  // populateChildToolset), and pi-tools imports bridgeMcpTools from this
  // mocked module — the export must exist or the import graph throws.
  bridgeMcpTools: vi.fn(() => []),
}));

// P1.4: the real pi-tools.mjs is loaded (we want the REAL populateChildToolset
// filter under test). Its static import chain pulls @earendil-works/pi-coding-agent
// → pi-tui, which crashes under Vitest's transform ("Class extends value
// undefined", ISS-20260419-015) — stub the three local modules that pull it in,
// same recipe as pi-tools.spec.ts / pi-mcp-proxy-permission.spec.ts.
vi.mock("../../../../src-tauri/sidecar/engine/pi-subagent-runner.mjs", () => ({
  runSubagent: vi.fn(),
}));
vi.mock("../../../../src-tauri/sidecar/engine/pi-chain-executor.mjs", () => ({
  executeChain: vi.fn(),
}));
vi.mock("../../../../src-tauri/sidecar/engine/pi-parallel-executor.mjs", () => ({
  executeParallel: vi.fn(),
}));

// Capture every ExternalMcpManager construction so tests can verify the P0-14
// filter is applied BEFORE the manager sees mcpServers.
const mcpManagerConstructions: Array<{
  servers: Record<string, any>;
  opts: any;
}> = [];

vi.mock("../../../../src-tauri/sidecar/engine/external-mcp-manager.mjs", () => ({
  ExternalMcpManager: class {
    constructor(servers: Record<string, any>, opts: any) {
      mcpManagerConstructions.push({ servers, opts });
    }
    async closeAll() {
      return undefined;
    }
  },
}));

vi.mock("../../../../src-tauri/sidecar/engine/mcp-oauth/index.mjs", () => ({
  getOAuthSingleton: vi.fn(() => ({
    /* opaque shape — dispatcher just forwards it as oauthSingleton */
  })),
}));

vi.mock("../../../../src-tauri/sidecar/lib/paths.mjs", () => ({
  getOrionHome: hoisted.getOrionHome,
  skillDiscoveryRootsFor: vi.fn(
    (orionDir: string, vaultRoot?: string | null) => {
      const roots = [`${orionDir}/prompts/skills`];
      if (vaultRoot) roots.push(`${vaultRoot}/.orion/skills`);
      return roots;
    },
  ),
}));

vi.mock(
  "../../../../src-tauri/sidecar/observability/langfuse-helpers.mjs",
  async () => {
    const actual = await vi.importActual<
      typeof import("../../../../src-tauri/sidecar/observability/langfuse-helpers.mjs")
    >(
      "../../../../src-tauri/sidecar/observability/langfuse-helpers.mjs",
    );
    return {
      ...actual,
      getDefaultSystemPrompt: hoisted.getDefaultSystemPrompt,
    };
  },
);

vi.mock("../../../../src-tauri/sidecar/prompts/loader.mjs", () => ({
  loadFullSystemPrompt: hoisted.loadFullSystemPrompt,
  loadToolsDoc: hoisted.loadToolsDoc,
}));

vi.mock("../../../../src-tauri/sidecar/engine/pi-system-prompt.mjs", () => ({
  buildOrionSystemPrompt: hoisted.buildOrionSystemPrompt,
}));

vi.mock("../../../../src-tauri/sidecar/query/active-queries.mjs", () => ({
  setActiveQuery: hoisted.setActiveQuery,
  getActiveQuery: hoisted.getActiveQuery,
  deleteActiveQuery: hoisted.deleteActiveQuery,
  // P1.4: real pi-tools → permissions/canUseTool.mjs imports these two from
  // active-queries; the mocked module must provide them.
  pauseLockTimer: vi.fn(),
  resumeLockTimer: vi.fn(),
}));

function makeResolvedAgent(model = "google/gemini-2.5-flash") {
  return {
    agent: {
      id: "agent_auto",
      name: "Auto Agent",
      slug: "auto-agent",
      description: "Agent default prompt",
      model,
    },
    systemPrompt: "AGENT_SYSTEM_PROMPT",
    customEnv: null,
    customArgs: null,
    mcpConfig: null,
  };
}

async function loadDispatcher() {
  const mod = await import(
    "../../../../src-tauri/sidecar/autopilot/dispatcher.mjs"
  );
  mod.__TEST_ONLY__.clearAbortControllers();
  return mod;
}

async function loadRunner() {
  return import("../../../../src-tauri/sidecar/autopilot/runner.mjs");
}

describe("autopilot dispatcher", () => {
  beforeEach(() => {
    vi.resetModules();
    hoisted.activeQueries.clear();
    hoisted.runStatus.clear();
    hoisted.resolveAgent.mockReset();
    hoisted.resolveAgentById.mockReset();
    hoisted.routeModel.mockReset();
    hoisted.runPiAgentQuery.mockReset();
    hoisted.runPiSession.mockReset();
    hoisted.runClaudeForPrecreatedRun.mockReset();
    hoisted.updateStatus.mockClear();
    hoisted.getRun.mockClear();
    hoisted.appendMessage.mockReset();
    hoisted.createComment.mockReset();
    hoisted.completeRun.mockClear();
    hoisted.buildPiCustomTools.mockClear();
    hoisted.getOrionHome.mockReturnValue("/tmp/orion");
    hoisted.getDefaultSystemPrompt.mockReturnValue({
      type: "preset",
      preset: "claude_code",
      append: "BASE",
    });
    hoisted.loadFullSystemPrompt.mockReturnValue("PI_BASE");
    hoisted.buildOrionSystemPrompt.mockReturnValue("PI_SYSTEM");
    hoisted.setActiveQuery.mockImplementation((id: string, query: any) =>
      hoisted.activeQueries.set(id, query),
    );
    hoisted.getActiveQuery.mockImplementation((id: string) =>
      hoisted.activeQueries.get(id),
    );
    hoisted.deleteActiveQuery.mockImplementation((id: string) =>
      hoisted.activeQueries.delete(id),
    );
    hoisted.createRun.mockReturnValue("run_created");
    hoisted.resolveAgent.mockReturnValue(makeResolvedAgent());
    hoisted.routeModel.mockReturnValue({
      engine: "pi",
      provider: "google",
      modelId: "gemini-2.5-flash",
    });
    hoisted.runPiAgentQuery.mockResolvedValue({
      responseText: "ok",
    });
    hoisted.runClaudeForPrecreatedRun.mockResolvedValue({
      responseText: "ok",
    });
  });

  it("routes Pi models through runPiSession with preCreatedTaskRunId (Spec 6 B4)", async () => {
    const dispatcher = await loadDispatcher();

    await dispatcher.dispatchAutopilotRun({
      taskRunId: "run_pi_1",
      taskId: "task_pi_1",
      autopilotId: "auto_1",
      agentSlug: "auto-agent",
      prompt: "Run the task",
      source: "schedule",
    });

    expect(hoisted.runPiSession).toHaveBeenCalledTimes(1);
    expect(hoisted.runPiAgentQuery).not.toHaveBeenCalled();
    const [input] = hoisted.runPiSession.mock.calls[0];
    expect(input.entrypoint).toBe("autopilot");
    expect(input.sessionType).toBe("cron");
    expect(input.userAvailable).toBe(false);
    expect(input.deps.ctx.options.preCreatedTaskRunId).toBe("run_pi_1");
    expect(input.command.prompt).toContain("Run the task");
    // M20: autopilot keeps the lifecycle default 'pi' prefix (no new prefix).
    expect(input.deps.ctx.usageReportPrefix ?? null).toBeNull();
    // M14: the minted policy replaces the legacy scalar plumbing.
    expect(hoisted.mintBackgroundRunPolicyContext).toHaveBeenCalledWith(
      expect.objectContaining({ entrypoint: "autopilot", sessionType: "cron" }),
    );
    // Spec 7 (C1/M9): per-dispatch catalog with the EXPLICIT empty plugin
    // override — zero plugin groups; the digest is REAL and matches.
    expect(input.deps.ctx.mcpCatalog).toBeTruthy();
    expect(input.deps.ctx.mcpCatalog.installedPlugins).toEqual([]);
    expect(
      [...input.deps.ctx.mcpCatalog.internalToolGroups.keys()].some((k: unknown) =>
        String(k).startsWith("plugin"),
      ),
    ).toBe(false);
    expect(typeof input.deps.ctx.mcpSurfaceDigest).toBe("string");
    expect(input.deps.ctx.mcpSurfaceDigest).toBe(
      input.deps.ctx.mcpCatalog.surfaceDigest,
    );
    expect(typeof input.deps.perms.boundCanUseTool).toBe("function");
  });

  it("routes a bare Claude label through one Pi lifecycle with preCreatedTaskRunId", async () => {
    hoisted.routeModel.mockReturnValue({
      engine: "pi",
      provider: "orion-anthropic",
      modelId: "claude-sonnet-4-6",
    });
    hoisted.resolveAgent.mockReturnValue(makeResolvedAgent("claude-sonnet-4-6"));
    const dispatcher = await loadDispatcher();

    await dispatcher.dispatchAutopilotRun({
      taskRunId: "run_claude_1",
      taskId: "task_claude_1",
      autopilotId: "auto_1",
      agentSlug: "auto-agent",
      prompt: "Claude task",
      source: "manual",
    });

    expect(hoisted.routeModel).toHaveBeenCalledWith("claude-sonnet-4-6");
    expect(hoisted.runPiSession).toHaveBeenCalledTimes(1);
    expect(hoisted.runClaudeForPrecreatedRun).not.toHaveBeenCalled();
    const [input] = hoisted.runPiSession.mock.calls[0];
    expect(input.route).toMatchObject({
      engine: "pi",
      provider: "orion-anthropic",
      modelId: "claude-sonnet-4-6",
    });
    expect(input.deps.ctx.options.preCreatedTaskRunId).toBe("run_claude_1");
  });

  it("falls back to BACKGROUND_MODEL_DEFAULTS when agent.model is missing", async () => {
    hoisted.resolveAgent.mockReturnValue(makeResolvedAgent(""));
    hoisted.routeModel.mockReturnValue({
      engine: "pi",
      provider: "orion-anthropic",
      modelId: BACKGROUND_MODEL_DEFAULTS.cron_default_model,
    });
    const dispatcher = await loadDispatcher();

    await dispatcher.dispatchAutopilotRun({
      taskRunId: "run_default_model",
      taskId: "task_default_model",
      autopilotId: "auto_1",
      agentSlug: "auto-agent",
      prompt: "Default model path",
      source: "manual",
    });

    expect(hoisted.routeModel).toHaveBeenCalledWith(
      BACKGROUND_MODEL_DEFAULTS.cron_default_model,
    );
  });

  it("marks the run failed and appends an error when resolveAgent returns null", async () => {
    hoisted.resolveAgent.mockReturnValue(null);
    const dispatcher = await loadDispatcher();

    await expect(
      dispatcher.dispatchAutopilotRun({
        taskRunId: "run_missing_agent",
        taskId: "task_missing_agent",
        autopilotId: "auto_1",
        agentSlug: "missing-agent",
        prompt: "Missing agent",
        source: "manual",
      }),
    ).rejects.toThrow(/missing-agent/);

    expect(hoisted.updateStatus).toHaveBeenCalledWith(
      "run_missing_agent",
      "failed",
    );
    expect(hoisted.appendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        taskRunId: "run_missing_agent",
        type: "error",
        isError: true,
      }),
    );
    expect(hoisted.runPiAgentQuery).not.toHaveBeenCalled();
  });

  it("marks the run failed and appends an error when Pi dispatch throws", async () => {
    hoisted.runPiSession.mockRejectedValue(new Error("pi exploded"));
    const dispatcher = await loadDispatcher();

    await expect(
      dispatcher.dispatchAutopilotRun({
        taskRunId: "run_pi_error",
        taskId: "task_pi_error",
        autopilotId: "auto_1",
        agentSlug: "auto-agent",
        prompt: "Pi failure",
        source: "manual",
      }),
    ).rejects.toThrow(/pi exploded/);

    expect(hoisted.updateStatus).toHaveBeenCalledWith("run_pi_error", "failed");
    expect(hoisted.appendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        taskRunId: "run_pi_error",
        type: "error",
        content: "pi exploded",
      }),
    );
  });

  it("registers and deregisters AbortControllers after completion", async () => {
    hoisted.runPiSession.mockImplementation(
      ({ deps }: { deps: any }) =>
        new Promise((resolve) => {
          deps.engine.setActiveQuery(deps.ctx.id, { close: vi.fn() });
          setTimeout(() => resolve({ responseText: "done" }), 10);
        }),
    );
    const dispatcher = await loadDispatcher();

    const promise = dispatcher.dispatchAutopilotRun({
      taskRunId: "run_abort_tracking",
      taskId: "task_abort_tracking",
      autopilotId: "auto_1",
      agentSlug: "auto-agent",
      prompt: "Abort tracking",
      source: "manual",
    });

    expect(dispatcher.__TEST_ONLY__.getAbortControllerCount()).toBe(1);
    await promise;
    await vi.waitFor(() =>
      expect(dispatcher.__TEST_ONLY__.getAbortControllerCount()).toBe(0),
    );
  });

  it("cancelAutopilotDispatch aborts an in-flight controller and returns true", async () => {
    hoisted.runPiSession.mockImplementation(
      ({ deps, abortSignal }: any) =>
        new Promise((_, reject) => {
          const close = () => {
            hoisted.runStatus.set(deps.ctx.options.preCreatedTaskRunId, {
              status: "cancelled",
            });
            reject(new Error("autopilot aborted"));
          };
          deps.engine.setActiveQuery(deps.ctx.id, { close });
          if (abortSignal?.aborted) close();
          else abortSignal?.addEventListener("abort", close, { once: true });
        }),
    );
    const dispatcher = await loadDispatcher();

    const promise = dispatcher.dispatchAutopilotRun({
      taskRunId: "run_cancelled",
      taskId: "task_cancelled",
      autopilotId: "auto_1",
      agentSlug: "auto-agent",
      prompt: "Cancel me",
      source: "manual",
    });

    expect(dispatcher.cancelAutopilotDispatch("run_cancelled")).toBe(true);
    await expect(promise).rejects.toThrow(/aborted/);
  });

  it("cancelAutopilotDispatch returns false for unknown ids", async () => {
    const dispatcher = await loadDispatcher();
    expect(dispatcher.cancelAutopilotDispatch("run_unknown")).toBe(false);
  });

  it("does not share AbortController state across concurrent dispatches", async () => {
    const dispatcher = await loadDispatcher();
    const first = new AbortController();
    const second = new AbortController();

    dispatcher.__TEST_ONLY__.setAbortController("run_a", first);
    dispatcher.__TEST_ONLY__.setAbortController("run_b", second);

    expect(dispatcher.__TEST_ONLY__.getAbortControllerCount()).toBe(2);
    expect(dispatcher.cancelAutopilotDispatch("run_a")).toBe(true);
    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(false);

    dispatcher.__TEST_ONLY__.deleteAbortController("run_a");
    dispatcher.__TEST_ONLY__.deleteAbortController("run_b");
    expect(dispatcher.__TEST_ONLY__.getAbortControllerCount()).toBe(0);
  });

  it("includes the missing slug in the surfaced error message", async () => {
    hoisted.resolveAgent.mockReturnValue(null);
    const dispatcher = await loadDispatcher();

    await expect(
      dispatcher.dispatchAutopilotRun({
        taskRunId: "run_unknown_slug",
        taskId: "task_unknown_slug",
        autopilotId: "auto_1",
        agentSlug: "ghost-agent",
        prompt: "Unknown agent",
        source: "manual",
      }),
    ).rejects.toThrow(/ghost-agent/);

    expect(hoisted.appendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringMatching(/ghost-agent/),
      }),
    );
  });

  it("inserts a system comment before the engine dispatch begins", async () => {
    const order: string[] = [];
    hoisted.createComment.mockImplementation(() => {
      order.push("comment");
      return "cmt_1";
    });
    hoisted.runPiSession.mockImplementation(async () => {
      order.push("pi");
      return { responseText: "ok" };
    });
    const dispatcher = await loadDispatcher();

    await dispatcher.dispatchAutopilotRun({
      taskRunId: "run_comment",
      taskId: "task_comment",
      autopilotId: "auto_1",
      agentSlug: "auto-agent",
      prompt: "Comment order",
      source: "manual",
    });

    expect(order).toEqual(["comment", "pi"]);
    expect(hoisted.createComment).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: "task_comment",
        authorType: "system",
        taskRunId: "run_comment",
      }),
    );
  });

  // ===========================================================================
  // IMPL-005 P0-14 — autopilot bypass fix (sixth-pass premortem)
  //
  // Without filtering, an autopilot fire on a vault with HTTP/OAuth MCP servers
  // in `.mcp.json` would hand the full unfiltered map to ExternalMcpManager.
  // First call to such a server triggers OAuth → no browser → silent hang.
  // ===========================================================================

  describe("P0-14 cron filter applied to autopilot dispatch", () => {
    it("filters HTTP/OAuth servers before constructing ExternalMcpManager", async () => {
      mcpManagerConstructions.length = 0;
      hoisted.resolveAgent.mockReturnValue({
        agent: {
          id: "agent_auto",
          name: "Auto Agent",
          slug: "auto-agent",
          description: "Agent default prompt",
          model: "google/gemini-2.5-flash",
        },
        systemPrompt: "AGENT_SYSTEM_PROMPT",
        customEnv: null,
        customArgs: null,
        // Mixed config: stdio (safe) + HTTP/OAuth (unsafe in cron)
        mcpConfig: {
          mcpServers: {
            filesystem: { command: "npx", args: ["-y", "@mcp/filesystem"] },
            linear: { url: "https://mcp.linear.app/sse", auth: "oauth" },
            plain_http: { url: "https://example.com/mcp" },
          },
        },
      });

      const dispatcher = await loadDispatcher();

      await dispatcher.dispatchAutopilotRun({
        taskRunId: "run_filter_1",
        taskId: "task_filter_1",
        autopilotId: "auto_1",
        agentSlug: "auto-agent",
        prompt: "Filter HTTP/OAuth servers",
        source: "schedule",
      });

      // Spec 6 (B4 — M16): the manager moved into the host; the dispatcher
      // threads the FILTERED config. Only the stdio server survives.
      const [input] = hoisted.runPiSession.mock.calls.at(-1)!;
      const servers = input.deps.ctx.mcpConfig?.mcpServers ?? {};
      expect(Object.keys(servers).sort()).toEqual(["filesystem"]);
      expect(servers.linear).toBeUndefined();
      expect(servers.plain_http).toBeUndefined();
      expect(input.deps.ctx.externallyDefinedServers).toEqual(
        new Set(["filesystem"]),
      );
    });

    it("does not construct ExternalMcpManager when ALL servers are filtered", async () => {
      mcpManagerConstructions.length = 0;
      hoisted.resolveAgent.mockReturnValue({
        agent: {
          id: "agent_auto",
          name: "Auto Agent",
          slug: "auto-agent",
          description: "Agent default prompt",
          model: "google/gemini-2.5-flash",
        },
        systemPrompt: "AGENT_SYSTEM_PROMPT",
        customEnv: null,
        customArgs: null,
        // All-HTTP — should result in mcpManager === null
        mcpConfig: {
          mcpServers: {
            linear: { url: "https://mcp.linear.app/sse", auth: "oauth" },
            another_http: { url: "https://other/mcp" },
          },
        },
      });

      const dispatcher = await loadDispatcher();

      await dispatcher.dispatchAutopilotRun({
        taskRunId: "run_filter_2",
        taskId: "task_filter_2",
        autopilotId: "auto_1",
        agentSlug: "auto-agent",
        prompt: "All filtered",
        source: "schedule",
      });

      // All filtered out ⇒ the host receives NO external config at all.
      const [input] = hoisted.runPiSession.mock.calls.at(-1)!;
      expect(input.deps.ctx.mcpConfig).toBeNull();
    });

    it("constructs ExternalMcpManager normally when only stdio servers are present", async () => {
      mcpManagerConstructions.length = 0;
      hoisted.resolveAgent.mockReturnValue({
        agent: {
          id: "agent_auto",
          name: "Auto Agent",
          slug: "auto-agent",
          description: "Agent default prompt",
          model: "google/gemini-2.5-flash",
        },
        systemPrompt: "AGENT_SYSTEM_PROMPT",
        customEnv: null,
        customArgs: null,
        mcpConfig: {
          mcpServers: {
            filesystem: { command: "npx", args: ["-y", "@mcp/filesystem"] },
            github: { command: "npx", args: ["-y", "@mcp/github"] },
          },
        },
      });

      const dispatcher = await loadDispatcher();

      await dispatcher.dispatchAutopilotRun({
        taskRunId: "run_filter_3",
        taskId: "task_filter_3",
        autopilotId: "auto_1",
        agentSlug: "auto-agent",
        prompt: "Pure stdio",
        source: "schedule",
      });

      // Spec 6 (B4 — M16): the host receives the full stdio config.
      const [input] = hoisted.runPiSession.mock.calls.at(-1)!;
      const servers = input.deps.ctx.mcpConfig?.mcpServers ?? {};
      expect(Object.keys(servers).sort()).toEqual(["filesystem", "github"]);
    });
  });

  describe("background subagent authority", () => {
    it("passes ONLY the minted background policy — never one synthesized from legacy scalars (Spec 6 M14)", async () => {
      const dispatcher = await loadDispatcher();
      await dispatcher.dispatchAutopilotRun({
        taskRunId: "run_policy_unbound",
        taskId: "task_policy_unbound",
        autopilotId: "auto_1",
        agentSlug: "auto-agent",
        prompt: "Authority check",
        source: "schedule",
      });

      const [input] = hoisted.runPiSession.mock.calls.at(-1)!;
      const minted = hoisted.mintBackgroundRunPolicyContext.mock.results.at(-1)!.value;
      // The EXACT minted object reaches the host — no reconstruction.
      expect(input.runPolicyContext).toBe(minted);
      expect(input.deps.perms.runPolicyContext).toBe(minted);
      expect(input.userAvailable).toBe(false);
    });
  });

  // ===========================================================================
  // T2 (WFS-pi-auto-memory-parity-2026-05-03) — memoryDir flows into
  // buildOrionSystemPrompt at the autopilot Pi dispatch callsite.
  // Constraint C2: null-when-no-vault — NOT getOrionHome() fallback.
  // ===========================================================================

  describe("T2 memoryDir wiring (auto-memory parity)", () => {
    it("passes memoryDir from ORION_VAULT_ROOT into buildOrionSystemPrompt when vault is set", async () => {
      const prev = process.env.ORION_VAULT_ROOT;
      process.env.ORION_VAULT_ROOT = "/tmp/test-vault-T2";
      try {
        const dispatcher = await loadDispatcher();
        await dispatcher.dispatchAutopilotRun({
          taskRunId: "run_t2_vault",
          taskId: "task_t2_vault",
          autopilotId: "auto_1",
          agentSlug: "auto-agent",
          prompt: "vault path test",
          source: "schedule",
        });
        // Spec 6 (B4): the prompt is a BUILDER the host invokes with its
        // computed tool docs — render it here to assert the wiring.
        const [input] = hoisted.runPiSession.mock.calls.at(-1)!;
        input.deps.ctx.systemPromptOverride({ customToolDocs: [], mcpToolDefs: [] });
        expect(hoisted.buildOrionSystemPrompt).toHaveBeenCalled();
        const calls = hoisted.buildOrionSystemPrompt.mock
          .calls as unknown as Array<Array<{ memoryDir: string | null }>>;
        const args = calls[calls.length - 1][0];
        expect(args.memoryDir).toBe("/tmp/test-vault-T2/.orion/memory");
      } finally {
        if (prev === undefined) delete process.env.ORION_VAULT_ROOT;
        else process.env.ORION_VAULT_ROOT = prev;
      }
    });

    it("passes memoryDir:null when ORION_VAULT_ROOT is unset (boot-before-auth, Tiger 6)", async () => {
      const prev = process.env.ORION_VAULT_ROOT;
      delete process.env.ORION_VAULT_ROOT;
      try {
        const dispatcher = await loadDispatcher();
        await dispatcher.dispatchAutopilotRun({
          taskRunId: "run_t2_novault",
          taskId: "task_t2_novault",
          autopilotId: "auto_1",
          agentSlug: "auto-agent",
          prompt: "no vault test",
          source: "schedule",
        });
        const [input] = hoisted.runPiSession.mock.calls.at(-1)!;
        input.deps.ctx.systemPromptOverride({ customToolDocs: [], mcpToolDefs: [] });
        expect(hoisted.buildOrionSystemPrompt).toHaveBeenCalled();
        const calls = hoisted.buildOrionSystemPrompt.mock
          .calls as unknown as Array<Array<{ memoryDir: string | null }>>;
        const args = calls[calls.length - 1][0];
        expect(args.memoryDir).toBeNull();
      } finally {
        if (prev !== undefined) process.env.ORION_VAULT_ROOT = prev;
      }
    });
  });

  it("runner schedules dispatch on a microtask after COMMIT", async () => {
    const runner = await loadRunner();
    const order: string[] = [];
    let committed = false;
    const db = {
      exec(sql: string) {
        if (sql === "COMMIT") committed = true;
      },
      prepare() {
        return { run: () => undefined };
      },
    } as any;
    const dispatcher = vi.fn(() => {
      order.push(committed ? "after-commit" : "before-commit");
      return Promise.resolve();
    });

    runner.__TEST_ONLY__._fireAutoPath({
      db,
      autopilot: {
        id: "auto_1",
        name: "Auto",
        agent_id: "agent_auto",
        priority: 3,
        project_id: null,
      },
      triggerId: null,
      source: "schedule",
      title: "Queued from runner",
      resolved: {},
      dispatchOpts: { dispatcher },
    });

    expect(committed).toBe(true);
    expect(order).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(order).toEqual(["after-commit"]);
  });
});
