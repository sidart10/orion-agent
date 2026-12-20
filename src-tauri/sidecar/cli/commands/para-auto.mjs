/**
 * `orion para auto` — End-to-end autonomous pipeline.
 *
 * Chains: discover → plan-tasks → queue → execute
 *
 * Usage:
 *   orion para auto --project <path> [--scope <subdir>] [--tool gemini]
 *                   [--max-concurrency 2] [--perspectives 3] [--json]
 */

import { output } from '../output.mjs';
import { exitWithError, exitWithUsage } from '../errors.mjs';

/**
 * @param {Record<string, string|boolean>} flags
 * @param {boolean} jsonMode
 */
export async function handleAuto(flags, jsonMode) {
  const project = typeof flags.project === 'string' ? flags.project : null;

  if (!project) {
    exitWithUsage(
      'para auto',
      'orion para auto --project <path> [--scope <subdir>] [--tool gemini] [--max-concurrency 2] [--json]',
      jsonMode
    );
  }

  const results = { discover: null, plan: null, queue: null, execute: null };

  try {
    // -----------------------------------------------------------------------
    // Step 1: Discover
    // -----------------------------------------------------------------------
    emit(jsonMode, { phase: 'discover', status: 'starting' });
    const { handleDiscover } = await import('./para-discover.mjs');

    // Capture output by temporarily intercepting stdout
    const discoverResult = await captureHandler(
      () => handleDiscover(flags, true) // always JSON to capture structured output
    );
    results.discover = discoverResult;
    emit(jsonMode, { phase: 'discover', status: 'complete', created: discoverResult?.tasksCreated ?? 0 });

    if (!discoverResult || (discoverResult.tasksCreated ?? 0) === 0) {
      const summary = {
        project,
        status: 'no_tasks_found',
        message: 'Discovery found no issues to address.',
        results,
      };
      output(summary, jsonMode);
      return;
    }

    // -----------------------------------------------------------------------
    // Step 2: Plan all discovered tasks
    // -----------------------------------------------------------------------
    emit(jsonMode, { phase: 'plan', status: 'starting' });
    const { handlePlanTasks } = await import('./para-plan.mjs');

    const planFlags = {
      ...flags,
      project,
      status: 'todo',
      review: true, // auto-review in auto mode
    };
    const planResult = await captureHandler(
      () => handlePlanTasks(planFlags, true)
    );
    results.plan = planResult;
    emit(jsonMode, { phase: 'plan', status: 'complete', planned: planResult?.planned ?? 0 });

    if (!planResult || (planResult.planned ?? 0) === 0) {
      const summary = {
        project,
        status: 'no_tasks_planned',
        message: 'No tasks could be planned. Check task-status for details.',
        results,
      };
      output(summary, jsonMode);
      return;
    }

    // -----------------------------------------------------------------------
    // Step 3: Queue (build DAG)
    // -----------------------------------------------------------------------
    emit(jsonMode, { phase: 'queue', status: 'starting' });
    const { handleQueue } = await import('./para-queue.mjs');

    const queueFlags = { ...flags, project };
    const queueResult = await captureHandler(
      () => handleQueue(queueFlags, true)
    );
    results.queue = queueResult;
    emit(jsonMode, { phase: 'queue', status: 'complete', batches: queueResult?.batches?.length ?? 0 });

    // Check for unresolved conflicts
    if (queueResult && (queueResult.conflicts_detected ?? 0) > (queueResult.conflicts_resolved ?? 0)) {
      const summary = {
        project,
        status: 'unresolved_conflicts',
        message: 'Unresolved file conflicts detected. Run `orion para queue` interactively to resolve.',
        unresolved: (queueResult.conflicts_detected ?? 0) - (queueResult.conflicts_resolved ?? 0),
        results,
      };
      output(summary, jsonMode);
      return;
    }

    // -----------------------------------------------------------------------
    // Step 4: Execute
    // -----------------------------------------------------------------------
    emit(jsonMode, { phase: 'execute', status: 'starting' });
    const { handleExecute } = await import('./para-execute.mjs');

    const executeFlags = { ...flags, project };
    const executeResult = await captureHandler(
      () => handleExecute(executeFlags, true)
    );
    results.execute = executeResult;
    emit(jsonMode, { phase: 'execute', status: 'complete', completed: executeResult?.completed ?? 0 });

    // -----------------------------------------------------------------------
    // Final Summary
    // -----------------------------------------------------------------------
    const summary = {
      project,
      status: 'complete',
      discovered: discoverResult?.tasksCreated ?? 0,
      planned: planResult?.planned ?? 0,
      batches: queueResult?.batches?.length ?? 0,
      executed: executeResult?.total ?? 0,
      completed: executeResult?.completed ?? 0,
      failed: executeResult?.failed ?? 0,
      results,
    };
    output(summary, jsonMode);

  } catch (err) {
    exitWithError(`Auto pipeline failed: ${err.message || String(err)}`, jsonMode);
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Emit a pipeline progress event.
 * @param {boolean} jsonMode
 * @param {object} event
 */
function emit(jsonMode, event) {
  if (jsonMode) {
    output({ type: 'autoPipelineProgress', ...event }, true);
  } else {
    process.stderr.write(`[auto] ${event.phase}: ${event.status}\n`);
  }
}

/**
 * Capture a handler's stdout JSON output by intercepting process.stdout.write.
 *
 * The workflow handlers call `output(data, true)` which writes JSON to stdout.
 * We intercept stdout to capture the structured data and parse the last
 * complete JSON line as the result.
 *
 * @param {() => Promise<void>} fn - Handler to run
 * @returns {Promise<object|null>} Parsed JSON result
 */
async function captureHandler(fn) {
  const chunks = [];
  const origWrite = process.stdout.write;

  process.stdout.write = function (chunk, ...args) {
    if (typeof chunk === 'string') {
      chunks.push(chunk);
    } else {
      chunks.push(chunk.toString());
    }
    return true;
  };

  try {
    await fn();
  } catch (err) {
    if (err.code === 'ERR_PROCESS_EXIT' || err.message?.includes('process.exit')) {
      // exitWithError called — check if captured output contains an error
      const captured = chunks.join('');
      if (captured) {
        // Output was captured before exit — parse it normally below
      } else {
        // No output captured — handler failed before writing anything
        throw new Error(`Handler exited without output: ${err.message || 'unknown error'}`);
      }
    } else {
      throw err;
    }
  } finally {
    process.stdout.write = origWrite;
  }

  // Parse the last complete JSON object from captured output
  const full = chunks.join('');
  const lines = full.split('\n').filter(Boolean);

  // Walk backwards to find the last parseable JSON line
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      return JSON.parse(lines[i]);
    } catch {
      continue;
    }
  }

  return null;
}
