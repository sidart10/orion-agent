/**
 * Pi Permission Middleware - Wraps Pi tool execute() with permission checks
 *
 * Gates Pi named tools through Orion's shared permission decisions:
 * `decideMcpToolPermission` (permissions/mcp-tool-decision.mjs) for `mcp__*`
 * tools and `decideToolAccess` (via permissions/resolve-and-record-tool-access.mjs)
 * for every other tool. Pi auto-executes all tools without permission prompts,
 * so this middleware intercepts calls that need approval and emits
 * permissionRequest IPC events to the frontend before allowing execution.
 *
 * Architecture: wrapWithPermission() returns a new ToolDefinition with the
 * same schema/metadata but a wrapped execute() function. The `canUseTool`
 * option is accepted but never called (it is bound to `_canUseTool` only);
 * decisions come from the shared helpers above.
 *
 * Two access profiles:
 * - 'sandboxed': containment plus explicit approvals
 * - 'unrestricted': ordinary tools auto-allow, while hard floors and explicit
 *   blocks remain authoritative
 *
 * @module engine/pi-permission-middleware
 */

import { sanitizeInput, extractDangerPatterns } from '../permissions/danger.mjs';
import { waitForPermissionResponse } from '../permissions/pending.mjs';
import { pauseLockTimer, resumeLockTimer } from '../query/active-queries.mjs';
import { parseMcpToolName } from '../tool-naming.mjs';
// The per-tool MCP decision tree lives in the shared helper and consumes the
// same query-scoped rule snapshot on both engines.
import { decideMcpToolPermission } from '../permissions/mcp-tool-decision.mjs';
import { resolveAndRecordToolAccess } from '../permissions/resolve-and-record-tool-access.mjs';
import { getToolHardDenyReason } from '../permissions/hard-floor.mjs';
import {
  buildPermissionRequestEvent,
  canonicalBuiltinToolName,
} from '../permissions/permission-request-event.mjs';
import { McpToolError, MCP_ERROR_CODES } from './mcp-bridge.mjs';
// #587 Phase C (D7): uniform local-filesystem containment for MCP tools —
// the SAME enumerator canUseTool and the `mcp` proxy gate use.
import {
  containmentForObligations,
  enumerateResourceObligations,
  toWireObligations,
} from './pi-sandbox/canonical-path-policy.mjs';

// ─── Destructive tool classification ─────────────────────────────────────────

/**
 * Pi coding tools — always safe because Pi sandboxes them within cwd.
 * All lowercase to match Pi SDK naming convention.
 */
const PI_CODING_TOOLS = new Set(['read', 'write', 'edit', 'bash', 'grep', 'find', 'ls']);

/**
 * Pi coding tools that perform write/mutation. Retained as stable
 * classification metadata for diagnostics and compatibility consumers.
 */
const PI_WRITE_TOOLS = new Set(['write', 'edit', 'bash']);

/**
 * Orion custom tools with no external side effects.
 *
 * 'mcp' is the BARE Pi MCP proxy gateway tool (defined in pi-tools.mjs,
 * `name: "mcp"`) used by OpenAI-Responses Pi sessions to search/describe/call
 * MCP tools. It is classified SAFE here only so the bare gateway is not
 * misclassified as a destructive unknown tool (which would prompt on EVERY
 * MCP op in Sandboxed mode). This does NOT bypass per-tool MCP
 * permissions: mcpCall in pi-tools.mjs runs decideMcpToolPermission (the
 * shared P1.1 gate, permissions/mcp-tool-decision.mjs) on the resolved
 * `mcp__server__tool` name BEFORE calling the manager — active block rules
 * deny and unconfigured external tools prompt via the session bridge.
 */
const SAFE_CUSTOM_TOOLS = new Set([
  'knowledge_search', 'spawn_subagent', 'ask_user_question', 'todowrite', 'mcp',
]);

/**
 * Classify a tool for Pi permission decisions.
 *
 * Pi coding tools are sandboxed within cwd — never prompt for them.
 * Only tools with external side effects (unknown tools) prompt.
 *
 * Returns `isWrite` separately from `destructive` as stable classification
 * metadata even though access profiles do not expose a read-only mode.
 *
 * NOTE (IMPL-005, P1.1): For `mcp__*` tool names, this function retains its
 * legacy "auto-allow" classification ONLY as a safe fallback. The runtime
 * decision for registered `mcp__*` ToolDefinitions is made by the
 * closure-bound `classifyMcpTool()` inside `wrapWithPermission()` BEFORE this
 * function is consulted — and that path now delegates to the SHARED
 * `decideMcpToolPermission()` helper (permissions/mcp-tool-decision.mjs),
 * the same decision tree `permissions/canUseTool.mjs` and the Pi `mcp` proxy
 * gate consume. The signature here stays unchanged to avoid breaking
 * existing tests that import `classifyTool`.
 *
 * @param {string} toolName - Tool name (e.g., 'bash', 'Write', 'GMAIL_SEND_EMAIL')
 * @param {object} params - Tool parameters/input
 * @returns {{ destructive: boolean, isWrite: boolean, dangerLevel: string }}
 */
export function classifyTool(toolName, params) {
  const lowerName = toolName.toLowerCase();

  // Pi coding tools are safe within cwd; retain write capability metadata.
  if (PI_CODING_TOOLS.has(lowerName)) {
    return { destructive: false, isWrite: PI_WRITE_TOOLS.has(lowerName), dangerLevel: 'low' };
  }

  // Known safe Orion custom tools
  if (SAFE_CUSTOM_TOOLS.has(lowerName)) {
    return { destructive: false, isWrite: false, dangerLevel: 'low' };
  }

  // Internal MCP tools (orion, canvas): safe.
  // IMPL-005: runtime MCP routing happens earlier in wrapWithPermission via
  // classifyMcpTool(). This branch is the legacy fallback and is unreachable
  // when wrapWithPermission is used (it short-circuits mcp__* tools before
  // calling classifyTool). Retained for any direct callers and tests.
  if (toolName.startsWith('mcp__')) {
    return { destructive: false, isWrite: false, dangerLevel: 'low' };
  }

  // Unknown tools: prompt (safe default)
  return { destructive: true, isWrite: true, dangerLevel: 'medium' };
}

// ─── Permission middleware ────────────────────────────────────────────────────

/**
 * Wrap a Pi ToolDefinition's execute() with permission checking.
 *
 * Returns a new ToolDefinition with an execute() that:
 * 1. Classifies the tool call (destructive or safe)
 * 2. For destructive calls: emits permissionRequest IPC, awaits response
 * 3. If approved: calls original execute()
 * 4. If denied: returns a denial message instead
 *
 * Sandboxed prompts when policy requires approval. Unrestricted executes
 * ordinary tools immediately while preserving hard floors and explicit blocks.
 *
 * @param {import('@earendil-works/pi-coding-agent').ToolDefinition} toolDef - Original tool definition
 * @param {object} opts - Permission context
 * @param {function} opts.emit - IPC emit function
 * @param {function} opts.getRequestId - Returns current Orion request ID
 * @param {'sandboxed'|'unrestricted'} opts.accessMode
 * @param {string|null} [opts.conversationId] - Conversation ID for lock timer
 * @param {function} [opts.log] - Logging function
 * @param {function} [opts.canUseTool] - Optional bound permission closure (`boundCanUseTool`
 *   from query/build-permission-context.mjs, which wraps createCanUseTool). Accepted but
 *   never invoked here: classifyMcpTool() calls the shared decideMcpToolPermission() helper
 *   that canUseTool.mjs also calls, so both make the same decision from the same rule snapshot.
 * @param {Set<string>} [opts.internalServers] - Set of dynamically-trusted MCP server names
 *   (the per-query set query/build-permission-context.mjs also hands to createCanUseTool).
 *   Used by classifyMcpTool() to auto-approve
 *   plugin-registered internal servers in addition to the baked-in list.
 * @param {Set<string>} [opts.externallyDefinedServers] - P3.2 (G19): server names DEFINED
 *   in external .mcp.json config. The shared decision helper skips the baked-in/internal
 *   trust short-circuit for these names (reserved-name de-trust — the entry still loads
 *   and still prompts like any external server).
 * @returns {import('@earendil-works/pi-coding-agent').ToolDefinition} Wrapped tool definition
 */
export function wrapWithPermission(toolDef, opts) {
  // IMPL-005 (GH#77): the canUseTool closure is accepted but never called; the MCP
  // decision comes from the shared decideMcpToolPermission() via classifyMcpTool below.
  const {
    emit,
    getRequestId,
    accessMode = 'sandboxed',
    activeRules = [],
    // #587 Phase C2: active path grants (trusted authority) for containment.
    pathGrants = [],
    projectPath = null,
    userAvailable = true,
    conversationId,
    log,
    canUseTool,
    internalServers,
    externallyDefinedServers,
  } = opts;
  // eslint-disable-next-line no-unused-vars
  const _canUseTool = canUseTool; // referenced to keep closure binding stable for future use

  /**
   * IMPL-005 / P1.1: Classify an `mcp__*` tool by delegating to the SHARED
   * `decideMcpToolPermission()` helper (permissions/mcp-tool-decision.mjs) —
   * the decision tree `permissions/canUseTool.mjs` and the Pi `mcp` proxy
   * gate also consume, so all three reach the same decision from the same
   * query-scoped active-rule snapshot.
   *
   * Returns an object describing the routing decision. Callers check `.denied`
   * for hard-block (no prompt), and use `.destructive` to decide whether to
   * prompt vs. auto-execute.
   *
   * @param {string} toolName - Full MCP tool name (e.g. 'mcp__slack__send_message')
   * @param {object} [params] - Tool params (advisory danger metadata only)
   * @returns {{ destructive: boolean, isWrite: boolean, dangerLevel: string,
   *           source: string, denied?: boolean } | null}
   */
  function classifyMcpTool(toolName, params) {
    const parsed = parseMcpToolName(toolName);
    if (!parsed) return null;

    // The middleware consumes the same query-scoped profile and rule snapshot
    // as canUseTool.mjs; it never reads legacy permission modes or database rows.
    // #587 Phase C (D7): containment is computed here exactly as canUseTool
    // and the proxy gate compute it — every declared path argument, relative
    // to the authoritative project root.
    const obligations = enumerateResourceObligations(parsed.tool, params, { containmentRoot: projectPath });
    const decision = decideMcpToolPermission({
      engine: 'pi',
      serverName: parsed.server,
      toolName: parsed.tool,
      internalServers,
      // P3.2 (G19): de-trust name-colliding externally-defined servers.
      externallyDefinedServers,
      accessMode,
      activeRules,
      projectPath,
      containment: containmentForObligations(obligations, projectPath, { pathGrants }),
      userAvailable,
      input: params,
      log: log || (() => {}),
    });

    if (decision.behavior === 'deny') {
      return {
        destructive: false,
        isWrite: false,
        dangerLevel: 'low',
        source: decision.source,
        denied: true,
      };
    }
    if (decision.behavior === 'allow') {
      return {
        destructive: false,
        isWrite: false,
        dangerLevel: 'low',
        source: decision.source,
      };
    }

    // 'prompt': external MCP, no permission row — prompt user (destructive).
    return {
      destructive: true,
      isWrite: true,
      dangerLevel: decision.dangerLevel || 'medium',
      source: decision.source,
    };
  }

  const originalExecute = toolDef.execute;

  return {
    ...toolDef,
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      // IMPL-005: For mcp__* tools, run the shared MCP decision tree FIRST.
      // Falls back to classifyTool() for non-MCP tools (and as a safety net
      // when parseMcpToolName returns null for malformed mcp__ strings).
      let classification = null;
      if (toolDef.name.startsWith('mcp__')) {
        classification = classifyMcpTool(toolDef.name, params);
        if (classification?.denied) {
          const hardFloor = classification.source === 'hard_floor';
          log?.(
            `[pi-permission] ${hardFloor ? 'hard floor' : 'DB block'} for ${toolDef.name} (source=${classification.source})`,
          );
          throw new McpToolError(
            hardFloor
              ? `Tool "${toolDef.name}" is blocked by Orion's security floor.`
              : `Tool "${toolDef.name}" is blocked by your permission settings.`,
            {
              code: hardFloor
                ? MCP_ERROR_CODES.DENIED_BY_SANDBOX_FLOOR
                : MCP_ERROR_CODES.DENIED_BY_USER_PERMISSION,
              source: 'pi-permission-middleware',
            },
          );
        }
        if (classification) {
          log?.(`[pi-permission] mcp routing ${toolDef.name} → source=${classification.source} destructive=${classification.destructive}`);
        }
      }
      if (!classification) {
        classification = classifyTool(toolDef.name, params);
      }
      const { destructive, dangerLevel } = classification;

      if (!toolDef.name.startsWith('mcp__')) {
        const canonicalName = canonicalBuiltinToolName(toolDef.name);
        const accessDecision = resolveAndRecordToolAccess({
          engine: 'pi',
          toolKey: `builtin::${canonicalName}`,
          accessMode,
          activeRules,
          projectPath,
          hardDenyReason: getToolHardDenyReason(toolDef.name, params),
          containment: 'not_applicable',
          trustedControlPlane: SAFE_CUSTOM_TOOLS.has(toolDef.name.toLowerCase()),
          requiresApproval: destructive,
          userAvailable,
        });
        if (accessDecision.behavior === 'deny') {
          log?.(`[pi-permission] denied ${toolDef.name} (${accessDecision.reason})`);
          return {
            content: [{ type: 'text', text: accessDecision.message || `Tool "${toolDef.name}" was denied.` }],
            details: { denied: true, reason: accessDecision.reason },
          };
        }
        if (accessDecision.behavior === 'allow') {
          return originalExecute.call(this, toolCallId, params, signal, onUpdate, ctx);
        }
      }

      // Safe tools: execute immediately (Pi coding tools, internal MCP, etc.)
      if (!destructive) {
        return originalExecute.call(this, toolCallId, params, signal, onUpdate, ctx);
      }

      // Default mode: prompt user for permission (unknown tools)
      const permRequestId = crypto.randomUUID();
      const requestId = getRequestId();

      log?.(`[pi-permission] Prompting for ${toolDef.name} (danger=${dangerLevel})`);

      const dangerPatterns = extractDangerPatterns(toolDef.name, params);

      emit(buildPermissionRequestEvent({
        id: requestId,
        requestId: permRequestId,
        // B5 (#587): correlate the prompt with the transcript tool card.
        toolId: toolCallId || null,
        toolName: toolDef.name,
        input: sanitizeInput(toolDef.name, params),
        dangerLevel,
        dangerPatterns,
        conversationId: conversationId || null,
        projectPath,
        accessMode,
        // #587 Phase C (D2): name every local path this call touches.
        resourceObligations: toWireObligations(
          enumerateResourceObligations(
            toolDef.name.startsWith('mcp__') ? (parseMcpToolName(toolDef.name)?.tool ?? toolDef.name) : toolDef.name,
            params,
            { containmentRoot: projectPath },
          ),
        ),
      }));

      // Pause lock timer while waiting for user decision
      if (conversationId) {
        pauseLockTimer(conversationId);
      }

      let response;
      try {
        // B2 (#587): register the owning query so an Interrupt / terminal
        // cleanup sweeps this prompt instead of leaving it live.
        response = await waitForPermissionResponse(permRequestId, {
          ownerRequestId: requestId,
          conversationId: conversationId || null,
        });
      } finally {
        if (conversationId) {
          resumeLockTimer(conversationId);
        }
      }

      // B1 (#587): the wire carries `allowed` (SidecarCommand::PermissionResponse).
      // `decision` is a legacy alias no producer emits; kept for compatibility.
      if (response.allowed === true || response.decision === 'allow') {
        log?.(`[pi-permission] User approved ${toolDef.name}`);
        return originalExecute.call(this, toolCallId, params, signal, onUpdate, ctx);
      }

      log?.(`[pi-permission] User denied ${toolDef.name}`);
      return {
        content: [{ type: 'text', text: response.message || `User denied permission for "${toolDef.name}".` }],
        details: { denied: true, reason: 'user_denied' },
      };
    },
  };
}

// ─── Batch application ───────────────────────────────────────────────────────

/**
 * Apply permission middleware to an array of Pi ToolDefinitions.
 *
 * @param {Array<import('@earendil-works/pi-coding-agent').ToolDefinition>} tools - Tool definitions
 * @param {object} opts - Same opts as wrapWithPermission, passed unchanged to each
 *   wrapWithPermission call (the optional `canUseTool` closure is accepted but never called).
 * @returns {Array<import('@earendil-works/pi-coding-agent').ToolDefinition>} Wrapped tools
 */
export function applyPermissionMiddleware(tools, opts) {
  if (!tools || tools.length === 0) return tools;
  return tools.map(tool => wrapWithPermission(tool, opts));
}
