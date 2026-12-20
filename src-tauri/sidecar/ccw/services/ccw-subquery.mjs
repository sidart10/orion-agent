/**
 * CCW Subquery Executor
 *
 * Spawns a Pi agent query for each CCW workflow step.
 * Lightweight alternative to handleQuery() — no MCP servers,
 * no Langfuse, no frontend IPC events.
 *
 * IMPL-4: Migrated from Claude SDK query() to Pi piAgentQuery().
 */

import { routeModel } from '../../engine/model-router.mjs';
import { DEFAULT_MODEL } from '../../config/constants.mjs';

// Default limits
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;  // 5 minutes
const DEFAULT_MAX_TURNS = 30;

/**
 * Execute a CCW subquery via Pi agent session.
 *
 * @param {string} prompt - The instruction/prompt for the subagent
 * @param {object} queryOpts - Caller-provided options
 * @param {string} [queryOpts.nodeId] - Flow node ID (for logging)
 * @param {string} [queryOpts.flowId] - Flow execution ID
 * @param {string} [queryOpts.executionId] - Execution run ID
 * @param {string} [queryOpts.loopId] - Loop ID
 * @param {number} [queryOpts.stepIndex] - Loop step index
 * @param {string} [queryOpts.stepId] - Loop step ID
 * @param {string} [queryOpts.mode] - Execution mode ('analysis'|'write')
 * @param {string} [queryOpts.tool] - Tool hint
 * @param {string} [queryOpts.taskId] - Linked ParaTask ID
 * @param {string} [queryOpts.itemId] - Queue item ID
 * @param {string} [queryOpts.projectPath] - Override cwd
 * @param {string} [queryOpts.model] - Override model
 * @param {number} [queryOpts.maxTurns] - Override max turns
 * @param {number} [queryOpts.timeoutMs] - Override timeout
 * @param {object} [queryOpts.metadata] - Additional metadata
 * @param {object} ctx - Execution context (from handler.mjs closure)
 * @param {string} ctx.effectiveCwd - Working directory
 * @param {string} ctx.orionDir - Orion project root
 * @param {string} [ctx.appDataDir] - App data directory
 * @param {Function} ctx.log - Logger
 * @returns {Promise<{ success: boolean, output: string|null, error: string|null, exitCode: number, durationMs: number, costUsd: number }>}
 */
export async function executeCcwSubquery(prompt, queryOpts = {}, ctx) {
  const {
    effectiveCwd,
    orionDir,
    log,
  } = ctx;

  const startTime = performance.now();
  const timeoutMs = queryOpts.timeoutMs || DEFAULT_TIMEOUT_MS;
  const maxTurns = queryOpts.maxTurns || DEFAULT_MAX_TURNS;
  const cwd = queryOpts.projectPath || effectiveCwd;

  // Generate a unique ID for this subquery (for logging and session dir isolation)
  const subqueryId = `ccw-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

  const label = queryOpts.nodeId || queryOpts.stepId || queryOpts.itemId || subqueryId;
  log(`[ccw-subquery] Starting: ${label} | prompt: ${prompt.slice(0, 100)}...`);

  // Build route from model string
  const modelString = queryOpts.model || DEFAULT_MODEL;
  const route = routeModel(modelString);

  // Abort controller for timeout
  const abortController = new AbortController();
  let timeoutHandle = null;
  let timedOut = false;

  try {
    // Timeout guard
    timeoutHandle = setTimeout(() => {
      timedOut = true;
      log(`[ccw-subquery] Timeout after ${timeoutMs}ms: ${label}`);
      abortController.abort();
    }, timeoutMs);

    // Silent emit — CCW subqueries don't send events to the frontend
    const silentEmit = () => {};

    // System prompt for automated workflow steps
    const systemPrompt = 'You are executing a workflow step as part of an automated pipeline. Complete the task described in the prompt. Be concise and thorough. Do not ask the user any questions -- make reasonable assumptions when needed.';

    // Spec 6 (B5 — brief M22): CCW subqueries enter the PiSessionHost as
    // UTILITY sessions — never cached (M15), no package load (packageProfile
    // 'none', M3), hookProfile 'none' (not honoured on this path: with no
    // runtime package, pi-session builds its inline loader, and
    // runPiAgentQuery does not forward hookProfile, so the inline Orion hook
    // extension is still installed), sidecar-minted fail-closed
    // background authority (M14) instead of no policy at all. Billing stays
    // unreported (documented — no production callers today). The legacy
    // queryFn DI is retired: tests mock the pi-session-host module seam.
    const { runPiSession } = await import('../../engine/pi-session-host.mjs');
    const { mintBackgroundRunPolicyContext, buildBackgroundCanUseTool } =
      await import('../../permissions/background-policy.mjs');
    const runPolicyContext = mintBackgroundRunPolicyContext({
      containmentRoot: cwd,
      sessionType: 'utility',
      entrypoint: 'ccw',
    });
    const hostCwd = runPolicyContext.executionCwd;
    const boundCanUseTool = buildBackgroundCanUseTool(runPolicyContext, {
      requestId: subqueryId,
    });
    const subqueryCtx = {
      id: subqueryId,
      command: { prompt },
      options: {
        conversationId: undefined,
        sessionType: 'utility',
        effort: 'high',
        // Read-only mode for analysis subqueries, full access for write mode
        capabilities:
          queryOpts.mode === 'analysis' ? { file_edit_mode: 'read_only' } : {},
      },
      route,
      startTime: performance.now(),
      effectiveCwd: hostCwd,
      runPolicyContext,
      orionDir,
      orionHome: hostCwd,
      cliConfigPath: null,
      mcpConfig: null,
      installedPlugins: [],
      pluginToolDefs: [],
      subagentWriter: null,
      webServersEnabled: [],
      webMcpServers: {},
      activeMemoryBridges: new Map(),
      langfuseEnabled: false,
      startObs: null,
      internalServers: new Set(['orion', 'canvas', 'orion-tools']),
      externallyDefinedServers: new Set(),
      mcpSurfaceDigest: null,
      nativeCliSlugs: [],
      disabledCliTools: [],
      systemPromptOverride: systemPrompt,
      needsComposio: false,
      // SPEC6-GATE-1: `false` (NOT null) — the lifecycle's structural
      // suppress sentinel. ccw stays unbilled by CONTRACT: a ccw success
      // produces zero reportPiUsage calls regardless of provider config
      // (null would fall through to the interactive default 'pi' report).
      usageReportPrefix: false,
      isContinue: false,
    };
    const result = await runPiSession({
      entrypoint: 'ccw',
      command: subqueryCtx.command,
      route,
      runPolicyContext,
      cwd: hostCwd,
      sessionType: 'utility',
      userAvailable: false,
      toolProfile: 'standard',
      packageProfile: 'none',
      hookProfile: 'none',
      abortSignal: abortController.signal,
      deps: {
        ctx: subqueryCtx,
        perms: { boundCanUseTool, runPolicyContext },
        engine: {
          setActiveQuery: () => {},
          deleteActiveQuery: () => {},
          generateTitle: () => Promise.resolve(),
          checkBalanceWarning: () => {},
          getTurnCount: () => 0,
          getAndIncrementTurn: () => 1,
          trackModelSwitch: () => {},
          getContinuityRoot: null,
        },
        piEmit: silentEmit,
      },
    });

    clearTimeout(timeoutHandle);
    timeoutHandle = null;

    const durationMs = Math.round(performance.now() - startTime);
    const output = (result?.responseText ?? result?.text)?.trim() || null;
    const costUsd = result?.cost?.totalUsd ?? 0;

    if (timedOut) {
      log(`[ccw-subquery] Timed out: ${label} (${durationMs}ms)`);
      return {
        success: false,
        output,
        error: `Subquery timed out after ${timeoutMs}ms`,
        exitCode: 124,  // Standard timeout exit code
        durationMs,
        costUsd,
      };
    }

    if (result?.error) {
      log(`[ccw-subquery] Failed: ${label} -- ${result.error} (${durationMs}ms)`);
      return {
        success: false,
        output,
        error: result.error,
        exitCode: 1,
        durationMs,
        costUsd,
      };
    }

    log(`[ccw-subquery] Completed: ${label} (${durationMs}ms, $${costUsd.toFixed(4)})`);
    return {
      success: true,
      output,
      error: null,
      exitCode: 0,
      durationMs,
      costUsd,
    };

  } catch (err) {
    clearTimeout(timeoutHandle);
    const durationMs = Math.round(performance.now() - startTime);

    if (timedOut) {
      return {
        success: false,
        output: null,
        error: `Subquery timed out after ${timeoutMs}ms`,
        exitCode: 124,
        durationMs,
        costUsd: 0,
      };
    }

    log(`[ccw-subquery] Error: ${label} -- ${err?.message || err} (${durationMs}ms)`);
    return {
      success: false,
      output: null,
      error: err?.message || String(err),
      exitCode: 1,
      durationMs,
      costUsd: 0,
    };

  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }
}
