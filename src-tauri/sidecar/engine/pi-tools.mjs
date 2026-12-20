/**
 * Pi Tools - Bridges Orion MCP tools to Pi ToolDefinition format
 *
 * Creates Pi-compatible custom tool definitions that wrap Orion's
 * MCP tools. These tools are passed to createAgentSession() via
 * the `customTools` option.
 *
 * Two categories of tools:
 * 1. Hardcoded tools (knowledge_search, spawn_subagent, etc.) — direct Pi ToolDefinition
 * 2. Bridged MCP tools — converted from Zod schemas via mcp-bridge.mjs
 *
 * Pi's ToolDefinition uses typebox for parameter schemas.
 *
 * @module engine/pi-tools
 */

import { Type } from "typebox";
import { randomUUID } from "node:crypto";
import { bridgeMcpTools, bridgeExternalMcpTools } from "./mcp-bridge.mjs";
import { waitForQuestionResponse } from "../permissions/pending.mjs";
import { ACCESS_POLICY_REVISION } from "../permissions/access-policy-rollout.mjs";
import {
  assertTrustedRunPolicyContext,
  deriveChildRunPolicyContext,
  isTrustedRunPolicyContext,
} from "../permissions/run-policy-context.mjs";
// P1.1 (PLAN-mcp-dual-engine-alignment, G1): shared per-tool MCP permission
// decision — the same tree Claude SDK canUseTool.mjs and the Pi permission
// middleware consume. Runs inside mcpCall BEFORE manager.callTool so external
// tools brokered by the `mcp` proxy can no longer bypass user block rows.
import { decideMcpToolPermission } from "../permissions/mcp-tool-decision.mjs";
import { getToolHardDenyReason } from "../permissions/hard-floor.mjs";
// #587 Phase C (D7): uniform local-filesystem containment for the proxy gate.
import {
  containmentForObligations,
  enumerateResourceObligations,
  toWireObligations,
} from "./pi-sandbox/canonical-path-policy.mjs";
import { runSubagent } from "./pi-subagent-runner.mjs";
import { executeChain } from "./pi-chain-executor.mjs";
import { executeParallel } from "./pi-parallel-executor.mjs";
import { isArchived } from "../agents/archive-cache.mjs";
import { isDispatchable, resolveVisibility } from "../agents/visibility.mjs";
import { filterChildSafeTools } from "./pi-child-tool-policy.mjs";
import {
  isPiProviderContained,
  PI_PROVIDER_CONTAINMENT_ERROR_CODE,
} from "./pi-provider-containment.mjs";
export {
  UNSAFE_FOR_CHILDREN,
  populateChildToolset,
} from "./pi-child-tool-policy.mjs";
// VAL-006: static import used ONLY by the __buildCompactAgentListForTest hook so
// unit tests don't depend on the production lazy `_agentLoaderRef` async fill.
// Production code keeps using the lazy ref (avoids a hard module-graph edge that
// would pull pi-agent-loader into every pi-tools import at startup).
import { loadAgentCatalog as _loadAgentCatalogStatic } from "./pi-agent-loader.mjs";

// Lazy-loaded agent-loader reference (populated by first agents_list/agent_info call)
const _agentLoaderRef = {
  loadAgentCatalog: null,
  getAgentDef: null,
  getAgentDefForSubagent: null,
};
import("./pi-agent-loader.mjs")
  .then((mod) => {
    _agentLoaderRef.loadAgentCatalog = mod.loadAgentCatalog;
    _agentLoaderRef.getAgentDef = mod.getAgentDef;
    _agentLoaderRef.getAgentDefForSubagent = mod.getAgentDefForSubagent;
  })
  .catch(() => {
    /* non-fatal — tools still work via dynamic import fallback */
  });

/**
 * Create Orion custom tools in Pi ToolDefinition format.
 *
 * Bridges all internal MCP tools into Pi format:
 * - knowledge_search: Direct Pi ToolDefinition (hardcoded, always available)
 * - spawn_subagent: Delegated agent tool (replicates Claude SDK Agent/Task)
 * - MCP tools: Bridged from Zod schemas via bridgeMcpTools()
 *
 * @param {object} deps - Dependencies injected from handler
 * @param {function} deps.invoke - Memory invoke bridge function (calls Rust IPC)
 * @param {function} deps.log - Logging function
 * @param {Array} [deps.mcpToolDefs] - Array of { serverName, tools: [{name, description, schema, handler}] }
 * @param {string} [deps.cwd] - Working directory for subagent sessions
 * @param {{ engine: 'pi', provider: string, modelId: string }} [deps.route] - Model routing for subagent
 * @param {string} [deps.effort] - Effort level for subagent thinking
 * @param {string} [deps.agentsDir] - Path to agents directory for agent-aware spawn_subagent
 * @param {function} [deps.emit] - IPC emit function (for ask_user_question)
 * @param {function} [deps.getRequestId] - Returns current request ID
 * @param {function} [deps.getConversationId] - Returns current conversation ID
 * @param {object} [deps.capabilities] - User capability preferences (from options.capabilities)
 * @param {string} [deps.capabilities.model_switch_mode] - 'disabled' to hide switch_model tool
 * @param {string[]} [deps.skillsPaths] - Skill discovery roots; forwarded to
 *   spawn_subagent so child sessions load the same SKILL.md set (ISS-20260420-005).
 * @param {function} [deps.canUseTool] - IMPL-004: Optional closure-bound permission
 *   gate built per query from createCanUseTool (chat: query/build-permission-context.mjs).
 *   Captured by closure for forwarding to
 *   applyPermissionMiddleware in the toolMiddleware chain. Consumed in IMPL-005.
 * @param {object} [deps.sandboxPolicy] - IMPL-004: Optional frozen sandbox policy
 *   built once per query via buildPolicy() in runPiEngineFresh
 *   (engine/pi-session-host.mjs). Forwarded to the internal
 *   bridgeMcpTools() call so bridged MCP file tools can enforce denyWrite floor.
 *   Consumed in IMPL-006.
 * @param {string} [deps.sessionType] - Parent Pi session type ('cron' for
 *   cron/autopilot dispatch). Threaded into spawn_subagent so child subagent
 *   start events carry `isBackground = sessionType === 'cron'` (parity with the
 *   Claude Agent-tool emit). Follows the skillsPaths/subagentWriter forwarding
 *   pattern.
 * @param {Set<string>} [deps.internalServers] - P1.1: Orion-created
 *   (auto-trusted) MCP server names from neutral-mcp-catalog.mjs. Consumed by
 *   the `mcp` proxy permission gate so internal servers brokered through the
 *   CombinedMcpManager (orion-tools / canvas / plugins) never prompt.
 * @param {string} [deps.permissionMode] - P1.1: 'default' | 'bypassPermissions'
 *   | 'plan'. When provided, the `mcp` proxy runs decideMcpToolPermission on
 *   every resolved external tool call BEFORE manager.callTool. When omitted
 *   (legacy/test construction without a permission context), the proxy gate is
 *   inactive — all LIVE construction contexts thread it (run-pi-engine.mjs
 *   interactive, autopilot/dispatcher.mjs bypass; cron passes mcpManager:null
 *   so the proxy is unreachable there).
 * @returns {Array<import('@earendil-works/pi-coding-agent').ToolDefinition>}
 */
export function createOrionTools({
  invoke,
  log,
  mcpToolDefs,
  cwd,
  runPolicyContext,
  getRunPolicyContext,
  route,
  effort,
  agentsDir,
  // Plugin+vault agent dir set (run-pi-engine computes it). Threaded into
  // spawn_subagent (→ runSubagent → getAgentDefForSubagent) and into
  // agents_list / agent_info so all three resolve plugin/vault agents directly,
  // independent of the clobberable module-global _cachedAdditionalDirs.
  additionalAgentsDirs = [],
  emit,
  getRequestId,
  getConversationId,
  mcpManager,
  capabilities,
  // Child-local sandbox factory input. This is the user override shape, not
  // the already-built parent policy used by bridged MCP write guards.
  sandboxPolicyOverride = capabilities?.pi_sandbox,
  sandboxEnabled = sandboxPolicyOverride?.enabled !== false,
  accessMode = 'sandboxed',
  securityProfileRevision = ACCESS_POLICY_REVISION,
  activeRules = [],
  // #587 Phase C2: active path grants (trusted authority) for the proxy gate.
  pathGrants = [],
  projectPath = null,
  userAvailable = true,
  // Per-query first-token CLI policy. Children receive the same explicit
  // allow-bypass and hard-deny lists as their parent.
  commandPrefixBypass = [],
  deniedCommandPrefixes = [],
  skillsPaths,
  subagentWriter = null,
  getSubagentWriter,
  sessionType,
  // IMPL-004 plumbing; canUseTool is consumed by the P1.1 proxy gate below
  // (prompt routing through the session's permissionRequest IPC bridge).
  canUseTool,
  sandboxPolicy,
  // P1.1: proxy permission-gate context (see JSDoc above).
  internalServers,
  permissionMode,
  // P3.2 (G19): names DEFINED in external .mcp.json config — the proxy gate
  // skips baked-in/internal trust for these (reserved-name de-trust).
  externallyDefinedServers,
  // WS-A1.6: proxy-vs-flatten mode for the EXTERNAL surface. When false
  // (non-OpenAI-Responses routes), external/web tools are flattened as named
  // mcp__<server>__<tool> functions and the `mcp` proxy tool is NOT created
  // (except a minimal lazy connect path for `deferredOAuthServers`). When true
  // (OpenAI Responses) or undefined (back-compat), the proxy tool is created as
  // before. Defaults undefined → treated as proxy mode (preserves callers that
  // pass a raw external mcpManager without the flag, e.g. tool-manifest).
  proxyInternalMcp,
  // WS-A1.6: external/web server tool defs to flatten (connection-free), in the
  // mcp-bridge `{serverName, tools:[{name,description,inputSchema}]}` shape from
  // ExternalMcpManager.getFlattenableToolDefs(). Bridged via bridgeExternalMcpTools.
  externalMcpToolDefs = [],
  // WS-A1.6: OAuth-eligible servers that could NOT be flattened (un-authed, no
  // snapshot). Their presence keeps the lazy `mcp` connect path on a non-proxy
  // route so the model can still authorize + reach them on demand.
  deferredOAuthServers = [],
  // SID-174: mcp-bridge tripped the external flatten threshold
  // (ORION_MCP_FLATTEN_MAX) — external tools were NOT flattened, so the lazy
  // `mcp` proxy must be registered even on a flatten (non-proxy) route.
  forceExternalProxy = false,
  // No-user contexts do not run the interactive permission middleware over
  // flattened external definitions. Keep that surface absent unless a caller
  // supplies a dedicated, audited no-user permission-safe execution path.
  noUserExternalToolsPermissionSafe = false,
  // Server names backed by in-process/internal definitions. In a no-user
  // context this allowlist scopes the compact `mcp` proxy itself, not just the
  // flattened tool surface, so external managers cannot be reached indirectly.
  proxyServerAllowlist = null,
  // D11/D13 (PLAN-askuserquestion-v2 1a.1): true in non-interactive parent
  // contexts (cron, autopilot, bot child) — ask_user_question auto-denies
  // instead of emitting a questionRequest nobody consumes (hang). Parameter-
  // plumbed, never env-derived (see createAskUserQuestionTool).
  noUserAvailable = false,
  // Spec 6 (A5 — brief M6): when the @orion/pi-runtime package is threaded,
  // spawn_subagent + ask_user_question move to the ADAPTER column — the
  // host residue must not register them (double-registration would trip
  // ORION_PI_DUPLICATE_REGISTRATION / PI_TOOL_SURFACE_MISMATCH). The REAL
  // definitions still back the package via the host services delegates.
  omitAdapterOwnedTools = false,
}) {
  // Mutable ref — populated by handler.mjs AFTER permission middleware wrapping.
  // spawn_subagent reads this at execute time so children inherit wrapped tools.
  const toolsRef = { current: [] };
  // Mutable ref — populated by pi-session.mjs after session creation.
  // switch_model reads this at execute time to call session.setModel().
  const sessionRef = { current: null };
  const tools = [];

  // 1. Hardcoded knowledge_search (always available if invoke bridge exists)
  if (invoke) {
    tools.push(createKnowledgeSearchTool({ invoke, log }));
  }

  // 1b. spawn_subagent tool (delegate work to a child Pi agent). Background
  // callers that have not received Rust-issued authority must not advertise a
  // tool that can only fail later at execution time. A copied/fabricated
  // context is intentionally insufficient; trust is bound by the validator.
  if (!omitAdapterOwnedTools && route && cwd && isTrustedRunPolicyContext(runPolicyContext)) {
    tools.push(
      createSpawnSubagentTool({
        log,
        cwd,
        runPolicyContext,
        getRunPolicyContext,
        route,
        effort,
        agentsDir,
        additionalAgentsDirs,
        toolsRef,
        emit,
        getRequestId,
        getConversationId,
        skillsPaths,
        subagentWriter,
        getSubagentWriter,
        sessionType,
        canUseTool,
        noUserAvailable,
        capabilities,
        sandboxPolicyOverride,
        sandboxEnabled,
        accessMode,
        securityProfileRevision,
        activeRules,
        projectPath,
        userAvailable,
        commandPrefixBypass,
        deniedCommandPrefixes,
      }),
    );
  }

  // 1b2. agents_list + agent_info tools (IMPL-1: deferred agent catalog)
  // Instead of injecting ~120K tokens of agent definitions into the system prompt,
  // provide lightweight runtime tools for on-demand agent discovery.
  if (agentsDir) {
    tools.push(createAgentsListTool({ agentsDir, additionalAgentsDirs, log }));
    tools.push(createAgentInfoTool({ agentsDir, additionalAgentsDirs, log }));
  }

  // 1c. ask_user_question tool (structured question UI, reuses existing IPC pipeline)
  if (!omitAdapterOwnedTools && emit && getRequestId && getConversationId) {
    tools.push(
      createAskUserQuestionTool({
        emit,
        getRequestId,
        getConversationId,
        log,
        noUserAvailable,
      }),
    );
  }

  // 1d. TodoWrite tool (task tracking, renders in frontend ActivityStream)
  tools.push(createTodoWriteTool({ log }));

  // 1e. switch_model tool (runtime model switching within Pi sessions)
  //     Gated on model_switch_mode capability — disabled when user preference blocks it
  if (emit && getRequestId && capabilities?.model_switch_mode !== "disabled") {
    tools.push(createSwitchModelTool({ log, emit, getRequestId, sessionRef }));
  }

  // 2. Bridge internal MCP tools from Zod schemas
  //    Skip tools that are already provided as direct Pi ToolDefinitions (e.g., knowledge_search)
  const existingNames = new Set(tools.map((t) => t.name));
  if (mcpToolDefs && mcpToolDefs.length > 0) {
    for (const { serverName, tools: serverTools } of mcpToolDefs) {
      if (!serverTools || serverTools.length === 0) continue;
      // R2 (PLAN-dual-engine-plugin P3-f): NEVER base-name-dedup a `plugin-*`
      // server's tools. A plugin tool whose base name collides with a hardcoded
      // Pi tool (knowledge_search / TodoWrite / spawn_subagent / …) would be
      // SILENTLY dropped on Pi but present on Claude (a parity gap). Plugin tools
      // keep their full `mcp__plugin-{name}__{tool}` name so both engines expose
      // them identically.
      const isPluginServer = serverName.startsWith("plugin-");
      // IMPL-004: forward sandboxPolicy so IMPL-006 can enforce assertSandboxPath
      // + isAllowedWrite on file-path args of bridged mcp__<server>__<tool> tools.
      const bridged = bridgeMcpTools(serverName, serverTools, { log, sandboxPolicy });
      for (const bt of bridged) {
        // Deduplicate: skip bridged tool if a direct Pi tool with the same base name exists.
        // e.g., skip mcp__orion__knowledge_search if knowledge_search is already present.
        if (!isPluginServer) {
          const baseName = bt.name.includes("__")
            ? bt.name.split("__").pop()
            : bt.name;
          if (existingNames.has(baseName)) continue;
        }
        tools.push(bt);
        existingNames.add(bt.name);
      }
    }
  }

  // 2b. WS-A1.6 — FLATTEN external/web MCP tools as named mcp__<server>__<tool>
  //     functions on non-proxy (non-OpenAI-Responses) routes. External servers
  //     are treated like plugin servers: full-name dedup only (NEVER base-name
  //     dedup — a generic external tool name like `read_file` keeps its
  //     namespaced `mcp__<server>__read_file` and never silently drops). The
  //     `knowledge_search` base-name invariant lives on the INTERNAL loop above
  //     and is untouched here.
  const exposeFlattenedExternalTools =
    !noUserAvailable || noUserExternalToolsPermissionSafe === true;
  const childSafeExternalMcpToolDefs = exposeFlattenedExternalTools
    ? externalMcpToolDefs
    : [];
  if (
    !exposeFlattenedExternalTools &&
    Array.isArray(externalMcpToolDefs) &&
    externalMcpToolDefs.length > 0
  ) {
    const suppressedCount = externalMcpToolDefs.reduce(
      (count, entry) => count + (Array.isArray(entry?.tools) ? entry.tools.length : 0),
      0,
    );
    log(
      `[pi-tools] Suppressed ${suppressedCount} flattened external tool(s) in no-user context`,
    );
  }
  if (
    mcpManager &&
    Array.isArray(childSafeExternalMcpToolDefs) &&
    childSafeExternalMcpToolDefs.length > 0
  ) {
    let flatCount = 0;
    for (const { serverName, tools: serverTools } of childSafeExternalMcpToolDefs) {
      if (!serverTools || serverTools.length === 0) continue;
      const bridged = bridgeExternalMcpTools(mcpManager, serverName, serverTools, { log });
      for (const bt of bridged) {
        if (existingNames.has(bt.name)) continue; // full-name dedup only
        tools.push(bt);
        existingNames.add(bt.name);
        flatCount++;
      }
    }
    if (flatCount > 0) {
      log(`[pi-tools] WS-A1.6 flattened ${flatCount} external/web MCP tool(s) as named functions`);
    }
  }

  // 3. MCP proxy tool — brokers external (.mcp.json) AND internal SDK servers
  //    (orion / canvas / orion-tools) when CombinedMcpManager is supplied.
  //    Phase 5 (2026-04-28) — see PEX-extend-mcp-proxy-internal-2026-04-28.
  //    P1.1 (G1): when the construction context supplies a permissionMode, the
  //    proxy enforces the shared per-tool MCP permission decision in mcpCall.
  //    emit/getRequestId are threaded for the gate context; the prompt itself
  //    routes through canUseTool (the session's permissionRequest IPC bridge).
  //
  //    WS-A1.6: on flatten routes (proxyInternalMcp === false) the external
  //    tools are now named functions (above), so the `{tool,args}` proxy
  //    envelope is DROPPED — EXCEPT when there are deferred un-authed OAuth
  //    servers, which keep a minimal lazy connect/call path. proxyInternalMcp
  //    undefined (e.g. tool-manifest) → treated as proxy mode (back-compat).
  const flattenMode = proxyInternalMcp === false;
  const keepProxyForOAuth =
    exposeFlattenedExternalTools &&
    flattenMode &&
    Array.isArray(deferredOAuthServers) &&
    deferredOAuthServers.length > 0;
  const keepExternalProxyFallback =
    exposeFlattenedExternalTools && forceExternalProxy;
  const restrictNoUserProxy =
    noUserAvailable && noUserExternalToolsPermissionSafe !== true;
  const hasAuthoritativeProxyAllowlist = proxyServerAllowlist != null;
  const noUserProxyServers = restrictNoUserProxy
    ? new Set(
        [...(proxyServerAllowlist || internalServers || [])].filter(
          (serverName) =>
            hasAuthoritativeProxyAllowlist ||
            !externallyDefinedServers?.has(serverName),
        ),
      )
    : null;
  const proxyManager = restrictNoUserProxy
    ? createServerScopedMcpManager(mcpManager, noUserProxyServers, log)
    : mcpManager;
  const proxyHasVisibleServers =
    !restrictNoUserProxy || proxyManager.serverNames.length > 0;
  if (
    proxyManager &&
    proxyHasVisibleServers &&
    (!flattenMode || keepProxyForOAuth || keepExternalProxyFallback)
  ) {
    const permissionGate = accessMode != null || permissionMode != null
      ? {
          internalServers,
          externallyDefinedServers,
          permissionMode,
          accessMode,
          activeRules,
          pathGrants,
          projectPath,
          userAvailable,
          canUseTool,
          emit,
          getRequestId,
        }
      : null;
    tools.push(createMcpProxyTool({ mcpManager: proxyManager, log, permissionGate }));
    if (restrictNoUserProxy) {
      log(
        `[pi-tools] Scoped no-user mcp proxy to internal server(s): ${proxyManager.serverNames.join(", ")}`,
      );
    }
    if (keepProxyForOAuth) {
      log(
        `[pi-tools] WS-A1.6 kept lazy mcp connect path for deferred OAuth server(s): ${deferredOAuthServers.join(", ")}`,
      );
    }
    if (keepExternalProxyFallback && flattenMode) {
      log(
        `[pi-tools] SID-174 lazy mcp proxy registered for external tools (flatten threshold exceeded)`,
      );
    }
  }

  log(`[pi-tools] Created ${tools.length} custom tools for Pi agent`);
  return { tools, toolsRef, sessionRef };
}

/**
 * Create a non-owning manager view restricted to an explicit server set.
 *
 * The view deliberately omits `connectNonOAuthUnconnected`: an empty search
 * in a no-user context must never trigger eager external connections. Every
 * operation is filtered so the compact proxy cannot leak external discovery,
 * status, connection, or invocation paths.
 */
function createServerScopedMcpManager(manager, allowedServers, log) {
  const allowed = allowedServers instanceof Set
    ? allowedServers
    : new Set(allowedServers || []);
  const serverNames = Array.isArray(manager?.serverNames)
    ? manager.serverNames.filter((name) => allowed.has(name))
    : [];
  const serverSet = new Set(serverNames);
  const filterResults = (results) =>
    (Array.isArray(results) ? results : []).filter((result) =>
      serverSet.has(result?.server),
    );
  const resolveVisibleServer = (toolName) => {
    const direct = manager.serverForTool?.(toolName) || manager.findToolServer?.(toolName);
    if (direct && serverSet.has(direct)) return direct;
    return filterResults(manager.searchTools?.(toolName)).find(
      (result) => result?.name === toolName,
    )?.server || null;
  };

  return {
    serverNames,
    async connect(serverName) {
      if (!serverSet.has(serverName)) return null;
      return manager.connect(serverName);
    },
    async listTools(serverName) {
      if (serverName) {
        if (!serverSet.has(serverName)) return [];
        return manager.listTools(serverName);
      }
      const lists = await Promise.all(
        serverNames.map((name) => manager.listTools(name)),
      );
      return lists.flat();
    },
    async callTool(serverName, toolName, args) {
      if (!serverSet.has(serverName)) {
        return {
          content: [
            {
              type: "text",
              text: `Server "${serverName}" is not available in this execution context.`,
            },
          ],
        };
      }
      return manager.callTool(serverName, toolName, args);
    },
    searchTools(query) {
      return filterResults(manager.searchTools?.(query));
    },
    async describeTool(toolName) {
      const candidate = await manager.describeTool?.(toolName);
      if (candidate && serverSet.has(candidate.server)) return candidate;
      const serverName = resolveVisibleServer(toolName);
      if (!serverName) return null;
      const tools = await manager.listTools(serverName);
      const match = (tools || []).find((tool) => tool?.name === toolName);
      return match ? { ...match, server: serverName } : null;
    },
    findToolServer: resolveVisibleServer,
    serverForTool: resolveVisibleServer,
    getStatus() {
      const status = manager.getStatus?.() || {};
      return Object.fromEntries(
        Object.entries(status).filter(([serverName]) => serverSet.has(serverName)),
      );
    },
    getOAuthStatus(serverName) {
      if (!serverSet.has(serverName)) {
        return { server: serverName, status: "unavailable", lastError: null };
      }
      return manager.getOAuthStatus?.(serverName) || {
        server: serverName,
        status: "unknown",
        lastError: null,
      };
    },
  };
}

/**
 * Create the knowledge_search tool in Pi ToolDefinition format.
 *
 * Bridges Orion's memory search (Rust IPC via invoke bridge) into
 * the Pi agent's tool system. The agent can call this tool to search
 * the user's knowledge base for relevant context.
 *
 * @param {object} deps
 * @param {function} deps.invoke - Memory invoke bridge function
 * @param {function} deps.log - Logging function
 * @returns {import('@earendil-works/pi-coding-agent').ToolDefinition}
 */
function createKnowledgeSearchTool({ invoke, log }) {
  const parameters = Type.Object({
    query: Type.String({ description: "Search query for the knowledge base" }),
    maxResults: Type.Optional(
      Type.Number({
        description: "Maximum number of results to return (default: 5)",
        default: 5,
      }),
    ),
  });

  return {
    name: "knowledge_search",
    label: "Knowledge Search",
    description:
      "Search the user's memory and knowledge base for relevant past context, " +
      "learnings, and conversations. Use when you need to recall user preferences, " +
      "find prior discussions, or search stored knowledge.",
    promptSnippet:
      "knowledge_search: Search user memory/knowledge base for relevant context",
    parameters,
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      try {
        const results = await invoke("memory_search", {
          query: params.query,
          maxResults: params.maxResults || 5,
        });

        if (!results || results.length === 0) {
          return {
            content: [{ type: "text", text: "No relevant memories found." }],
            details: { resultCount: 0 },
          };
        }

        const formatted = results
          .map(
            (r, i) =>
              `[${i + 1}] (score: ${r.score?.toFixed?.(2) ?? "?"}, source: ${r.source ?? "unknown"})` +
              `${r.path ? ` [${r.path}]` : ""}\n${r.snippet ?? ""}`,
          )
          .join("\n\n");

        return {
          content: [{ type: "text", text: formatted }],
          details: { resultCount: results.length },
        };
      } catch (err) {
        log(`[pi-tools] knowledge_search error: ${err?.message}`);
        return {
          content: [
            {
              type: "text",
              text: `Error searching memory: ${err?.message ?? String(err)}`,
            },
          ],
          details: { error: true },
        };
      }
    },
  };
}

/**
 * Create the spawn_subagent tool in Pi ToolDefinition format.
 *
 * Replicates the Claude SDK Agent/Task tool for Pi models. When agentName
 * is provided, loads the agent's definition (system prompt + tool list)
 * from prompts/agents/{agentName}.md. Otherwise, runs as a generic subagent.
 *
 * @param {object} deps
 * @param {function} deps.log - Logging function
 * @param {string} deps.cwd - Working directory for child session
 * @param {{ engine: 'pi', provider: string, modelId: string }} deps.route - Model routing
 * @param {string} [deps.effort] - Effort level for thinking
 * @param {string} [deps.agentsDir] - Path to agents directory for agent-aware delegation
 * @param {function} [deps.emit] - IPC emit function for subagentStart/subagentComplete events
 * @param {function} [deps.getRequestId] - Returns current request ID
 * @param {function} [deps.getConversationId] - Returns current conversation ID
 * @param {string[]} [deps.skillsPaths] - Skill discovery roots; forwarded to child
 *   sessions via sharedOpts → runSubagent so subagents can load SKILL.md files
 *   (ISS-20260420-005 — prior gap: subagent runner did not receive skillsPaths).
 * @returns {import('@earendil-works/pi-coding-agent').ToolDefinition}
 */
const SPAWN_SUBAGENT_CHAIN_STEP_SCHEMA = Type.Object({
  agent: Type.String({ description: "Agent name to execute for this step" }),
  task: Type.Optional(
    Type.String({
      description:
        'Task template. Variables: {task}=original prompt, {previous}=prior step output, {chain_dir}=shared artifact folder. Required for first step; defaults to "{previous}" for subsequent.',
    }),
  ),
  output: Type.Optional(
    Type.String({
      description: "Output filename to write in {chain_dir} (relative path)",
    }),
  ),
  reads: Type.Optional(
    Type.Array(Type.String(), {
      description: "Files to read from {chain_dir} before execution",
    }),
  ),
  model: Type.Optional(
    Type.String({
      description:
        'Model override for this step (e.g. "openrouter/google/gemini-2.0-flash")',
    }),
  ),
});

const SPAWN_SUBAGENT_PARALLEL_TASK_SCHEMA = Type.Object({
  agent: Type.String({ description: "Agent name to invoke" }),
  task: Type.String({ description: "Task prompt to send" }),
  model: Type.Optional(
    Type.String({
      description:
        'Model override for this task (e.g. "openrouter/google/gemini-2.0-flash")',
    }),
  ),
  cwd: Type.Optional(
    Type.String({
      description: "Working directory override for this task",
    }),
  ),
});

const SPAWN_SUBAGENT_PARAMETERS = Type.Object({
  prompt: Type.String({
    description:
      "The task description / prompt. For single mode: the agent task. For chain/parallel: the original request context.",
  }),
  agentName: Type.Optional(
    Type.String({
      description:
        'Agent name for single mode (e.g. "architect", "scribe"). Ignored in chain/parallel modes.',
    }),
  ),
  systemPrompt: Type.Optional(
    Type.String({
      description:
        "System prompt override for single mode (overrides agent definition). Ignored in chain/parallel modes.",
    }),
  ),
  mode: Type.Optional(
    Type.Union(
      [
        Type.Literal("single"),
        Type.Literal("chain"),
        Type.Literal("parallel"),
      ],
      {
        description:
          'Execution mode. "single" (default): one agent, one task. "chain": sequential pipeline. "parallel": concurrent fan-out.',
      },
    ),
  ),
  chain: Type.Optional(
    Type.Array(SPAWN_SUBAGENT_CHAIN_STEP_SCHEMA, {
      description:
        'Chain steps (required when mode="chain"). Each step runs sequentially; output feeds next via {previous} template variable.',
    }),
  ),
  parallel: Type.Optional(
    Type.Array(SPAWN_SUBAGENT_PARALLEL_TASK_SCHEMA, {
      description:
        'Parallel tasks (required when mode="parallel"). Each task runs concurrently with bounded concurrency.',
    }),
  ),
  options: Type.Optional(
    Type.Object(
      {
        concurrency: Type.Optional(
          Type.Number({
            description:
              "Max concurrent tasks for parallel mode (default: 4)",
          }),
        ),
        failFast: Type.Optional(
          Type.Boolean({
            description:
              "Cancel remaining parallel tasks on first failure (default: false)",
          }),
        ),
      },
      {
        description: "Execution options for parallel mode",
      },
    ),
  ),
});

/**
 * Return declarative metadata for the conditionally registered Pi subagent
 * tool. Catalog/build consumers use this without fabricating executable
 * RunPolicyContext authority; the runtime factory below adds execute only
 * after the trusted-context gate succeeds.
 */
export function describeSpawnSubagentTool({
  agentsDir,
  additionalAgentsDirs = [],
} = {}) {
  return {
    name: "spawn_subagent",
    label: "Spawn Subagent",
    description:
      "Delegate tasks to subagents. Three modes:\n" +
      "- single (default): One agent executes one task. Use agentName for specialized agents.\n" +
      "- chain: Sequential pipeline where each step's output feeds the next via {previous} template variable. Steps share a {chain_dir} for file artifacts.\n" +
      "- parallel: Concurrent fan-out dispatching multiple independent tasks with bounded concurrency (default 4).\n\n" +
      buildCompactAgentList(agentsDir, additionalAgentsDirs),
    promptSnippet:
      "spawn_subagent modes:\n" +
      '  Single: { prompt: "task", agentName: "architect" }\n' +
      '  Chain:  { prompt: "build feature", mode: "chain", chain: [{ agent: "planner", task: "Plan: {task}" }, { agent: "worker", task: "Implement based on plan:\\n{previous}" }] }\n' +
      '  Parallel: { prompt: "context", mode: "parallel", parallel: [{ agent: "worker", task: "task A" }, { agent: "worker", task: "task B" }], options: { concurrency: 2 } }',
    parameters: SPAWN_SUBAGENT_PARAMETERS,
  };
}

export function createSpawnSubagentTool({
  log,
  cwd,
  runPolicyContext,
  getRunPolicyContext,
  route,
  effort,
  agentsDir,
  additionalAgentsDirs = [],
  toolsRef,
  emit,
  getRequestId,
  getConversationId,
  skillsPaths,
  subagentWriter = null,
  getSubagentWriter,
  sessionType,
  canUseTool,
  noUserAvailable = false,
  capabilities,
  sandboxPolicyOverride,
  sandboxEnabled = true,
  accessMode = 'sandboxed',
  securityProfileRevision = ACCESS_POLICY_REVISION,
  activeRules = [],
  projectPath = null,
  userAvailable = true,
  commandPrefixBypass = [],
  deniedCommandPrefixes = [],
}) {
  return {
    ...describeSpawnSubagentTool({ agentsDir, additionalAgentsDirs }),
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const parentRunPolicyContext = assertTrustedRunPolicyContext(
        getRunPolicyContext?.() ?? runPolicyContext,
      );
      const mode = params.mode || "single";
      const { prompt } = params;

      // Fail before chain/parallel executors can construct any child when a
      // model-authored override targets a contained provider. Agent defaults
      // and future single-mode overrides are independently guarded inside
      // runSubagent's shared attempt boundary.
      const requestedModels =
        mode === "chain"
          ? (params.chain || []).map((step) => step?.model)
          : mode === "parallel"
            ? (params.parallel || []).map((task) => task?.model)
            : [];
      const containedModel = requestedModels.find((model) => {
        if (typeof model !== "string") return false;
        const slashIndex = model.indexOf("/");
        return slashIndex > 0 && isPiProviderContained(model.slice(0, slashIndex));
      });
      if (containedModel) {
        const provider = containedModel.slice(0, containedModel.indexOf("/"));
        return {
          content: [
            {
              type: "text",
              text: "A requested subagent provider is temporarily unavailable while Orion validates its production transport.",
            },
          ],
          details: {
            error: true,
            mode,
            code: PI_PROVIDER_CONTAINMENT_ERROR_CODE,
            reason: "provider_contained",
            provider,
          },
        };
      }

      log(
        `[pi-tools] spawn_subagent: mode=${mode}, prompt=${prompt.length} chars`,
      );

      const requestId = getRequestId ? getRequestId() : "";
      const conversationId = getConversationId ? getConversationId() : null;

      // TASK-002 (b): background flag inherited from the parent Pi session.
      // Pi has no foreground background-spawn concept; the only "background"
      // Pi sessions are cron/autopilot dispatch (sessionType === 'cron').
      // Threaded onto subagentStart.isBackground for Claude-emit parity.
      const isBackground = sessionType === "cron";

      // Shared options passed to all executors
      const sharedOpts = {
        cwd,
        runPolicyContext: parentRunPolicyContext,
        agentsDir,
        // Subagent-dispatch fix: forwarded to runSubagent → getAgentDefForSubagent
        // so plugin/vault subagents resolve regardless of catalog-cache state.
        additionalAgentsDirs,
        route,
        effort,
        log,
        emit,
        requestId,
        conversationId,
        customTools: toolsRef?.current || [],
        // ISS-20260420-005: forward skillsPaths so child sessions load the
        // same SKILL.md set as the parent. Without this, agents declaring
        // `skill:some-capability` (or similar) in frontmatter silently lack
        // the tool when invoked as a subagent.
        skillsPaths,
        signal,
        // IMPL-016: R2 writer — forwarded to runSubagent → runSingleAttempt.
        subagentWriter: getSubagentWriter?.() ?? subagentWriter,
        // TASK-002 (b): background flag for emitSubagentStart.isBackground.
        isBackground,
        // Child sessions build fresh cwd-bound Orion sandbox wrappers. Thread
        // the parent's bounded permission/capability configuration explicitly;
        // never derive these security decisions from process-global state.
        canUseTool,
        noUserAvailable: !parentRunPolicyContext.userAvailable,
        capabilities,
        sandboxPolicyOverride,
        sandboxEnabled,
        accessMode: parentRunPolicyContext.accessMode,
        securityProfileRevision: parentRunPolicyContext.securityRevision,
        activeRules: parentRunPolicyContext.activeRules,
        projectPath: parentRunPolicyContext.projectPath,
        userAvailable: parentRunPolicyContext.userAvailable,
        commandPrefixBypass,
        deniedCommandPrefixes,
        // TASK-002 (c): the outer spawn_subagent tool-call id. The chain /
        // parallel executors derive deterministic per-step/per-task toolIds
        // (`${parentToolCallId}-chain-${i}` / `-parallel-${index}`) from it so
        // each child's start/complete pair is parent-traceable. Single mode
        // already passes the stable `toolCallId` directly (below) and ignores
        // this field.
        parentToolCallId: toolCallId,
      };

      // ----- CHAIN MODE -----
      if (mode === "chain") {
        if (!params.chain || params.chain.length === 0) {
          return {
            content: [
              {
                type: "text",
                text: 'Error: mode="chain" requires a non-empty "chain" array.',
              },
            ],
            details: { error: true, mode: "chain" },
          };
        }

        log(
          `[pi-tools] spawn_subagent: chain mode with ${params.chain.length} steps`,
        );
        const chainResult = await executeChain(
          params.chain,
          prompt,
          sharedOpts,
        );
        return chainResult;
      }

      // ----- PARALLEL MODE -----
      if (mode === "parallel") {
        if (!params.parallel || params.parallel.length === 0) {
          return {
            content: [
              {
                type: "text",
                text: 'Error: mode="parallel" requires a non-empty "parallel" array.',
              },
            ],
            details: { error: true, mode: "parallel" },
          };
        }

        log(
          `[pi-tools] spawn_subagent: parallel mode with ${params.parallel.length} tasks`,
        );
        const parallelOpts = {
          ...sharedOpts,
          concurrency: params.options?.concurrency,
          failFast: params.options?.failFast,
        };
        const parallelResult = await executeParallel(
          params.parallel,
          parallelOpts,
        );
        return parallelResult;
      }

      // ----- SINGLE MODE (default, backward compatible) -----
      const { agentName, systemPrompt } = params;
      const agentToRun = agentName || "general";
      const subagentToolId = toolCallId || randomUUID();

      log(`[pi-tools] spawn_subagent: single mode, agent="${agentToRun}"`);

      const result = await runSubagent(agentToRun, prompt, {
        ...sharedOpts,
        cwd: parentRunPolicyContext.executionCwd,
        runPolicyContext: deriveChildRunPolicyContext(parentRunPolicyContext, {
          requestedCwd: parentRunPolicyContext.executionCwd,
        }),
        systemPrompt,
        toolId: subagentToolId,
        modelOverride: null,
      });

      // Format runSubagent result into Pi tool result shape.
      //
      // VAL-002 (defense-in-depth): treat empty-text success as a failure.
      // VAL-001 fixed runSingleAttempt so the Pi SDK no longer produces
      // {text: '', error: null, exitCode: 0}; the empty-text path now
      // surfaces error=EMPTY_QUERY_RESULT + exitCode=1 upstream. This
      // envelope-layer guard is the second line of defense: if any future
      // runner regression (or a third-party engine bypass) ever produces
      // an empty-text "success", we route it to the ERROR envelope rather
      // than masking it with the legacy "(subagent produced no output)"
      // placeholder.
      const isEmptyText = !result.text || result.text.trim().length === 0;
      if ((result.error && result.exitCode !== 0) || isEmptyText) {
        return {
          content: [
            {
              type: "text",
              text:
                result.text ||
                `Subagent error: ${result.error || "empty output"}`,
            },
          ],
          details: {
            error: true,
            mode: "single",
            agentName: result.agent,
            model: result.model,
            attemptedModels: result.attemptedModels,
            errorCode: result.errorCode || null,
          },
        };
      }

      return {
        content: [
          {
            type: "text",
            text: result.text,
          },
        ],
        details: {
          mode: "single",
          charCount: result.text.length,
          agentName: result.agent,
          model: result.model,
          usage: result.usage,
        },
      };
    },
  };
}

/**
 * Create the ask_user_question tool in Pi ToolDefinition format.
 *
 * Reuses the existing questionRequest → questionResponse IPC pipeline.
 * Emits the same event shape that canUseTool.mjs emits for the Claude SDK,
 * so the frontend question UI, Rust routing, and pending.mjs all work unchanged.
 *
 * @param {object} deps
 * @param {function} deps.emit - IPC emit function (stdout JSON-line)
 * @param {function} deps.getRequestId - Returns current SDK request ID
 * @param {function} deps.getConversationId - Returns current conversation ID
 * @param {function} deps.log - Logging function
 * @returns {import('@earendil-works/pi-coding-agent').ToolDefinition}
 */
export function createAskUserQuestionTool({
  emit,
  getRequestId,
  getConversationId,
  log,
  noUserAvailable = false,
}) {
  const parameters = Type.Object({
    question: Type.String({ description: "The question to ask the user" }),
    header: Type.Optional(
      Type.String({ description: "Optional header/title for the question" }),
    ),
    options: Type.Array(
      Type.Object({
        label: Type.String({ description: "Option label shown to the user" }),
        description: Type.Optional(
          Type.String({
            description: "Additional description for this option",
          }),
        ),
      }),
      {
        minItems: 2,
        description:
          "Required multiple-choice options. Provide at least two concrete options; include an 'Other / Something else' option when free text is appropriate.",
      },
    ),
    multiSelect: Type.Optional(
      Type.Boolean({
        description: "Allow selecting multiple options (default: false)",
        default: false,
      }),
    ),
  });

  return {
    name: "ask_user_question",
    label: "Ask User Question",
    description:
      "Ask the user a question and wait for their response. Use this when you need " +
      "clarification, confirmation, or input from the user before proceeding. " +
      "Always provide multiple-choice options (minimum two), with optional multi-select " +
      "and an 'Other / Something else' option when custom input is appropriate. " +
      "Call it directly — do NOT write the question (or a preamble announcing it) as " +
      "message text first; the question card renders the prompt and options itself. " +
      "Write question, header, and option text as PLAIN sentences — no markdown " +
      "(**, `, #, bullets): the card is styled UI, not a markdown document.",
    promptSnippet:
      "ask_user_question: Ask user a multiple-choice question (minimum two options) and wait for response",
    parameters,
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      // D11/D13/D14 (PLAN-askuserquestion-v2 1a.1): non-interactive parents
      // (cron, autopilot, bot child) have no consumer for questionRequest —
      // emitting would wait on pendingQuestions forever. Auto-deny at the
      // tool, mirroring the Claude-engine guard copy in handler.mjs
      // createBypassCanUseTool. Flag is parameter-plumbed (NOT env-derived:
      // in-process Pi shares env with interactive queries, which mutate
      // ORION_SESSION_TYPE per query in build-query-context.mjs).
      if (noUserAvailable) {
        log(
          `[pi-tools] ask_user_question: auto-deny (noUserAvailable — background context)`,
        );
        return {
          content: [
            {
              type: "text",
              text: "Cannot ask questions in background/eval mode — no user is present. Make a reasonable assumption and proceed.",
            },
          ],
          details: { answered: false, autoDenied: true },
        };
      }

      const options = Array.isArray(params.options) ? params.options : [];
      if (options.length < 2) {
        log(
          `[pi-tools] ask_user_question: rejected malformed call (${options.length} option(s))`,
        );
        return {
          content: [
            {
              type: "text",
              text: "ask_user_question requires at least two concrete options. Call it again with options, using an \"Other / Something else\" option if the user may need to type a custom answer.",
            },
          ],
          details: {
            answered: false,
            invalid: true,
            reason: "missing_options",
          },
        };
      }

      const questionRequestId = randomUUID();
      const requestId = getRequestId();
      const conversationId = getConversationId();

      log(
        `[pi-tools] ask_user_question: emitting question (id=${questionRequestId})`,
      );

      // D1 log-first (PLAN-askuserquestion-v2 1a.6): `preview` is dropped at
      // this mapping site. Log when a model actually sends one so the preview
      // UI (Phase 3.3) is built on observed demand, not speculation.
      if (options.some((opt) => opt && opt.preview != null)) {
        log(
          `[pi-tools] ask_user_question: model sent option.preview — dropped at mapping (D1 observability, PLAN-askuserquestion-v2)`,
        );
      }

      const questions = [
        {
          index: 0,
          question: params.question,
          header: params.header || undefined,
          options: options.map((opt, optIdx) => ({
            value: `q0_opt${optIdx}`,
            label: opt.label,
            description: opt.description,
          })),
          multiSelect: params.multiSelect || false,
        },
      ];

      emit({
        type: "questionRequest",
        id: requestId,
        requestId: questionRequestId,
        conversationId,
        questions,
      });

      try {
        const response = await waitForQuestionResponse(questionRequestId);

        if (!response.answered) {
          log(`[pi-tools] ask_user_question: question not answered`);
          return {
            content: [
              { type: "text", text: "The user did not answer the question." },
            ],
            details: { answered: false },
          };
        }

        const answerEntries = Object.entries(response.answers || {});
        const formatted =
          answerEntries.length > 0
            ? answerEntries.map(([q, a]) => `Q: ${q}\nA: ${a}`).join("\n\n")
            : "(No answer provided)";

        log(
          `[pi-tools] ask_user_question: got ${answerEntries.length} answer(s)`,
        );

        return {
          content: [{ type: "text", text: formatted }],
          details: { answered: true, answers: response.answers },
        };
      } catch (err) {
        log(`[pi-tools] ask_user_question error: ${err?.message}`);
        return {
          content: [
            {
              type: "text",
              text: `Error waiting for answer: ${err?.message ?? String(err)}`,
            },
          ],
          details: { error: true },
        };
      }
    },
  };
}

/**
/**
 * Create the TodoWrite tool in Pi ToolDefinition format.
 *
 * Named "TodoWrite" to match Claude SDK's tool name — the frontend detects
 * this via `item.name.toLowerCase().includes('todowrite')` and renders a
 * checklist indicator in ActivityStreamV3.
 *
 * The toolStart IPC event automatically carries `toolInput: { todos: [...] }`,
 * which the frontend reads as `rawInput.todos` for the item count display.
 *
 * @param {object} deps
 * @param {function} deps.log - Logging function
 * @returns {import('@earendil-works/pi-coding-agent').ToolDefinition}
 */
function createTodoWriteTool({ log }) {
  const todoItemSchema = Type.Object({
    id: Type.String({
      description: 'Unique ID for this todo item (e.g., "1", "task-auth")',
    }),
    content: Type.String({ description: "Description of the task" }),
    status: Type.Union(
      [
        Type.Literal("pending"),
        Type.Literal("in_progress"),
        Type.Literal("completed"),
      ],
      { description: "Current status of the task" },
    ),
  });

  const parameters = Type.Object({
    todos: Type.Array(todoItemSchema, {
      description:
        "The full todo list. Each call replaces the entire list — include all items with their current status.",
    }),
  });

  return {
    name: "TodoWrite",
    label: "Todo Write",
    description:
      "Track progress on multi-step tasks by maintaining a structured todo list. " +
      "Each call replaces the entire list. Include ALL items with their current status " +
      "(pending, in_progress, completed). Use this to plan work, show progress, and " +
      "keep track of what remains.",
    promptSnippet:
      "TodoWrite: Maintain a structured task checklist (pending/in_progress/completed)",
    parameters,
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const { todos } = params;

      const completed = todos.filter((t) => t.status === "completed").length;
      const inProgress = todos.filter((t) => t.status === "in_progress").length;
      const pending = todos.filter((t) => t.status === "pending").length;

      const summary =
        `Todo list updated: ${completed}/${todos.length} completed` +
        (inProgress > 0 ? `, ${inProgress} in progress` : "") +
        (pending > 0 ? `, ${pending} pending` : "");

      log(`[pi-tools] TodoWrite: ${summary}`);

      return {
        content: [{ type: "text", text: summary }],
        details: { total: todos.length, completed, inProgress, pending },
      };
    },
  };
}

/**
 * Create the MCP proxy tool — brokers external (.mcp.json) AND internal SDK
 * MCP servers (orion / canvas / orion-tools) when a CombinedMcpManager is
 * supplied. Phase 5 (2026-04-28).
 *
 * Single tool that discovers and calls tools from any reachable MCP server.
 * Costs ~200 context tokens vs thousands for registering each MCP tool
 * individually. The OpenAI strict-validator never sees internal tool
 * schemas at session start because they are not in `customTools` — they
 * are only revealed at `mcp.describe()` time.
 *
 * Modes: search → describe → call (discover-then-use pattern)
 *
 * @param {object} deps
 * @param {import('./external-mcp-manager.mjs').ExternalMcpManager
 *   | import('./internal-mcp-manager.mjs').InternalMcpManager
 *   | import('./combined-mcp-manager.mjs').CombinedMcpManager} deps.mcpManager
 * @param {function} deps.log
 * @param {{ internalServers?: Set<string>, externallyDefinedServers?: Set<string>,
 *   permissionMode?: string,
 *   canUseTool?: function, emit?: function, getRequestId?: function } | null}
 *   [deps.permissionGate] - P1.1 per-tool permission gate context. When set,
 *   mcpCall runs decideMcpToolPermission on `mcp__<server>__<tool>` BEFORE
 *   manager.callTool: deny → refusal text (manager never called); prompt →
 *   routed through canUseTool (the session's permissionRequest IPC bridge,
 *   same closure the Claude engine uses). hasPromptBridge is derived from
 *   canUseTool presence — autopilot threads no canUseTool, so 'ask'/no-row
 *   resolves to the mode default instead of a prompt nobody can answer.
 * @returns {import('@earendil-works/pi-coding-agent').ToolDefinition}
 */
function createMcpProxyTool({ mcpManager, log, permissionGate = null }) {
  const parameters = Type.Object({
    tool: Type.Optional(
      Type.String({
        description: "Tool name to call (from search/describe results)",
      }),
    ),
    args: Type.Optional(
      Type.String({ description: "Tool arguments as a JSON string" }),
    ),
    search: Type.Optional(
      Type.String({
        description: "Search for tools by keyword across all servers",
      }),
    ),
    describe: Type.Optional(
      Type.String({
        description: "Get full parameter schema for a specific tool",
      }),
    ),
    connect: Type.Optional(
      Type.String({ description: "Connect to a specific server by name" }),
    ),
    server: Type.Optional(
      Type.String({ description: "Filter to a specific server" }),
    ),
  });

  return {
    name: "mcp",
    label: "MCP",
    description:
      "Gateway to MCP tool servers (external user-configured AND internal Orion). " +
      "Workflow: (1) search for tools by keyword, " +
      "(2) describe a tool to see its parameters, (3) call it with args. " +
      "Available servers: " +
      mcpManager.serverNames.join(", ") +
      ".",
    promptSnippet:
      "mcp: Gateway to MCP tools (external + internal) — search, describe, call. Servers: " +
      mcpManager.serverNames.join(", "),
    parameters,
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      try {
        if (params.tool) return await mcpCall(mcpManager, params, log, permissionGate, toolCallId);
        if (params.search) return await mcpSearch(mcpManager, params, log);
        if (params.describe) return await mcpDescribe(mcpManager, params, log);
        if (params.connect) return await mcpConnect(mcpManager, params, log);
        return mcpStatus(mcpManager);
      } catch (err) {
        log(`[pi-tools] mcp proxy error: ${err?.message}`);
        return {
          content: [{ type: "text", text: `MCP error: ${err?.message}` }],
        };
      }
    },
  };
}

async function mcpCall(manager, params, log, permissionGate = null, toolCallId = null) {
  const { tool: toolName, args: argsStr, server } = params;

  // WS-A1.5: resolve the owning server via the connection-free routing index
  // (disk snapshots + connected scan) — NEVER an all-server connect fan-out
  // (the old fan-out drove an OAuth browser storm and still returned empty).
  let serverName = server || manager.serverForTool?.(toolName) || manager.findToolServer(toolName);
  if (!serverName) {
    // VAL-004: if a server is mid-OAuth (browser opened, status
    // 'authenticating'), the tool genuinely isn't connectable yet — surface
    // the re-ask message instead of the generic "not found" text so the user
    // knows to approve + retry rather than assuming the tool is missing.
    if (typeof manager.getOAuthStatus === "function") {
      for (const name of manager.serverNames) {
        const oauth = manager.getOAuthStatus(name);
        if (oauth?.status === "authenticating") {
          return {
            content: [
              {
                type: "text",
                text: `Opened a browser to authorize "${name}". Approve it in the browser; I'll be able to use it on your next message.`,
              },
            ],
          };
        }
      }
    }
    // No fan-out. The tool isn't in any on-disk snapshot and isn't on a
    // connected server — it's either genuinely unknown or owned by a
    // configured-but-unauthenticated server. Tell the model to discover/connect
    // rather than implying the tool is missing.
    return {
      content: [
        {
          type: "text",
          text: `Tool "${toolName}" not found on any connected MCP server. Use search to discover tools, or connect the owning server first with the connect parameter.`,
        },
      ],
    };
  }

  let args = {};
  if (argsStr) {
    try {
      args = JSON.parse(argsStr);
    } catch {
      return {
        content: [{ type: "text", text: `Invalid JSON in args: ${argsStr}` }],
      };
    }
  }

  const mandatoryHardDenyReason = getToolHardDenyReason(toolName, args);
  if (mandatoryHardDenyReason) {
    log(`[pi-tools] mcp call denied (hard_floor): ${serverName}/${toolName}`);
    return {
      content: [{ type: "text", text: mandatoryHardDenyReason }],
      details: { denied: true, reason: "hard_floor" },
    };
  }

  // P1.1 (G1): per-tool permission gate. The proxy path previously had ZERO
  // permission logic — an explicit 'block' row executed anyway on Pi. Runs the
  // SAME shared decision tree as Claude canUseTool + the Pi middleware,
  // synthesized over `mcp__<server>__<tool>`, BEFORE manager.callTool.
  if (permissionGate) {
    const {
      internalServers,
      externallyDefinedServers,
      permissionMode,
      accessMode,
      activeRules,
      pathGrants = [],
      projectPath,
      userAvailable: configuredUserAvailable,
      canUseTool,
    } =
      permissionGate;
    const userAvailable =
      configuredUserAvailable === true && typeof canUseTool === "function";
    const fullName = `mcp__${serverName}__${toolName}`;
    // #587 Phase C (D7): the same containment computation as the named-tool
    // middleware and canUseTool — every declared path argument, relative to
    // the authoritative project root.
    const obligations = enumerateResourceObligations(toolName, args, { containmentRoot: projectPath });
    const decision = decideMcpToolPermission({
      engine: 'pi',
      serverName,
      toolName,
      internalServers,
      // P3.2 (G19): de-trust name-colliding externally-defined servers.
      externallyDefinedServers,
      accessMode,
      activeRules,
      projectPath,
      containment: containmentForObligations(obligations, projectPath, { pathGrants }),
      userAvailable,
      input: args,
      log,
    });

    if (decision.behavior === "deny") {
      log(
        `[pi-tools] mcp call denied (${decision.source}): ${serverName}/${toolName}`,
      );
      return {
        content: [
          {
            type: "text",
            text:
              decision.message ||
              `Tool "${toolName}" on server "${serverName}" is blocked by your permission settings`,
          },
        ],
        details: { denied: true, reason: decision.source },
      };
    }

    if (decision.behavior === "prompt") {
      if (typeof canUseTool !== "function") {
        return {
          content: [{ type: "text", text: `Tool "${fullName}" requires approval, but no user is available.` }],
          details: { denied: true, reason: "user_unavailable" },
        };
      }
      // Route through the session's boundCanUseTool — the SAME closure +
      // permissionRequest IPC bridge the Claude engine uses (emits the
      // prompt, pauses the lock timer, awaits the user's response).
      // B5 (#587): the proxy's own tool-call id correlates the prompt with
      // the `mcp` gateway card in the transcript.
      const response = await canUseTool(fullName, args, {
        toolCallId,
        resourceObligations: toWireObligations(obligations),
      });
      if (response?.behavior !== "allow") {
        log(`[pi-tools] mcp call denied by user: ${serverName}/${toolName}`);
        return {
          content: [
            {
              type: "text",
              text:
                response?.message ||
                `User denied permission for "${fullName}".`,
            },
          ],
          details: { denied: true, reason: "user_denied" },
        };
      }
      if (response.updatedInput && typeof response.updatedInput === "object") {
        args = response.updatedInput;
      }
    }
  }

  log(`[pi-tools] mcp call: ${serverName}/${toolName}`);
  const result = await manager.callTool(serverName, toolName, args);

  const text = (result.content || [])
    .map((c) => (c.type === "text" ? c.text : `[${c.type}]`))
    .join("\n");

  return { content: [{ type: "text", text: text || "(empty response)" }] };
}

async function mcpSearch(manager, params, log) {
  let results = manager.searchTools(params.search);
  if (results.length === 0 && Array.isArray(manager.serverNames)) {
    // WS-A1.5: on an empty result, seed discovery WITHOUT the old all-server
    // fan-out. searchTools only scans connected servers; a fresh Pi session
    // hasn't connected anything. We connect ONLY the browser-safe (non-OAuth,
    // e.g. stdio exa/firecrawl) configured servers and re-search. OAuth (url/
    // auth) servers are never eager-connected here — that was the browser-storm
    // bug — they require an explicit `connect`. This both discovers web/stdio
    // tools AND persists their snapshots so future sessions route from disk.
    if (typeof manager.connectNonOAuthUnconnected === "function") {
      await manager.connectNonOAuthUnconnected();
    }
    results = manager.searchTools(params.search);
  }
  if (results.length === 0) {
    return {
      content: [
        {
          type: "text",
          text: `No tools matching "${params.search}". Try connecting servers first with the connect parameter.`,
        },
      ],
    };
  }

  const formatted = results
    .map(
      (r) =>
        `• ${r.name} (server: ${r.server})${r.description ? `\n  ${r.description.slice(0, 120)}` : ""}`,
    )
    .join("\n");

  return {
    content: [
      { type: "text", text: `Found ${results.length} tools:\n\n${formatted}` },
    ],
  };
}

async function mcpDescribe(manager, params, log) {
  // Phase 5b (lite-plan/mcp-proxy-model-gate-2026-04-29): when the caller
  // passes `server`, scope the lookup to that server so an external MCP
  // exposing a colliding name (e.g. `read_file`) cannot shadow the
  // requested internal tool. Falls back to the legacy bare-name path
  // when `server` is omitted (preserves all existing call sites).
  let tool = await describeToolWithOptionalServer(
    manager,
    params.describe,
    params.server,
    log,
  );
  if (!tool) {
    // WS-A1.5: no all-server fan-out. If the caller named a server, connect ONLY
    // that one (explicit intent — one server, never a storm). Otherwise seed the
    // browser-safe (non-OAuth) servers and retry. OAuth servers are reached only
    // via an explicit `connect`.
    if (params.server) {
      await manager.connect(params.server).catch((err) => {
        log(
          `[pi-tools] mcp describe: connect("${params.server}") failed: ${err?.message ?? String(err)}`,
        );
      });
    } else if (typeof manager.connectNonOAuthUnconnected === "function") {
      await manager.connectNonOAuthUnconnected();
    }
    tool = await describeToolWithOptionalServer(
      manager,
      params.describe,
      params.server,
      log,
    );
  }
  if (!tool) {
    const where = params.server
      ? ` on server "${params.server}"`
      : "";
    return {
      content: [
        {
          type: "text",
          text: `Tool "${params.describe}"${where} not found.`,
        },
      ],
    };
  }

  const schema = tool.inputSchema
    ? JSON.stringify(tool.inputSchema, null, 2)
    : "(no schema)";

  return {
    content: [
      {
        type: "text",
        text: `## ${tool.name} (server: ${tool.server})\n\n${tool.description || "(no description)"}\n\n### Parameters\n\`\`\`json\n${schema}\n\`\`\``,
      },
    ],
  };
}

/**
 * Resolve a tool definition by name, optionally scoped to a specific server.
 *
 * When `serverName` is provided, verify the tool exists on that server
 * (avoids the external-first shadowing rule in CombinedMcpManager) AND
 * preserve the inputSchema from the standard describe path. When omitted,
 * fall back to the standard `manager.describeTool(toolName)` flow.
 *
 * Implementation note: InternalMcpManager.listTools(serverName) intentionally
 * strips `inputSchema` (matches the wire shape of the bridged listTools
 * response). To keep the schema in the response, we use describeTool() to
 * fetch the full record AND verify the resolved server matches the
 * requested one — only returning the result when it does. This is the
 * minimal change that gives us collision-safety without losing schemas.
 *
 * @param {object} manager - CombinedMcpManager / ExternalMcpManager / InternalMcpManager
 * @param {string} toolName
 * @param {string} [serverName]
 * @param {function} log
 * @returns {Promise<{ name: string, server: string, description?: string, inputSchema?: object } | null>}
 */
export async function describeToolWithOptionalServer(
  manager,
  toolName,
  serverName,
  log,
) {
  if (!serverName || typeof serverName !== "string") {
    return manager.describeTool(toolName);
  }
  if (!manager.serverNames.includes(serverName)) {
    return null;
  }

  // Path A: ask the standard describeTool() and verify ownership. This
  // returns the full record including inputSchema. If the caller asked
  // for an internal tool but the standard path resolves to an external
  // server (the shadowing case we're guarding against), fall through.
  let candidate = null;
  try {
    candidate = await manager.describeTool(toolName);
  } catch (err) {
    log(
      `[pi-tools] mcp describe: describeTool("${toolName}") failed: ${err?.message ?? String(err)}`,
    );
  }
  if (candidate && candidate.server === serverName) {
    return candidate;
  }

  // Path B: the standard path resolved to a different server (or didn't
  // resolve at all). Walk the requested server's list and merge the
  // inputSchema from any tool def we can recover. listTools may strip
  // inputSchema, so we accept that and return what we have — the agent
  // will have the name + description and can call with empty args; this
  // is still strictly better than the external-shadow failure mode.
  try {
    const tools = await manager.listTools(serverName);
    const match = (tools || []).find((t) => t && t.name === toolName);
    if (match) {
      return {
        name: match.name,
        server: serverName,
        description: match.description,
        inputSchema: match.inputSchema,
      };
    }
  } catch (err) {
    log(
      `[pi-tools] mcp describe: listTools("${serverName}") failed: ${err?.message ?? String(err)}`,
    );
  }
  return null;
}

async function mcpConnect(manager, params, log) {
  const conn = await manager.connect(params.connect);
  if (!conn) {
    // VAL-004: the OAuth flow is non-blocking — the first connect to an
    // unconnected OAuth server opens a browser (handled elsewhere) and the
    // manager flips that server's status to 'authenticating', returning null.
    // Surface a clear re-ask message so the user knows to approve + retry.
    const oauth =
      typeof manager.getOAuthStatus === "function"
        ? manager.getOAuthStatus(params.connect)
        : null;
    if (oauth?.status === "authenticating") {
      return {
        content: [
          {
            type: "text",
            text: `Opened a browser to authorize "${params.connect}". Approve it in the browser; I'll be able to use it on your next message.`,
          },
        ],
      };
    }
    return {
      content: [
        {
          type: "text",
          text: `Failed to connect to "${params.connect}". Will retry after 60s backoff.`,
        },
      ],
    };
  }
  const toolNames = conn.tools.map((t) => t.name).join(", ");
  return {
    content: [
      {
        type: "text",
        text: `Connected to "${params.connect}" — ${conn.tools.length} tools: ${toolNames}`,
      },
    ],
  };
}

function mcpStatus(manager) {
  const status = manager.getStatus();
  const lines = Object.entries(status).map(
    ([name, s]) =>
      `• ${name}: ${s.status} (${s.tools} tools${s.idle ? `, idle ${Math.round(s.idle / 1000)}s` : ""})`,
  );
  return {
    content: [
      { type: "text", text: `MCP Server Status:\n\n${lines.join("\n")}` },
    ],
  };
}

/**
 * The single user-facing slug for every Claude transport in switch_model.
 * Pi's built-in subscription provider already uses this exact slug.
 */
const CLAUDE_DISPLAY_PROVIDER = "anthropic";

/**
 * Present the two Claude transports as ONE unified `anthropic/claude-*` view
 * for switch_model DISPLAY (list + search).
 *
 * Claude reaches Pi two ways that register the SAME `claude-*` catalog ids:
 *   - `anthropic`        — the subscription OAuth route (present only when the
 *                          user has signed in to their Claude subscription).
 *   - `orion-anthropic`  — the Orion-owned Credits / BYOK transport, registered
 *                          from the same anthropic catalog via
 *                          getModel('anthropic', id); also where bare `claude-*`
 *                          strings route post Pi-migration.
 * A user should never have to know or pick between them — they want "Claude".
 *
 * This collapses both onto `anthropic/<id>`:
 *   1. De-dup, preferring the subscription entry: when the same id is offered by
 *      BOTH providers, drop the `orion-anthropic` copy (the native subscription
 *      row already carries that id).
 *   2. Relabel the remaining `orion-anthropic` entries to the `anthropic` slug,
 *      so a non-subscription user sees a clean `anthropic/claude-*` row instead
 *      of the internal `orion-anthropic/` transport slug.
 *
 * Never hides the only route: an `orion-anthropic` model with no subscription
 * counterpart is relabeled and KEPT, so a non-subscriber always sees Claude
 * (the pre-Pi-migration F3 bug a blanket hide would reintroduce).
 *
 * Display-only — the actual transport is preserved in the registry; the `switch`
 * action resolves `anthropic/<id>` back to whichever transport is available
 * (see the switch handler's fallback) and reports the REAL provider on the
 * modelChange telemetry event.
 *
 * @param {Array<{provider: string, id: string}>} models
 * @param {string} orionAnthropicProvider - the ORION_ANTHROPIC_PROVIDER slug
 * @returns {Array<{provider: string, id: string}>} display-normalized copies
 */
function unifyClaudeTransports(models, orionAnthropicProvider) {
  const subscriptionIds = new Set(
    models
      .filter((m) => m.provider === CLAUDE_DISPLAY_PROVIDER)
      .map((m) => m.id),
  );
  const out = [];
  for (const m of models) {
    if (m.provider !== orionAnthropicProvider) {
      out.push(m);
      continue;
    }
    // orion-anthropic entry: drop as a duplicate when the subscription provider
    // already offers this id; otherwise relabel to the unified `anthropic` slug.
    if (subscriptionIds.has(m.id)) continue;
    out.push({ ...m, provider: CLAUDE_DISPLAY_PROVIDER });
  }
  return out;
}

/**
 * Create the switch_model tool in Pi ToolDefinition format.
 *
 * Supports three actions:
 * - list: Show all available models (those with configured auth)
 * - search: Filter models by name/provider
 * - switch: Change the active model for this session
 */
function createSwitchModelTool({ log, emit, getRequestId, sessionRef }) {
  const parameters = Type.Object({
    action: Type.Union(
      [Type.Literal("list"), Type.Literal("search"), Type.Literal("switch")],
      {
        description:
          "Action: list available models, search by name/provider, or switch to a specific model",
      },
    ),
    query: Type.Optional(
      Type.String({
        description:
          'Search query for "search" action, or "provider/modelId" for "switch" action',
      }),
    ),
    provider: Type.Optional(
      Type.String({
        description: 'Provider name filter (e.g., "google", "openai")',
      }),
    ),
    modelId: Type.Optional(
      Type.String({
        description:
          'Exact model ID for "switch" action (e.g., "gemini-2.5-flash")',
      }),
    ),
  });

  return {
    name: "switch_model",
    label: "Switch Model",
    description:
      "List available AI models, search by name or provider, or switch the active model " +
      "for this conversation. Use when the user asks for a different model, wants something " +
      "cheaper/faster/stronger, or you determine a different model would better serve the task.",
    promptSnippet:
      "switch_model: List, search, or switch AI models mid-conversation",
    parameters,
    async execute(toolCallId, params) {
      const { getOrCreateModelRegistry, ORION_ANTHROPIC_PROVIDER } = await import(
        "./pi-model-registry.mjs"
      );
      const { modelRegistry } = getOrCreateModelRegistry();

      const { action, query, provider, modelId } = params;

      if (action === "list") {
        const available = unifyClaudeTransports(
          modelRegistry
            .getAvailable()
            .filter((model) => !isPiProviderContained(model.provider)),
          ORION_ANTHROPIC_PROVIDER,
        );
        if (available.length === 0) {
          return {
            content: [
              {
                type: "text",
                text: "No models with configured API keys found.",
              },
            ],
            details: { count: 0 },
          };
        }
        const formatted = available
          .map(
            (m) =>
              `- ${m.provider}/${m.id} (${m.name})${m.reasoning ? " [reasoning]" : ""} — context: ${m.contextWindow}`,
          )
          .join("\n");
        return {
          content: [
            {
              type: "text",
              text: `Available models (${available.length}):\n${formatted}`,
            },
          ],
          details: { count: available.length },
        };
      }

      if (action === "search") {
        const available = unifyClaudeTransports(
          modelRegistry
            .getAvailable()
            .filter((model) => !isPiProviderContained(model.provider)),
          ORION_ANTHROPIC_PROVIDER,
        );
        const q = (query || "").toLowerCase();
        const p = (provider || "").toLowerCase();
        const filtered = available.filter((m) => {
          if (p && !m.provider.toLowerCase().includes(p)) return false;
          if (
            q &&
            !m.id.toLowerCase().includes(q) &&
            !m.name.toLowerCase().includes(q) &&
            !m.provider.toLowerCase().includes(q)
          )
            return false;
          return true;
        });
        const formatted = filtered
          .map(
            (m) =>
              `- ${m.provider}/${m.id} (${m.name})${m.reasoning ? " [reasoning]" : ""}`,
          )
          .join("\n");
        return {
          content: [
            {
              type: "text",
              text:
                filtered.length > 0
                  ? `Found ${filtered.length} model(s):\n${formatted}`
                  : "No models matching your search.",
            },
          ],
          details: { count: filtered.length },
        };
      }

      if (action === "switch") {
        let targetProvider = provider;
        let targetModelId = modelId;
        if (!targetProvider && !targetModelId && query) {
          const slashIdx = query.indexOf("/");
          if (slashIdx > 0) {
            targetProvider = query.slice(0, slashIdx);
            targetModelId = query.slice(slashIdx + 1);
          } else {
            const available = modelRegistry.getAvailable();
            const matches = available.filter(
              (m) =>
                m.id.toLowerCase() === query.toLowerCase() ||
                m.name.toLowerCase() === query.toLowerCase(),
            );
            // Prefer the subscription `anthropic` transport when a bare name
            // resolves to a Claude model offered by both providers (mirrors the
            // list/search de-dup preference).
            const match =
              matches.find((m) => m.provider === CLAUDE_DISPLAY_PROVIDER) ??
              matches[0];
            if (match) {
              targetProvider = match.provider;
              targetModelId = match.id;
            }
          }
        }

        if (!targetProvider || !targetModelId) {
          return {
            content: [
              {
                type: "text",
                text: 'Could not resolve model. Use provider and modelId, or query as "provider/modelId".',
              },
            ],
            details: { error: true },
          };
        }

        if (isPiProviderContained(targetProvider)) {
          return {
            content: [
              {
                type: "text",
                text: "That provider is temporarily unavailable while Orion validates its production transport.",
              },
            ],
            details: {
              error: true,
              code: PI_PROVIDER_CONTAINMENT_ERROR_CODE,
              reason: "provider_contained",
              provider: targetProvider,
            },
          };
        }

        // Unified-label resolution: the user selects `anthropic/claude-*` (the
        // single Claude slug switch_model presents), but for a non-subscription
        // user that id lives only on the internal `orion-anthropic` transport.
        // Fall back to it transparently. `realProvider` is the transport that
        // actually runs (→ modelChange telemetry + billing truth);
        // `displayProvider` is the unified slug echoed back to the agent.
        let realProvider = targetProvider;
        let model = modelRegistry.find(targetProvider, targetModelId);
        if (!model && targetProvider === CLAUDE_DISPLAY_PROVIDER) {
          const orionModel = modelRegistry.find(
            ORION_ANTHROPIC_PROVIDER,
            targetModelId,
          );
          if (orionModel) {
            model = orionModel;
            realProvider = ORION_ANTHROPIC_PROVIDER;
          }
        }
        const displayProvider =
          realProvider === ORION_ANTHROPIC_PROVIDER
            ? CLAUDE_DISPLAY_PROVIDER
            : realProvider;
        if (!model) {
          return {
            content: [
              {
                type: "text",
                text: `Model not found: ${targetProvider}/${targetModelId}`,
              },
            ],
            details: { error: true },
          };
        }

        if (!modelRegistry.hasConfiguredAuth(model)) {
          return {
            content: [
              {
                type: "text",
                text: `No API key configured for ${displayProvider}. Cannot switch.`,
              },
            ],
            details: { error: true },
          };
        }

        const session = sessionRef.current;
        if (!session) {
          return {
            content: [
              {
                type: "text",
                text: "Session not available. Cannot switch model.",
              },
            ],
            details: { error: true },
          };
        }

        const previousModel = session.agent?.state?.model;
        const previousProvider = previousModel?.provider;
        const previousModelId = previousModel?.id;

        const requestId = getRequestId();

        // ISS-20260414-001: emit modelChange AFTER setModel resolves so the UI
        // never reflects a switch that failed mid-flight. The previous* values
        // are captured above (pre-switch) so the event payload stays correct.
        // The event carries `realProvider` (not the unified display slug) so
        // Langfuse traces + the `metadata.liveModel` diagnostic report the
        // transport that ACTUALLY runs — billing keys off the real turn model,
        // never this label.
        await session.setModel(model);
        emit({
          type: "modelChange",
          id: requestId,
          provider: realProvider,
          modelId: targetModelId,
          modelName: model.name || targetModelId,
          previousProvider: previousProvider || null,
          previousModelId: previousModelId || null,
          source: "set",
        });
        log(
          `[pi-tools] switch_model: switched to ${realProvider}/${targetModelId}` +
            (realProvider === displayProvider ? "" : ` (shown as ${displayProvider})`),
        );

        // The agent selected the unified `anthropic/<id>` label, so echo that
        // back — the internal transport is not something it needs to reason about.
        return {
          content: [
            {
              type: "text",
              text: `Switched to ${model.name} (${displayProvider}/${targetModelId}). The new model will be used for subsequent messages.`,
            },
          ],
          details: {
            switched: true,
            provider: displayProvider,
            modelId: targetModelId,
          },
        };
      }

      return {
        content: [
          {
            type: "text",
            text: `Unknown action: ${action}. Use list, search, or switch.`,
          },
        ],
        details: { error: true },
      };
    },
  };
}

// =============================================================================
// IMPL-1: Agent Discovery Tools (deferred catalog)
// =============================================================================

/**
 * Build a compact one-line-per-agent list for embedding in spawn_subagent description.
 * ~500 chars total instead of ~120K tokens of full XML catalog.
 */
/**
 * Build compact agent list synchronously from the cached catalog.
 * loadAgentCatalog() caches after first call — by the time createOrionTools
 * runs, handler.mjs has already called loadAgentCatalog (line 1774), so the
 * cache is warm and this is a fast Map lookup.
 */
/**
 * VAL-006: Filter an agent catalog to dispatchable, non-archived agents.
 *
 * Defense-in-depth: loadAgentCatalog already applies this same gate at the
 * source (pi-agent-loader.mjs), but spawn_subagent's description string and
 * the agents_list tool output are the surfaces the MODEL reads to decide who
 * to dispatch — so we filter again here to guarantee chat-only / archived
 * helpers are never advertised even if the upstream catalog shape changes.
 *
 * Each AgentDef carries `slug`, `visibility` (raw config value or null), and
 * `sourceLayer` ('builtin'|'vault'). resolveVisibility applies the default
 * policy; isDispatchable accepts 'subagent' | 'both'. Older AgentDefs without
 * these fields (defensive) fall back to slug=name and a 'both' default.
 *
 * @param {Array<{name:string, slug?:string, visibility?:string|null, sourceLayer?:string, description?:string}>} catalog
 * @returns {Array}
 */
function filterDispatchableAgents(catalog) {
  if (!Array.isArray(catalog)) return [];
  return catalog.filter((a) => {
    const slug = a.slug || a.name;
    if (!slug) return false;
    if (isArchived(slug)) return false;
    const effective = resolveVisibility(slug, a.visibility ?? null, {
      isBuiltin: a.sourceLayer === "builtin",
    });
    return isDispatchable(effective);
  });
}

function buildCompactAgentList(agentsDir, additionalAgentsDirs = []) {
  try {
    // Dynamic import is async, but loadAgentCatalog is sync (reads from cache).
    // We call it lazily from the tool factory which has already loaded the catalog.
    // Fallback: return a hint to use agents_list tool.
    const { loadAgentCatalog } = _agentLoaderRef;
    if (!loadAgentCatalog)
      return "Available agents: use agents_list tool to discover";
    // VAL-006: this string is the spawn_subagent tool DESCRIPTION (model-facing)
    // — chat-only / archived helpers must not be advertised as dispatch targets.
    // Pass the plugin+vault dirs so the description lists those agents too AND
    // hits the same cache key run-pi-engine populated (never resets it to null).
    const catalog = filterDispatchableAgents(
      loadAgentCatalog(agentsDir, { additionalAgentsDirs }),
    );
    if (!catalog || catalog.length === 0)
      return "Available agents: (none loaded)";
    const lines = catalog.map(
      (a) => `${a.name}: ${(a.description || "").split("\n")[0].slice(0, 60)}`,
    );
    return "Available agents:\n" + lines.join("\n");
  } catch {
    return "Available agents: use agents_list tool to discover";
  }
}

/**
 * VAL-006 test hook — synchronous wrapper around buildCompactAgentList using
 * the static loadAgentCatalog import (the production lazy `_agentLoaderRef` may
 * not be populated yet inside a unit test's first tick). Not used in
 * production code paths.
 *
 * @param {string} [agentsDir]
 * @returns {string}
 */
export function __buildCompactAgentListForTest(agentsDir) {
  // Ensure the lazy ref is populated synchronously for deterministic tests.
  if (!_agentLoaderRef.loadAgentCatalog) {
    _agentLoaderRef.loadAgentCatalog = _loadAgentCatalogStatic;
  }
  return buildCompactAgentList(agentsDir);
}

/**
 * agents_list tool — returns compact list of all available agents.
 * Replaces the 120K-token agent catalog that was injected into every system prompt.
 */
function createAgentsListTool({ agentsDir, additionalAgentsDirs = [], log }) {
  return {
    name: "agents_list",
    label: "List Agents",
    description:
      "List all available agents with their names and descriptions. Use before spawn_subagent if you need to discover which agents are available.",
    parameters: Type.Object({}),
    async execute() {
      try {
        const { loadAgentCatalog } = await import("./pi-agent-loader.mjs");
        // VAL-006: agents_list is model-facing discovery for spawn_subagent —
        // filter to dispatchable, non-archived agents (defense-in-depth on top
        // of loadAgentCatalog's source filter). Pass the plugin+vault dirs so
        // discovery includes them (and the cache key matches run-pi-engine's
        // populated catalog — never resetting _cachedAdditionalDirs to null).
        const catalog = filterDispatchableAgents(
          loadAgentCatalog(agentsDir, { additionalAgentsDirs }),
        );
        if (!catalog || catalog.length === 0) {
          return { content: [{ type: "text", text: "No agents available." }] };
        }
        const list = catalog.map((a) => ({
          name: a.name,
          description: (a.description || "").split("\n")[0],
          tools: a.tools || [],
        }));
        return {
          content: [{ type: "text", text: JSON.stringify(list, null, 2) }],
        };
      } catch (err) {
        log(`[pi-tools] agents_list error: ${err?.message}`);
        return {
          content: [
            { type: "text", text: `Failed to list agents: ${err?.message}` },
          ],
          details: { error: true },
        };
      }
    },
  };
}

/**
 * agent_info tool — returns details for a specific agent by name.
 *
 * VAL-009 (2026-05-05): routes through getAgentDefForSubagent so the body
 * field excludes SOUL.md + MEMORY.md content. agent_info is a discovery
 * tool whose result flows into the calling model's tool-call context;
 * exposing one agent's persona (SOUL) and seed memory (MEMORY) to ANY other
 * model violates the D9 spirit (SOUL+MEMORY only flow into the agent they
 * belong to via that agent's own session bootstrap path). The AGENTS.md
 * body, name, description, tools, and other config fields remain visible —
 * those ARE the discovery surface this tool is for.
 */
function createAgentInfoTool({ agentsDir, additionalAgentsDirs = [], log }) {
  return {
    name: "agent_info",
    label: "Agent Info",
    description:
      "Get details for a specific agent by name. Returns the agent definition including system prompt body (AGENTS.md), tools, and configuration. Persona and seed memory are intentionally excluded — those belong to the agent's own session bootstrap.",
    parameters: Type.Object({
      name: Type.String({
        description: 'Agent name (e.g. "architect", "scribe")',
      }),
    }),
    async execute({ name: agentName }) {
      try {
        const { getAgentDefForSubagent } = await import(
          "./pi-agent-loader.mjs"
        );
        const agent = getAgentDefForSubagent(
          agentName,
          agentsDir,
          additionalAgentsDirs,
        );
        if (!agent) {
          return {
            content: [
              {
                type: "text",
                text: `Agent "${agentName}" not found. Use agents_list to see available agents.`,
              },
            ],
            details: { error: true },
          };
        }
        return {
          content: [{ type: "text", text: JSON.stringify(agent, null, 2) }],
        };
      } catch (err) {
        log(`[pi-tools] agent_info error: ${err?.message}`);
        return {
          content: [
            { type: "text", text: `Failed to get agent info: ${err?.message}` },
          ],
          details: { error: true },
        };
      }
    },
  };
}
