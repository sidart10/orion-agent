/**
 * pi-host-services — the PRODUCTION host services surface feeding all 8
 * @orion/pi-runtime adapters (Spec 6 A2, brief M5/M7/M8/M10/M11/M17 + OQ3).
 *
 * Built once per FRESH package-profile-standard construction by the
 * PiSessionHost and handed to the package extension through the frozen
 * runtime context (engine/orion-runtime-package.mjs). Every service closure
 * closes over per-query host state — the branded RunPolicyContext NEVER
 * rides the context slot (Contract 3; the boundCanUseTool closure carries
 * the authority internally).
 *
 * Parity bindings (the parity oracle in
 * tests/unit/sidecar/engine/pi-package-cutover-parity.spec.ts is the
 * enforcement point):
 *
 *   M5  — `mcp.listTools` applies the SAME base-name dedup the retired
 *         createOrionTools bridge loop applied: a def whose bare name
 *         collides with a HOST-registered residue tool (knowledge_search
 *         today) is excluded from the package view. `spawn_session` never
 *         crosses this surface (H1 — pi-mcp-services parity).
 *   M7  — proxy-mode suppression / flatten cap / no-user suppression /
 *         composio strip are applied UPSTREAM by buildPiCustomTools'
 *         packageMode (the packageSurface input to this module is already
 *         gate-filtered); the package stays policy-free.
 *   M8  — `permissions.authorize` IS the per-query boundCanUseTool
 *         (query/build-permission-context.mjs). toolGuard is the single
 *         permission home for package tools; recording is fused inside the
 *         closure, so a second gate would double-record. EXCEPTION
 *         (SPEC6-V1): the two adapter-owned bare control-plane tools
 *         (spawn_subagent, ask_user_question) resolve host-side with the
 *         retired middleware's trustedControlPlane semantics — still
 *         exactly ONE resolution+record, just not through the bare-name
 *         danger-level fallthrough (which would prompt).
 *   M10 — `usage.report` is an INERT diagnostic recorder. The single
 *         reporter per turn remains pi-query-lifecycle.mjs::reportPiUsage.
 *         OWNERSHIP FLIP (post-Spec-6): rebind `report` to
 *         `reportPiUsage(mapUsageEventToReportArgs(event))` — the mapping
 *         is implemented + tested NOW so the flip is a one-line rebind.
 *         `models.requestSwitch` carries the source re-entrancy guard
 *         (switch_model's own setModel echo is ignored — mirrors
 *         pi-session-host::noteModelSwitch's source filter).
 *   M11 — `ipc.emit` binds to a DIAGNOSTIC no-op channel: the exactly-once
 *         taskRunStatusChanged wire remains the sdk-runner bus bridge
 *         (sdk-runner.mjs). `lifecycle.onTerminal` is process-deduped: ONE
 *         underlying bus subscription, a per-conversation handler registry
 *         REPLACED on re-construction and released on eviction
 *         (releasePiHostLifecycleHandlers — wired into the host's eviction
 *         paths).
 *   M17 — `questions.request` delegates to the REAL pi-tools
 *         ask_user_question definition (auto-deny for noUser contexts is
 *         pi-tools' own behavior — byte-parity by delegation).
 *   M6  — `subagents.spawn` delegates to the REAL pi-tools spawn_subagent
 *         definition (containment pre-checks, chain/parallel, result
 *         strings: all pi-tools' own code).
 *   OQ3 — background entrypoints (anything but 'chat') receive the typed
 *         unavailable result from `subagents.spawn`; the adapter still
 *         registers the tool, so the registered tool-NAME surface encodes
 *         zero background delta.
 *
 * @module engine/pi-host-services
 */

import { subscribe } from "../events/bus.mjs";
import { normalizeInternalToolDefs } from "./pi-mcp-services.mjs";
import { enforceWriteSandbox, normalizeToolResult, McpToolError } from "./mcp-bridge.mjs";
import { resolveAndRecordToolAccess } from "../permissions/resolve-and-record-tool-access.mjs";
import { getToolHardDenyReason } from "../permissions/hard-floor.mjs";
import { canonicalBuiltinToolName } from "../permissions/permission-request-event.mjs";

const noop = () => {};

/**
 * SPEC6-V1 — the adapter-owned bare control-plane tools that the retired
 * pi-permission-middleware allowed via `trustedControlPlane: true` (its
 * SAFE_CUSTOM_TOOLS membership) with NO prompt. Post-cutover these two are
 * package-registered, so the registry toolGuard routes them through
 * `permissions.authorize`; the host closure mirrors the middleware's
 * trusted-control-plane resolution (allow-with-record through the SAME
 * resolveAndRecordToolAccess path) so flag-off behavior parity holds:
 * no interactive approval popup in chat, and background calls reach the
 * adapter/service contracts (OQ3 typed unavailable, pi-tools auto-deny)
 * instead of the `user_unavailable` permissionDenied envelope. Exactly ONE
 * resolution+record per execution (M8) — this branch never falls through
 * to boundCanUseTool. Hard floors and explicit block rules stay
 * authoritative (deny-first, same as the middleware).
 */
const TRUSTED_CONTROL_PLANE_TOOLS = new Set(["spawn_subagent", "ask_user_question"]);

/** Terminal task-run states (mirrors events/subscribers.mjs TERMINAL_STATES). */
const TERMINAL_STATES = new Set(["completed", "failed", "cancelled"]);

/** OQ3 — typed unavailable result for background spawn_subagent calls. */
export const BACKGROUND_SUBAGENT_UNAVAILABLE_CODE = "background-subagent-unavailable";

/**
 * Map a Pi `turn_end` usage event (billing-models adapter shape:
 * {model, provider, usage}) onto reportPiUsage argument shape. Implemented
 * now so the post-Spec-6 usage-ownership flip is a one-line rebind (M10).
 *
 * @param {{ model?: string, provider?: string, usage?: object }} event
 * @returns {{ model: string, provider: string, inputTokens: number, outputTokens: number, costUsd: number }}
 */
export function mapUsageEventToReportArgs(event = {}) {
  const usage = event.usage || {};
  return {
    model: event.model ?? "",
    provider: event.provider ?? "",
    inputTokens: usage.inputTokens ?? usage.input ?? 0,
    outputTokens: usage.outputTokens ?? usage.output ?? 0,
    costUsd: usage.cost?.totalUsd ?? usage.costUsd ?? 0,
  };
}

// ─── M11b — process-deduped terminal-lifecycle registry ─────────────────────

/** @type {null | (() => void)} */
let terminalUnsubscribe = null;
/** @type {Map<string, Set<Function>>} conversationId → handlers */
const terminalHandlers = new Map();

function ensureTerminalSubscription() {
  if (terminalUnsubscribe) return;
  terminalUnsubscribe = subscribe("taskRunStatusChanged", (payload) => {
    if (!TERMINAL_STATES.has(payload?.status)) return;
    for (const handlers of terminalHandlers.values()) {
      for (const handler of handlers) {
        try {
          handler(payload);
        } catch {
          /* per-handler isolation — one bad handler never blocks the rest */
        }
      }
    }
  });
}

/**
 * Release every lifecycle handler registered under a conversation (host
 * eviction paths: overwrite-dispose, evict, removeAll, uncached-session
 * settle). Zero leaked handlers is a locked M11 invariant.
 *
 * @param {string} conversationId
 */
export function releasePiHostLifecycleHandlers(conversationId) {
  terminalHandlers.delete(conversationId);
}

/** Release ALL handler sets (host removeAllPiSessions / shutdown). */
export function releaseAllPiHostLifecycleHandlers() {
  terminalHandlers.clear();
}

/** Test-only: drop the module-level subscription + registry. */
export function _resetPiHostLifecycleForTests() {
  terminalHandlers.clear();
  if (terminalUnsubscribe) {
    try {
      terminalUnsubscribe();
    } catch {
      /* bus may already be reset */
    }
    terminalUnsubscribe = null;
  }
}

// ─── Package-scoped MCP view ────────────────────────────────────────────────

const SPAWN_SESSION_TOOL = "spawn_session";

function getBareName(name) {
  if (typeof name !== "string") return "";
  const idx = name.lastIndexOf("__");
  return idx >= 0 ? name.slice(idx + 2) : name;
}

/**
 * M5 — the package view of an internal group: spawn_session stripped (H1),
 * base-name-deduped defs excluded exactly when the host registered the
 * bare residue tool (createOrionTools' retired dedup, relocated here).
 */
function packageVisibleInternalTools(serverName, tools, hostBareNames) {
  return (Array.isArray(tools) ? tools : []).filter((def) => {
    if (!def || typeof def.name !== "string") return false;
    if (serverName === "orion" && def.name === SPAWN_SESSION_TOOL) return false;
    if (hostBareNames.has(getBareName(def.name))) return false;
    return true;
  });
}

// ─── The surface ────────────────────────────────────────────────────────────

/**
 * Build the production host services surface for one fresh package-profile
 * construction.
 *
 * @param {object} input
 * @param {string} input.entrypoint - 'chat' | 'cron' | 'autopilot' | 'ccw' | ...
 * @param {string} [input.conversationId] - lifecycle handler registry key
 * @param {{ internalGroups: Array<{serverName: string, tools: Array}>,
 *           externalGroups: Array<{serverName: string, tools: Array}> }|null}
 *   [input.packageSurface] - gate-filtered per-query surface (buildPiCustomTools
 *   packageMode output — M7 gates already applied)
 * @param {{ spawnSubagent?: object|null, askUserQuestion?: object|null }|null}
 *   [input.adapterDelegates] - REAL pi-tools tool definitions (delegation targets)
 * @param {string[]} [input.hostRegisteredToolNames] - residue custom-tool names (M5)
 * @param {Function} input.boundCanUseTool - per-query permission closure (M8)
 * @param {Function} [input.emit] / [input.getRequestId] / [input.getConversationId]
 * @param {Function} [input.log]
 * @param {object|null} [input.manager] - session ExternalMcpManager
 * @param {object|null} [input.sandboxPolicy] - built MCP write-guard policy
 * @param {string|null} [input.mcpSurfaceDigest]
 * @param {string|null} [input.agentsDir] / {string[]} [input.additionalAgentsDirs]
 * @param {boolean} [input.noUserAvailable]
 * @param {Function|null} [input.onUsageDiagnostic] - test seam for the inert recorder
 * @returns {{ services: object }}
 */
export function buildPiHostServices({
  entrypoint,
  conversationId = null,
  packageSurface = null,
  adapterDelegates = null,
  hostRegisteredToolNames = [],
  boundCanUseTool,
  emit = noop,
  getRequestId = () => "",
  getConversationId = () => "",
  log = noop,
  manager = null,
  sandboxPolicy = null,
  mcpSurfaceDigest = null,
  agentsDir = null,
  additionalAgentsDirs = [],
  noUserAvailable = false,
  onUsageDiagnostic = null,
  // SPEC6-V1 — scalar policy context for the trusted-control-plane branch
  // (same scalars buildPiCustomTools receives; the branded RunPolicyContext
  // itself stays host-side per Contract 3).
  accessMode = null,
  activeRules = [],
  projectPath = null,
  userAvailable = undefined,
} = {}) {
  if (typeof boundCanUseTool !== "function") {
    throw new TypeError(
      "buildPiHostServices requires the per-query boundCanUseTool closure (M8)",
    );
  }
  if (typeof entrypoint !== "string" || entrypoint.length === 0) {
    throw new TypeError("buildPiHostServices requires an entrypoint string");
  }
  const effectiveUserAvailable = userAvailable ?? !noUserAvailable;

  const hostBareNames = new Set(
    (hostRegisteredToolNames || []).map((name) => getBareName(name)),
  );
  const internalGroups = new Map(
    (packageSurface?.internalGroups || []).map((group) => [
      group.serverName,
      packageVisibleInternalTools(group.serverName, group.tools, hostBareNames),
    ]),
  );
  const externalGroups = new Map(
    (packageSurface?.externalGroups || []).map((group) => [
      group.serverName,
      Array.isArray(group.tools) ? group.tools : [],
    ]),
  );

  // ── mcp ──
  const mcp = {
    listServers: () => [...internalGroups.keys(), ...externalGroups.keys()],
    listTools: (server) => {
      if (internalGroups.has(server)) {
        return normalizeInternalToolDefs(internalGroups.get(server));
      }
      if (externalGroups.has(server)) {
        // External/web defs are already wire-shaped (inputSchema) snapshots.
        return externalGroups.get(server);
      }
      // The dedicated adapters (memory-para/canvas-mcp) query their server
      // unconditionally; in proxy mode (M7) the groups are suppressed from
      // the package view — an EMPTY list, not an unknown server.
      if (server === "orion" || server === "canvas") return [];
      throw new McpToolError(`Unknown MCP server "${server}"`, {
        code: "unknown-mcp-server",
        retryable: false,
        source: "pi-host-services",
      });
    },
    callTool: async (server, name, args) => {
      if (internalGroups.has(server)) {
        if (server === "orion" && name === SPAWN_SESSION_TOOL) {
          throw new McpToolError(
            `Tool "${SPAWN_SESSION_TOOL}" is Claude-only (H1) and is not exposed on the Pi package surface — use spawn_subagent`,
            {
              code: "spawn-session-claude-only",
              retryable: false,
              source: "pi-host-services",
            },
          );
        }
        const def = internalGroups.get(server).find((d) => d?.name === name);
        if (!def) {
          throw new McpToolError(`Unknown tool "${name}" on MCP server "${server}"`, {
            code: "unknown-mcp-tool",
            retryable: false,
            source: "pi-host-services",
          });
        }
        try {
          // Same shared floor as bridgeMcpTools / pi-mcp-services.callTool —
          // denial envelopes byte-match the bridged route.
          const guard = enforceWriteSandbox({
            serverName: server,
            toolName: name,
            args,
            sandboxPolicy,
            log,
          });
          if (!guard.allowed) throw guard.error;
          const result = await def.handler(args);
          return normalizeToolResult(result);
        } catch (err) {
          if (err instanceof McpToolError) {
            return {
              content: [{ type: "text", text: err.message }],
              details: {
                error: true,
                code: err.code,
                retryable: err.retryable,
                source: err.source,
              },
            };
          }
          return {
            content: [{ type: "text", text: `Error: ${err?.message ?? String(err)}` }],
            details: { error: true },
          };
        }
      }
      if (externalGroups.has(server)) {
        if (manager && typeof manager.callTool === "function") {
          const result = await manager.callTool(server, name, args || {});
          return normalizeToolResult(result);
        }
        throw new McpToolError(
          `MCP server "${server}" is external — the session's ExternalMcpManager owns its transport`,
          {
            code: "external-requires-manager",
            retryable: false,
            source: "pi-host-services",
          },
        );
      }
      throw new McpToolError(`Unknown MCP server "${server}"`, {
        code: "unknown-mcp-server",
        retryable: false,
        source: "pi-host-services",
      });
    },
    surfaceDigest: () => mcpSurfaceDigest ?? null,
  };

  // ── permissions (M8 + SPEC6-V1) ──
  const permissions = {
    authorize: (toolName, input) => {
      // SPEC6-V1: trusted-control-plane parity for the two adapter-owned
      // bare tools (see TRUSTED_CONTROL_PLANE_TOOLS). Everything else —
      // mcp__* package tools included — rides boundCanUseTool unchanged.
      if (TRUSTED_CONTROL_PLANE_TOOLS.has(String(toolName ?? "").toLowerCase())) {
        const decision = resolveAndRecordToolAccess({
          engine: "pi",
          toolKey: `builtin::${canonicalBuiltinToolName(toolName)}`,
          accessMode,
          activeRules,
          projectPath,
          hardDenyReason: getToolHardDenyReason(toolName, input),
          containment: "not_applicable",
          trustedControlPlane: true,
          requiresApproval: false,
          userAvailable: effectiveUserAvailable,
        });
        if (decision.behavior === "allow") {
          return { behavior: "allow", updatedInput: input };
        }
        log(
          `[pi-host-services] trusted-control-plane deny for ${toolName} (${decision.reason})`,
        );
        return {
          behavior: "deny",
          message: decision.message || `Tool "${toolName}" was denied.`,
        };
      }
      return boundCanUseTool(toolName, input);
    },
  };

  // ── usage + models (M10) ──
  let usageDiagnosticCount = 0;
  const usage = {
    report: (event) => {
      usageDiagnosticCount += 1;
      const mapped = mapUsageEventToReportArgs(event);
      log(
        `[pi-host-services] usage.report diagnostic #${usageDiagnosticCount} (INERT — pi-query-lifecycle is the single reporter): provider=${mapped.provider} model=${mapped.model} in=${mapped.inputTokens} out=${mapped.outputTokens}`,
      );
      if (typeof onUsageDiagnostic === "function") onUsageDiagnostic(mapped);
      return undefined;
    },
  };
  const models = {
    requestSwitch: (route) => {
      // Re-entrancy guard (M10): switches initiated by the switch_model tool
      // surface as source 'set' (and session bootstrap as 'initial') — the
      // adapter path must ignore them or tool + adapter loop.
      const source = route?.source;
      if (source === "set" || source === "initial") return false;
      log(
        `[pi-host-services] models.requestSwitch diagnostic (source=${source ?? "unknown"}, model=${route?.model ?? "?"}) — package-driven switches are post-Spec-6`,
      );
      return true;
    },
  };

  // ── questions (M17 — delegation to the real pi-tools definition) ──
  const askDelegate = adapterDelegates?.askUserQuestion ?? null;
  const questions = {
    request: async (params, signal) => {
      if (!askDelegate || typeof askDelegate.execute !== "function") {
        return {
          content: [
            { type: "text", text: "ask_user_question is unavailable in this session." },
          ],
          details: { answered: false, autoDenied: true },
        };
      }
      return askDelegate.execute("ask_user_question", params, signal);
    },
    describeTool: () => {
      if (!askDelegate) return null;
      const { execute: _execute, ...described } = askDelegate;
      return described;
    },
  };

  // ── agents + subagents (M6 + OQ3) ──
  const agents = {
    list: async () => {
      if (!agentsDir) return [];
      try {
        const { loadAgentCatalog } = await import("./pi-agent-loader.mjs");
        return loadAgentCatalog(agentsDir, { additionalAgentsDirs });
      } catch (err) {
        log(`[pi-host-services] agents.list failed (non-fatal): ${err?.message}`);
        return [];
      }
    },
  };
  const spawnDelegate = adapterDelegates?.spawnSubagent ?? null;
  const subagents = {
    spawn: async (params, { signal, toolCallId } = {}) => {
      if (entrypoint !== "chat") {
        // OQ3 conservative default: the tool is REGISTERED for background
        // entrypoints (zero name-set delta) but never executes.
        return {
          content: [
            {
              type: "text",
              text: "spawn_subagent is unavailable in background sessions — complete the task directly.",
            },
          ],
          details: { error: true, code: BACKGROUND_SUBAGENT_UNAVAILABLE_CODE, entrypoint },
        };
      }
      if (!spawnDelegate || typeof spawnDelegate.execute !== "function") {
        return {
          content: [
            { type: "text", text: "spawn_subagent is unavailable in this session." },
          ],
          details: { error: true, code: BACKGROUND_SUBAGENT_UNAVAILABLE_CODE, entrypoint },
        };
      }
      return spawnDelegate.execute(toolCallId ?? "spawn_subagent", params, signal);
    },
    describeTool: () => {
      if (!spawnDelegate) return null;
      const { execute: _execute, ...described } = spawnDelegate;
      return described;
    },
  };

  // ── ipc + lifecycle (M11) ──
  const ipc = {
    emit: (type, _payload) => {
      // M11a — diagnostic no-op. The exactly-once taskRunStatusChanged wire
      // remains the sdk-runner bus bridge; binding protocol/emit here would
      // duplicate every window broadcast. Ownership move is post-Spec-6.
      log(`[pi-host-services] ipc.emit suppressed (diagnostic no-op): ${type}`);
    },
  };
  const lifecycleKey = conversationId || getConversationId() || `entry:${entrypoint}`;
  // Re-construction for the same conversation REPLACES the handler set —
  // stale handlers from an evicted/overwritten session must not accumulate.
  terminalHandlers.delete(lifecycleKey);
  const lifecycle = {
    onTerminal: (handler) => {
      if (typeof handler !== "function") return noop;
      ensureTerminalSubscription();
      let set = terminalHandlers.get(lifecycleKey);
      if (!set) {
        set = new Set();
        terminalHandlers.set(lifecycleKey, set);
      }
      set.add(handler);
      return () => set.delete(handler);
    },
  };

  return {
    services: {
      mcp,
      permissions,
      usage,
      models,
      questions,
      agents,
      subagents,
      ipc,
      lifecycle,
    },
  };
}
