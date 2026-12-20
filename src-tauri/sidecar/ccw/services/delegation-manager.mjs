/**
 * delegation-manager.mjs — Background CLI delegation lifecycle manager
 *
 * Phase 4: Unified Delegation Pipeline
 *
 * Sidecar-level service that spawns executor.execute() in the background,
 * tracks active delegations, emits completion events through the sidecar
 * protocol, and supports cancellation.
 *
 * Unlike cli-direct.mjs (which runs inside Bash tool), this service runs
 * IN-PROCESS in the sidecar, so emit() writes to the correct stdout
 * (which goes to Rust) and events flow through the full IPC pipeline.
 */

import { execute, killQueryProcesses } from '../cli/executor.mjs';
import { emit, log } from '../../protocol/emit.mjs';

/** @type {Map<string, { promise: Promise, params: object, requestId: string, startedAt: number, cancelled: boolean }>} */
const activeDelegations = new Map();

/**
 * Start a background delegation.
 * Returns immediately with a delegationId. The execution runs in the background
 * and emits a `delegationComplete` event when done.
 *
 * @param {object} params - Execution parameters
 * @param {string} params.tool - CLI tool (gemini, codex, claude, qwen, opencode)
 * @param {string} params.prompt - The prompt to send
 * @param {string} [params.mode='analysis'] - Execution mode
 * @param {string} [params.model] - Model override
 * @param {string} [params.dir] - Working directory
 * @param {string} [params.include] - Additional directories
 * @param {string} [params.sessionId] - Resume session
 * @param {string} requestId - Parent query's request ID for event routing
 * @param {object} [extraDeps] - Optional extra deps forwarded to executor.execute()
 * @param {Function} [extraDeps.canUseTool] - Permission prompt closure (F-001 single-source).
 *   When omitted, executor.mjs operates in sandbox-only mode (no Windows-fallback prompt).
 * @returns {{ delegationId: string, tool: string }}
 */
export function startDelegation(params, requestId, extraDeps = {}) {
  const delegationId = `dlg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const startedAt = Date.now();

  // Set map entry BEFORE starting promise to avoid stale entries on sync rejection
  const entry = { promise: null, params, requestId, startedAt, cancelled: false };
  activeDelegations.set(delegationId, entry);

  log(`Starting delegation ${delegationId} (tool=${params.tool}, requestId=${requestId})`);

  // Emit running state to activity stream
  emit({
    type: 'orionCliOutput',
    id: requestId,
    tool: params.tool,
    status: 'running',
    summary: `Delegating to ${params.tool}...`,
    executionId: delegationId,
  });

  // Start execution in background (don't await)
  const promise = execute(
    {
      tool: params.tool,
      prompt: params.prompt,
      mode: params.mode || 'analysis',
      model: params.model,
      dir: params.dir || process.cwd(),
      include: params.include,
      sessionId: params.sessionId,
      timeoutMs: 30 * 60 * 1000, // 30 min for background
    },
    {
      requestId,
      emit: (event) => {
        // Forward streaming progress events through sidecar pipeline.
        // Inject executionId so all events for this delegation share the same
        // item key in the activity stream (prevents duplicate cards).
        emit({ ...event, id: requestId, executionId: delegationId });
      },
      log,
      // Forward optional canUseTool closure when caller provides one. `undefined`
      // preserves current sandbox-only behaviour (see executor.mjs JSDoc).
      canUseTool: extraDeps.canUseTool,
    },
  ).then((result) => {
    activeDelegations.delete(delegationId);
    // Guard: don't emit if already cancelled (prevents double-emit)
    if (entry.cancelled) return result;
    const durationMs = Date.now() - startedAt;

    log(`Delegation ${delegationId} completed (${result.success ? 'success' : 'failed'}, ${durationMs}ms)`);

    emit({
      type: 'delegationComplete',
      id: requestId,
      delegationId,
      tool: params.tool,
      status: result.success ? 'completed' : 'failed',
      summary: result.agentOutput || result.parsedOutput || '',
      executionId: result.executionId,
      durationMs,
      exitCode: result.exitCode,
    });

    return result;
  }).catch((err) => {
    activeDelegations.delete(delegationId);
    // Guard: don't emit if already cancelled (prevents double-emit)
    if (entry.cancelled) return;
    const durationMs = Date.now() - startedAt;

    log(`Delegation ${delegationId} error: ${err.message}`);

    emit({
      type: 'delegationComplete',
      id: requestId,
      delegationId,
      tool: params.tool,
      status: 'failed',
      summary: err.message,
      durationMs,
    });
  });

  entry.promise = promise;

  return { delegationId, tool: params.tool };
}

/**
 * Cancel an active delegation.
 * @param {string} delegationId
 * @returns {boolean} Whether a delegation was found and cancelled
 */
export function cancelDelegation(delegationId) {
  const entry = activeDelegations.get(delegationId);
  if (!entry) return false;

  log(`Cancelling delegation ${delegationId}`);
  entry.cancelled = true;
  killQueryProcesses(entry.requestId);
  activeDelegations.delete(delegationId);

  emit({
    type: 'delegationComplete',
    id: entry.requestId,
    delegationId,
    tool: entry.params.tool,
    status: 'stopped',
    summary: 'Delegation cancelled by user',
    durationMs: Date.now() - entry.startedAt,
  });

  return true;
}

/**
 * Kill all active delegations (for app shutdown).
 */
export function killAllDelegations({ subreason } = {}) {
  if (activeDelegations.size === 0) return 0;
  const count = activeDelegations.size;
  log(`Killing ${count} active delegation(s)`);
  for (const [id, entry] of activeDelegations) {
    try {
      entry.cancelled = true;
      killQueryProcesses(entry.requestId);
      if (subreason) {
        try {
          emit({
            type: 'delegationComplete',
            id: entry.requestId,
            delegationId: id,
            tool: entry.params.tool,
            status: 'stopped',
            summary: `Sidecar crash — delegation cancelled (${subreason})`,
            durationMs: Date.now() - entry.startedAt,
          });
        } catch (e) {
          log(`killAllDelegations: emit failed for ${id}: ${e?.message}`);
        }
      }
    } catch (e) {
      log(`killAllDelegations: failed to clean ${id}: ${e?.message}`);
    }
    activeDelegations.delete(id);
  }
  return count;
}

/**
 * Get the count of active delegations.
 * @returns {number}
 */
export function getActiveDelegationCount() {
  return activeDelegations.size;
}

/**
 * Get status of all active delegations.
 * @returns {Array<{ delegationId: string, tool: string, status: string, elapsedMs: number, requestId: string }>}
 */
export function listActiveDelegations() {
  const now = Date.now();
  return Array.from(activeDelegations.entries()).map(([id, entry]) => ({
    delegationId: id,
    tool: entry.params.tool,
    status: 'running',
    elapsedMs: now - entry.startedAt,
    requestId: entry.requestId,
  }));
}
