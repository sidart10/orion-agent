/**
 * buildPermissionContext — per-query closure-bound canUseTool authority for
 * handleQueryInternal.
 *
 * Extracted from query/handler.mjs lines 2016-2067 (WFS-handler-decompose
 * step 9, plan §2 helper 3).
 *
 * Returns:
 *   {
 *     boundCanUseTool:  per-query closure with active-sessions-registry
 *                       blocked-state wrap (same instance reaches BOTH
 *                       Claude SDK options AND runPiAgentQuery)
 *   }
 *
 * Load-bearing branches preserved:
 *   C1 — createCanUseTool is a FACTORY. Each query creates its own closure
 *        with isolated context. NEVER hoist to module scope: concurrent
 *        queries with shared canUseTool would cross-leak permission
 *        decisions (correctness bug + auth bypass).
 *   C2 — boundCanUseTool wrapper flips activeSessionsRegistry state to
 *        'blocked' for the duration of any user prompt, then back to its
 *        prior state in the finally. The SAME wrapper instance is passed
 *        to BOTH SDK options AND runPiAgentQuery — splitting it would
 *        create two uncorrelated registry entries that race on the
 *        Command Center peek panel.
 *   C3 — Caller MUST populate the internalServers Set BEFORE calling this
 *        helper. createCanUseTool captures it by reference; subsequent
 *        Set mutations after construction don't reach the closure-bound
 *        auto-trust list. buildNeutralMcpCatalog (plan §2 helper 2) is
 *        responsible for filling the Set; this helper is gated on its
 *        completion.
 *
 * @typedef {Object} BuildPermissionContextCtx
 * @property {string} id                              Per-query request id
 * @property {string | undefined} conversationId      For closure context
 * @property {string} effectiveCwd                    Must equal authority executionCwd
 * @property {string | undefined} timeoutTier         createCanUseTool tier
 * @property {{
 *   get: (id: string) => { state?: string } | null,
 *   updateState: (id: string, state: string) => void,
 * }} activeSessionsRegistry
 * @property {string} registrySessionId               Stable key for registry
 * @property {{
 *   accessMode: 'sandboxed'|'unrestricted',
 *   projectPath: string,
 *   containmentRoot: string,
 *   executionCwd: string,
 *   activeRules: ReadonlyArray<object>,
 *   userAvailable: boolean,
 * }} runPolicyContext
 *
 * @typedef {Object} BuildPermissionContextMcp
 * @property {Set<string>} internalServers            Auto-trusted MCP server names
 * @property {Set<string>} [externallyDefinedServers] P3.2 (G19) — server names
 *        DEFINED in external .mcp.json config. Captured by reference (same C3
 *        pattern as internalServers: buildNeutralMcpCatalog fully populates the Set
 *        BEFORE this helper binds it). The canUseTool/bypass closures skip the
 *        baked-in/internal trust short-circuit for these names — a vault server
 *        named 'docs' is de-trusted (still loads, still prompts), never dropped.
 */

import { log } from '../protocol/emit.mjs';
import { createCanUseTool } from '../permissions/canUseTool.mjs';
import { assertTrustedRunPolicyContext } from '../permissions/run-policy-context.mjs';

/**
 * @param {BuildPermissionContextCtx} ctx
 * @param {BuildPermissionContextMcp} mcp
 * @returns {{ boundCanUseTool: Function, runPolicyContext: object }}
 */
export function buildPermissionContext(ctx, mcp) {
  const {
    id,
    conversationId,
    effectiveCwd,
    timeoutTier,
    activeSessionsRegistry,
    registrySessionId,
    runPolicyContext,
  } = ctx;
  const { internalServers, externallyDefinedServers } = mcp;

  const policy = assertTrustedRunPolicyContext(runPolicyContext);
  if (effectiveCwd !== policy.executionCwd) {
    throw new TypeError('buildPermissionContext execution cwd diverges from RunPolicyContext');
  }

  // C1 — per-query factory closure. Captures requestId, conversationId,
  // projectPath, timeoutTier, internalServers. NEVER global mutable state.
  const rawBoundCanUseTool = createCanUseTool({
    requestId: id,
    conversationId,
    projectPath: policy.projectPath,
    containmentRoot: policy.executionCwd,
    timeoutTier: timeoutTier || 'standard',
    internalServers,
    // P3.2 (G19): by-reference like internalServers — reserved-name de-trust.
    externallyDefinedServers,
    accessMode: policy.accessMode,
    activeRules: policy.activeRules,
    // #587 Phase C2: grants come from the trusted context only.
    pathGrants: policy.pathGrants ?? [],
    userAvailable: policy.userAvailable,
  });

  // C2 — registry-aware wrapper. Single instance reaches both engines.
  // The third `options` argument ({ toolCallId, resourceObligations }) MUST be
  // forwarded: the sandbox prompt bridge, the `mcp` proxy gate and the
  // package adapter supply it so the permissionRequest event names the tool
  // card it blocks and carries the bridge-assessed obligation.
  const boundCanUseTool = async function canUseToolWithRegistry(toolName, input, options) {
    let prevState = null;
    try {
      const before = activeSessionsRegistry.get(registrySessionId);
      prevState = before?.state || null;
      activeSessionsRegistry.updateState(registrySessionId, 'blocked');
    } catch (regErr) {
      log(`[active-sessions-registry] blocked-state set failed (non-fatal): ${regErr?.message}`);
    }
    try {
      return await rawBoundCanUseTool(toolName, input, options);
    } finally {
      // Restore prior state (typically 'running'). Skip if the entry was
      // removed mid-flight (cancellation race).
      try {
        if (prevState && activeSessionsRegistry.get(registrySessionId)) {
          activeSessionsRegistry.updateState(registrySessionId, prevState);
        }
      } catch (regErr) {
        log(
          `[active-sessions-registry] blocked-state revert failed (non-fatal): ${regErr?.message}`,
        );
      }
    }
  };

  return { boundCanUseTool, runPolicyContext: policy };
}
