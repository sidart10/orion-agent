/**
 * cli-runner.mjs — In-process CLI execution lifecycle manager
 *
 * Runs executor.execute() inside the sidecar so protocol/emit.mjs writes to the
 * Rust IPC pipe directly. This provides synchronous result resolution while
 * preserving live orionCliOutput streaming.
 */

import { execute, killQueryProcesses } from "../cli/executor.mjs";
import { emit, log } from "../../protocol/emit.mjs";

/** @type {Map<string, { promise: Promise<object>|null, params: object, requestId: string, startedAt: number, cancelled: boolean }>} */
const activeRuns = new Map();

/**
 * Start an in-process CLI run and await the final executor result.
 *
 * @param {object} params - Execution parameters
 * @param {string} params.tool - CLI tool (gemini, codex, claude, qwen, opencode)
 * @param {string} params.prompt - The prompt to send
 * @param {string} [params.mode='analysis'] - Execution mode
 * @param {string} [params.model] - Model override
 * @param {string} [params.dir] - Working directory
 * @param {string[]} [params.includeDirs] - Additional directories
 * @param {string} [params.rule] - Optional rule context
 * @param {string} requestId - Parent query request ID for event routing
 * @param {object} [extraDeps] - Optional extra deps forwarded to executor.execute()
 * @param {Function} [extraDeps.canUseTool] - Permission prompt closure (F-001 single-source).
 *   When omitted, executor.mjs operates in sandbox-only mode (no Windows-fallback prompt).
 * @returns {Promise<object>} Executor result envelope
 */
export async function startCliRun(params, requestId, extraDeps = {}) {
  const runId = `cli-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const startedAt = Date.now();

  // Set map entry BEFORE starting promise to avoid stale entries on sync rejection
  const entry = {
    promise: null,
    params,
    requestId,
    startedAt,
    cancelled: false,
  };
  activeRuns.set(runId, entry);

  log(
    `Starting CLI run ${runId} (tool=${params.tool}, requestId=${requestId})`,
  );

  emit({
    type: "orionCliOutput",
    id: requestId,
    tool: params.tool,
    status: "running",
    summary: `Running ${params.tool} in-process...`,
    executionId: runId,
  });

  // Extends try over execute() invocation so synchronous throws (not just async
  // rejections) trigger the finally cleanup. Without this, a sync throw from
  // execute() — e.g. invalid params surfaced by parameter validation — would
  // leak the activeRuns entry indefinitely.
  try {
    const promise = execute(
      {
        ...params,
        mode: params.mode || "analysis",
        dir: params.dir || process.cwd(),
        include: Array.isArray(params.includeDirs)
          ? params.includeDirs.join(",")
          : params.include,
      },
      {
        requestId,
        emit: (event) => {
          emit({ ...event, id: requestId, executionId: runId });
        },
        log,
        // Forward optional canUseTool closure when caller provides one. `undefined`
        // preserves current sandbox-only behaviour (see executor.mjs JSDoc).
        canUseTool: extraDeps.canUseTool,
      },
    );

    entry.promise = promise;

    const result = await promise;
    if (!entry.cancelled) {
      const durationMs = Date.now() - startedAt;
      log(
        `CLI run ${runId} completed (${result.success ? "success" : "failed"}, ${durationMs}ms)`,
      );
    }
    return result;
  } catch (err) {
    if (entry.cancelled) return;
    if (!entry.cancelled) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      log(`CLI run ${runId} error: ${errorMessage}`);
    }
    throw err;
  } finally {
    activeRuns.delete(runId);
  }
}

/**
 * Cancel an active in-process CLI run.
 *
 * @param {string} runId
 * @returns {boolean} Whether an active run was found
 */
export function cancelCliRun(runId) {
  const entry = activeRuns.get(runId);
  if (!entry) return false;
  if (entry.cancelled) return false;

  log(`Cancelling CLI run ${runId}`);
  entry.cancelled = true;
  return killQueryProcesses(entry.requestId);
}

/**
 * Kill all active in-process CLI runs.
 *
 * @param {{ subreason?: string }} [options]
 * @returns {number} Number of runs swept
 */
export function killAllRuns({ subreason } = {}) {
  if (activeRuns.size === 0) return 0;
  const count = activeRuns.size;
  for (const [runId, entry] of activeRuns) {
    try {
      entry.cancelled = true;
      killQueryProcesses(entry.requestId);
      if (subreason) {
        try {
          emit({
            type: "orionCliOutput",
            id: entry.requestId,
            tool: entry.params.tool,
            status: "stopped",
            summary: `Sidecar crash — run cancelled (${subreason})`,
            executionId: runId,
            durationMs: Date.now() - entry.startedAt,
          });
        } catch (e) {
          log(`killAllRuns: emit failed for ${runId}: ${e?.message}`);
        }
      }
    } catch (e) {
      log(`killAllRuns: failed to clean ${runId}: ${e?.message}`);
    }
    activeRuns.delete(runId);
  }
  return count;
}

/**
 * Get status of all active in-process CLI runs.
 *
 * @returns {Array<{ runId: string, tool: string, status: string, elapsedMs: number, requestId: string }>}
 */
export function listActiveRuns() {
  const now = Date.now();
  return Array.from(activeRuns.entries()).map(([runId, entry]) => ({
    runId,
    tool: entry.params.tool,
    status: entry.cancelled ? "stopping" : "running",
    elapsedMs: now - entry.startedAt,
    requestId: entry.requestId,
  }));
}
