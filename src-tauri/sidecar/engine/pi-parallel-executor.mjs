/**
 * Pi Parallel Executor - Concurrent fan-out dispatch for independent agent tasks
 *
 * Dispatches multiple independent agent tasks in parallel with bounded
 * concurrency (MAX_CONCURRENCY=4). Each parallel task specifies an agent
 * and task string. The executor runs up to N tasks concurrently using a
 * worker-pool semaphore pattern, collects results independently (partial
 * failures do not block other tasks unless failFast=true), and aggregates
 * all results into a combined output.
 *
 * Adapted from pi-subagents/parallel-utils.ts and the parallel branch
 * of subagent-executor.ts. Uses runSubagent() from pi-subagent-runner.mjs
 * as the execution primitive for each task.
 *
 * @module engine/pi-parallel-executor
 */

import { runSubagent } from "./pi-subagent-runner.mjs";
import {
  assertTrustedRunPolicyContext,
  deriveChildRunPolicyContext,
} from "../permissions/run-policy-context.mjs";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Maximum number of concurrent parallel agent tasks */
export const MAX_CONCURRENCY = 4;

/** Maximum number of tasks in a single parallel dispatch */
const MAX_PARALLEL_TASKS = 20;

// ---------------------------------------------------------------------------
// JSDoc typedefs
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} ParallelTask
 * @property {string} agent - Agent name to invoke
 * @property {string} task - Task prompt to send
 * @property {string} [model] - Model override for this specific task (provider/modelId)
 * @property {string} [cwd] - Working directory override for this task
 */

/**
 * @typedef {Object} ParallelOptions
 * @property {number} [concurrency] - Max concurrent tasks (default: MAX_CONCURRENCY)
 * @property {boolean} [failFast] - Cancel remaining tasks on first failure (default: false)
 * @property {string} [cwd] - Default working directory for all tasks
 * @property {string} [runId] - Unique run identifier
 * @property {AbortSignal} [signal] - Parent abort signal for cancellation
 * @property {string} [agentsDir] - Path to agents directory
 * @property {{ engine: 'pi', provider: string, modelId: string }} [route] - Default model routing
 * @property {string} [effort] - Orion effort level (low/medium/high/max)
 * @property {number} [timeoutMs] - Per-task timeout in ms (default: 30000)
 * @property {Array} [customTools] - Additional custom tools for child sessions
 * @property {string[]} [skillsPaths] - Skill discovery roots forwarded to each
 *   parallel subagent (ISS-20260420-005 fix).
 * @property {function} [log] - Logging function
 * @property {function} [emit] - IPC emit function for SubAgentPanel visibility
 * @property {string} [requestId] - Parent request ID for event correlation
 * @property {string} [conversationId] - Conversation ID for event correlation
 */

/**
 * @typedef {Object} ParallelResult
 * @property {{ type: string, text: string }[]} content - Formatted output content
 * @property {{ mode: 'parallel', results: import('./pi-subagent-runner.mjs').SubagentResult[], totalTasks: number }} details - Execution details
 * @property {boolean} [isError] - True if any task failed
 */

// ---------------------------------------------------------------------------
// Concurrency primitive: mapConcurrent
// ---------------------------------------------------------------------------

/**
 * Run async tasks with bounded concurrency, preserving result order.
 *
 * Creates a worker pool of size min(limit, items.length). Each worker pulls
 * the next item from a shared index counter, executes fn(item, index), and
 * stores the result at the corresponding position. Results are returned in
 * the same order as the input array.
 *
 * `staggerMs` adds a small delay between each worker's start to avoid
 * file-lock contention when multiple subagents read shared config.
 *
 * Ported from pi-subagents/parallel-utils.ts.
 *
 * @template T, R
 * @param {T[]} items - Items to process
 * @param {number} limit - Maximum concurrent workers
 * @param {(item: T, index: number) => Promise<R>} fn - Async function to run per item
 * @param {number} [staggerMs=150] - Stagger delay between worker starts (ms)
 * @returns {Promise<R[]>} Results in input order
 */
export async function mapConcurrent(items, limit, fn, staggerMs = 150) {
  // Clamp to at least 1; NaN/undefined/0/negative all become 1
  const safeLimit = Math.max(1, Math.floor(limit) || 1);
  const results = new Array(items.length);
  let next = 0;

  async function worker(workerIndex) {
    if (staggerMs > 0 && workerIndex > 0) {
      await new Promise((r) => setTimeout(r, workerIndex * staggerMs));
    }
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(safeLimit, items.length) }, (_, wi) =>
      worker(wi),
    ),
  );
  return results;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/**
 * Validate parallel tasks array.
 *
 * @param {ParallelTask[]} tasks
 * @returns {string|null} Error message or null if valid
 */
function validateTasks(tasks) {
  if (!Array.isArray(tasks) || tasks.length === 0) {
    return "Parallel tasks array must be non-empty";
  }

  if (tasks.length > MAX_PARALLEL_TASKS) {
    return `Too many parallel tasks: ${tasks.length} (max ${MAX_PARALLEL_TASKS})`;
  }

  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i];
    if (!t || typeof t.agent !== "string" || !t.agent.trim()) {
      return `Task ${i + 1}: missing or empty "agent" field`;
    }
    if (!t || typeof t.task !== "string" || !t.task.trim()) {
      return `Task ${i + 1}: missing or empty "task" field`;
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// Main: executeParallel
// ---------------------------------------------------------------------------

/**
 * Execute multiple independent agent tasks in parallel with bounded concurrency.
 *
 * 1. Validates the tasks array (non-empty, each has agent and task)
 * 2. Applies concurrency limit: min(options.concurrency || MAX_CONCURRENCY, tasks.length)
 * 3. Dispatches tasks via mapConcurrent, calling runSubagent() for each
 * 4. If failFast=true and any result fails, remaining tasks are cancelled
 * 5. Aggregates results and returns ParallelResult
 *
 * @param {ParallelTask[]} tasks - Array of tasks to dispatch
 * @param {ParallelOptions} [options] - Execution options
 * @returns {Promise<ParallelResult>}
 */
export async function executeParallel(tasks, options = {}) {
  const log = options.log || (() => {});

  // --- Validation (before accessing tasks.length) ---
  const validationError = validateTasks(tasks);
  if (validationError) {
    log(`[pi-parallel-executor] Validation failed: ${validationError}`);
    return {
      content: [{ type: "text", text: validationError }],
      details: {
        mode: "parallel",
        results: [],
        totalTasks: Array.isArray(tasks) ? tasks.length : 0,
      },
      isError: true,
    };
  }

  const parentRunPolicyContext = assertTrustedRunPolicyContext(options.runPolicyContext);
  const childRunPolicyContexts = tasks.map((task) =>
    deriveChildRunPolicyContext(parentRunPolicyContext, {
      requestedCwd: task.cwd || options.cwd || parentRunPolicyContext.executionCwd,
    }),
  );

  const concurrency = Math.min(
    options.concurrency || MAX_CONCURRENCY,
    tasks.length,
  );

  log(
    `[pi-parallel-executor] Dispatching ${tasks.length} tasks with concurrency=${concurrency}`,
  );

  // --- failFast abort controller ---
  // When failFast=true, the first task failure triggers cancellation of
  // remaining tasks via this controller. It composes with any parent signal.
  const failFastController = new AbortController();
  let failFastTriggered = false;

  // Forward parent signal abort to failFast controller
  if (options.signal) {
    if (options.signal.aborted) {
      failFastController.abort();
    } else {
      options.signal.addEventListener(
        "abort",
        () => failFastController.abort(),
        { once: true },
      );
    }
  }

  // --- Dispatch via mapConcurrent ---
  const results = await mapConcurrent(
    tasks,
    concurrency,
    async (task, index) => {
      // Check if we should skip (failFast triggered or parent cancelled)
      if (failFastController.signal.aborted) {
        log(
          `[pi-parallel-executor] Task ${index + 1} (${task.agent}): skipped (${failFastTriggered ? "failFast" : "cancelled"})`,
        );
        return makeSkippedResult(
          task,
          failFastTriggered ? "Skipped due to failFast" : "Cancelled",
        );
      }

      log(
        `[pi-parallel-executor] Task ${index + 1}/${tasks.length}: ${task.agent}`,
      );

      try {
        // TASK-002 (c): deterministic per-task toolId derived from the outer
        // spawn_subagent toolCallId (`${parentToolCallId}-parallel-${index}`)
        // so interleaved concurrent start/complete events pair without
        // collision. Only injected when the parent id is present — otherwise
        // omit so runSubagent's randomUUID fallback still applies.
        // TASK-002 (b): inherit the background flag from the parent session.
        const result = await runSubagent(task.agent, task.task, {
          modelOverride: task.model || undefined,
          cwd: childRunPolicyContexts[index].executionCwd,
          runPolicyContext: childRunPolicyContexts[index],
          effort: options.effort,
          agentsDir: options.agentsDir,
          additionalAgentsDirs: options.additionalAgentsDirs,
          signal: options.failFast ? failFastController.signal : options.signal,
          route: options.route,
          timeoutMs: options.timeoutMs,
          customTools: options.customTools,
          // ISS-20260420-005: each parallel subagent receives the same skill
          // roots as the parent session.
          skillsPaths: options.skillsPaths,
          subagentWriter: options.subagentWriter,
          canUseTool: options.canUseTool,
          noUserAvailable: options.noUserAvailable,
          capabilities: options.capabilities,
          sandboxPolicyOverride: options.sandboxPolicyOverride,
          sandboxEnabled: options.sandboxEnabled,
          commandPrefixBypass: options.commandPrefixBypass,
          deniedCommandPrefixes: options.deniedCommandPrefixes,
          emit: options.emit,
          requestId: options.requestId,
          conversationId: options.conversationId,
          isBackground: options.isBackground,
          ...(options.parentToolCallId
            ? { toolId: `${options.parentToolCallId}-parallel-${index}` }
            : {}),
          log,
        });

        // Check for failFast trigger
        if (options.failFast && result.exitCode !== 0 && !failFastTriggered) {
          failFastTriggered = true;
          log(
            `[pi-parallel-executor] failFast: task ${index + 1} (${task.agent}) failed, cancelling remaining`,
          );
          failFastController.abort();
        }

        return result;
      } catch (err) {
        const errorMsg = err?.message || String(err);
        log(
          `[pi-parallel-executor] Task ${index + 1} (${task.agent}): uncaught error: ${errorMsg}`,
        );

        if (options.failFast && !failFastTriggered) {
          failFastTriggered = true;
          failFastController.abort();
        }

        return {
          agent: task.agent,
          task: task.task,
          text: "",
          exitCode: 1,
          usage: { input: 0, output: 0 },
          model: null,
          attemptedModels: [],
          modelAttempts: [],
          error: errorMsg,
          cancelled: false,
        };
      }
    },
  );

  // --- Aggregate results ---
  const succeeded = results.filter((r) => r.exitCode === 0).length;
  const failed = results.length - succeeded;
  const hasErrors = failed > 0;

  const aggregated = aggregateParallelOutputs(results);
  const summary = `${succeeded}/${results.length} succeeded`;
  const fullContent = `${summary}\n\n${aggregated}`;

  log(`[pi-parallel-executor] Complete: ${summary}`);

  return {
    content: [{ type: "text", text: fullContent }],
    details: {
      mode: "parallel",
      results,
      totalTasks: tasks.length,
    },
    isError: hasErrors ? true : undefined,
  };
}

// ---------------------------------------------------------------------------
// Result helpers
// ---------------------------------------------------------------------------

/**
 * Create a skipped SubagentResult for tasks that were not executed
 * (due to failFast or cancellation).
 *
 * @param {ParallelTask} task - The task that was skipped
 * @param {string} reason - Why it was skipped
 * @returns {import('./pi-subagent-runner.mjs').SubagentResult}
 */
function makeSkippedResult(task, reason) {
  return {
    agent: task.agent,
    task: task.task,
    text: "",
    exitCode: -1, // -1 signals "skipped" (consistent with pi-subagents convention)
    usage: { input: 0, output: 0 },
    model: null,
    attemptedModels: [],
    modelAttempts: [],
    error: reason,
    cancelled: true,
  };
}

// ---------------------------------------------------------------------------
// Output aggregation
// ---------------------------------------------------------------------------

/**
 * Aggregate outputs from parallel task results into a single formatted string.
 *
 * Each task's output is formatted with a header showing its index and agent name,
 * plus status annotations for failures, skips, or empty output.
 *
 * Adapted from pi-subagents/parallel-utils.ts aggregateParallelOutputs().
 *
 * @param {import('./pi-subagent-runner.mjs').SubagentResult[]} results
 * @param {(index: number, agent: string) => string} [headerFormat] - Custom header formatter
 * @returns {string} Formatted combined output
 */
export function aggregateParallelOutputs(
  results,
  headerFormat = (i, agent) => `=== Task ${i + 1}: ${agent} ===`,
) {
  return results
    .map((r, i) => {
      const header = headerFormat(i, r.agent);
      const hasOutput = Boolean(r.text?.trim());

      let status = "";
      if (r.exitCode === -1) {
        status = "SKIPPED";
      } else if (r.exitCode !== 0 && r.exitCode !== null) {
        status = `FAILED${r.error ? `: ${r.error}` : ""}`;
      } else if (r.error) {
        status = `WARNING: ${r.error}`;
      } else if (!hasOutput) {
        status = "EMPTY OUTPUT";
      }

      const body = status
        ? hasOutput
          ? `[${status}]\n${r.text}`
          : `[${status}]`
        : r.text;

      return `${header}\n${body}`;
    })
    .join("\n\n");
}
