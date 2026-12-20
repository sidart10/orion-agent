/**
 * `orion para execute` — DAG Dispatch & Tracking.
 *
 * Dispatches queued tasks through the QueueScheduler, tracks progress
 * in real-time via PARA activity entries, and handles completion/failure.
 *
 * Prerequisites:
 *   - Tasks must have been queued (status: 'queued')
 *   - Tasks must have been queued (has 'queued' activity entry with batch metadata)
 *   - Run `orion para queue --project <path>` first
 *
 * Algorithm:
 *   1. ACQUIRE LOCK — prevent concurrent executions for the same project
 *   2. LOAD DAG — reconstruct batches from queued activity entries
 *   3. PREPARE SCHEDULER — transform PARA tasks into QueueScheduler items
 *   4. START EXECUTION — dispatch via multi-CLI executor with progress tracking
 *   5. WAIT FOR COMPLETION — poll scheduler state until terminal
 *   6. RETURN SUMMARY — completed/failed/cancelled counts
 *
 * Usage:
 *   orion para execute --project <path> [--max-concurrency 2] [--tool codex|gemini|claude] [--json]
 */

import { existsSync, writeFileSync, unlinkSync, readFileSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { openDb } from '../db.mjs';
import { output } from '../output.mjs';
import { exitWithError, exitWithUsage } from '../errors.mjs';
import { addActivity, updateTask, completeTask, getTaskStatus } from '../lib/para-write.mjs';
import { listTasks } from '../lib/para-db.mjs';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const USAGE = `Usage: orion para execute --project <path> [options] [--json]

Options:
  --project <path>         Path to PARA project entity (required)
  --max-concurrency <n>    Max parallel tasks (default: 2)
  --tool <name>            CLI tool to use: codex|gemini|claude (default: codex)
  --json                   Output as machine-readable JSON`;

const DEFAULT_TOOL = 'codex';
const DEFAULT_MAX_CONCURRENCY = 2;
const POLL_INTERVAL_MS = 500;
const MAX_EXECUTION_MS = 30 * 60 * 1000; // 30 minutes max total execution time

// ---------------------------------------------------------------------------
// Lock file management
// ---------------------------------------------------------------------------

/**
 * Acquire an execution lock for a project. Returns the lock file path
 * on success, or null if another execution is already running.
 *
 * @param {string} projectPath - Absolute path to project
 * @returns {string|null} Lock file path if acquired, null if locked
 */
function acquireLock(projectPath) {
  const lockDir = join(projectPath, '.orion');
  const lockPath = join(lockDir, 'execute.lock');

  if (existsSync(lockPath)) {
    try {
      const lock = JSON.parse(readFileSync(lockPath, 'utf-8'));
      // Check if the locking process is still alive
      try {
        process.kill(lock.pid, 0); // Signal 0 = check existence only
        return null; // Process still alive — locked
      } catch {
        // Process is dead — stale lock, remove it
        try { unlinkSync(lockPath); } catch { /* ignore */ }
      }
    } catch {
      // Invalid lock file — remove it
      try { unlinkSync(lockPath); } catch { /* ignore */ }
    }
  }

  mkdirSync(lockDir, { recursive: true });
  try {
    writeFileSync(
      lockPath,
      JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }),
      { flag: 'wx' }
    );
  } catch {
    return null; // Another process grabbed the lock between our check and write
  }

  const cleanup = () => {
    try { unlinkSync(lockPath); } catch { /* ignore */ }
  };
  process.once('exit', cleanup);
  process.once('SIGINT', () => { cleanup(); process.exit(1); });
  process.once('SIGTERM', () => { cleanup(); process.exit(1); });

  return lockPath;
}

// ---------------------------------------------------------------------------
// Execution prompt builder
// ---------------------------------------------------------------------------

/**
 * Build an execution prompt for the LLM that contains all context needed
 * to implement the planned solution.
 *
 * @param {object} task - Task object (camelCase fields)
 * @param {object} solution - Solution detail from task planning
 * @param {string} projectPath - Project directory path
 * @returns {string} Complete execution prompt
 */
function buildExecutionPrompt(task, solution, projectPath) {
  const sections = [];

  sections.push(`You are implementing a solution for the following task in project ${projectPath}.`);

  sections.push(`\n## Task
Title: ${task.title}
Priority: ${task.priority}`);

  if (task.notes) {
    sections.push(`Notes: ${task.notes}`);
  }

  sections.push(`\n## Solution to Implement
${solution.approach}`);

  if (Array.isArray(solution.files) && solution.files.length > 0) {
    sections.push(`\n## Files to Modify
${solution.files.map(f => `- ${f.path} (${f.action})`).join('\n')}`);
  }

  if (Array.isArray(solution.subtasks) && solution.subtasks.length > 0) {
    sections.push(`\n## Subtasks
${solution.subtasks.map((s, i) => `${i + 1}. ${s.title}`).join('\n')}`);
  }

  if (solution.commit_spec) {
    sections.push(`\n## Commit Specification
Type: ${solution.commit_spec.type}, Scope: ${solution.commit_spec.scope}, Message: ${solution.commit_spec.message}`);
  }

  if (solution.test_spec) {
    const commands = solution.test_spec.commands || [];
    const unit = solution.test_spec.unit || [];
    const testInfo = commands.length > 0
      ? `Run: ${commands.join(', ')}`
      : unit.length > 0
        ? `Test files: ${unit.join(', ')}`
        : 'Run existing tests after changes';
    sections.push(`\n## Testing
${testInfo}`);
  } else {
    sections.push(`\n## Testing
Run existing tests after changes`);
  }

  sections.push(`\nImplement the solution. Make the changes to the files listed above.`);

  return sections.join('\n');
}

// ---------------------------------------------------------------------------
// DAG reconstruction from queued activity entries
// ---------------------------------------------------------------------------

/**
 * Reconstruct batch structure from queued activity entries.
 *
 * @param {object[]} tasks - Array of enriched task objects with activity
 * @returns {{ batches: Map<string, object[]>, sortedBatchIds: string[] }}
 */
function reconstructBatches(tasks) {
  /** @type {Map<string, object[]>} batch_id → tasks */
  const batches = new Map();

  for (const task of tasks) {
    const activity = Array.isArray(task.activity) ? task.activity : [];
    // Find the most recent 'queued' entry
    const queuedEntry = [...activity].reverse().find(e => e.action === 'queued');
    if (!queuedEntry || !queuedEntry.detail) continue;

    const detail = typeof queuedEntry.detail === 'object'
      ? queuedEntry.detail
      : {};

    const batchId = detail.batch_id || 'batch-0';
    const order = detail.order ?? 0;
    const dependsOn = Array.isArray(detail.depends_on) ? detail.depends_on : [];
    const parallelGroup = detail.parallel_group || batchId;

    if (!batches.has(batchId)) {
      batches.set(batchId, []);
    }
    batches.get(batchId).push({
      task,
      batchId,
      order,
      dependsOn,
      parallelGroup,
    });
  }

  // Sort batches by batch index (batch-0, batch-1, ...)
  const sortedBatchIds = [...batches.keys()].sort((a, b) => {
    const aNum = parseInt((a.match(/\d+/) || ['999'])[0]);
    const bNum = parseInt((b.match(/\d+/) || ['999'])[0]);
    return aNum - bNum;
  });

  // Sort tasks within each batch by order
  for (const [, batchTasks] of batches) {
    batchTasks.sort((a, b) => a.order - b.order);
  }

  return { batches, sortedBatchIds };
}

// ---------------------------------------------------------------------------
// Main handler
// ---------------------------------------------------------------------------

/**
 * Handle `orion para execute`.
 *
 * @param {Record<string, string|boolean>} flags
 * @param {boolean} jsonMode
 */
export async function handleExecute(flags, jsonMode) {
  // ── Validate required flags ──
  const projectPath = typeof flags.project === 'string' ? flags.project : null;
  if (!projectPath) {
    exitWithUsage('para execute', USAGE, jsonMode);
  }

  const resolvedProject = resolve(projectPath);
  if (!existsSync(resolvedProject)) {
    exitWithError(`Project path does not exist: ${resolvedProject}`, jsonMode);
  }

  const maxConcurrency = flags['max-concurrency']
    ? parseInt(flags['max-concurrency'], 10)
    : DEFAULT_MAX_CONCURRENCY;

  const selectedTool = typeof flags.tool === 'string' ? flags.tool : DEFAULT_TOOL;

  // ── Step 0: Acquire concurrency lock ──
  const lockPath = acquireLock(resolvedProject);
  if (!lockPath) {
    exitWithError(
      `Another execution is already running for this project: ${resolvedProject}`,
      jsonMode
    );
  }

  if (!jsonMode) {
    process.stdout.write(`Executing queued tasks for ${resolvedProject}...\n`);
    process.stdout.write(`Tool: ${selectedTool} | Max concurrency: ${maxConcurrency}\n`);
  }

  const db = openDb(false); // read-write
  const taskResults = [];
  const startTime = Date.now();

  try {
    // ── Step 1: Load DAG — find queued tasks ──
    const taskResult = listTasks(db, {
      status: 'queued',
      limit: 200,
      sortBy: 'priority',
    });

    // Filter to tasks matching the project path
    const matchingTasks = taskResult.tasks.filter(t =>
      (t.sourcePath && t.sourcePath.startsWith(resolvedProject)) ||
      t.projectId === resolvedProject
    );

    // Further filter to tasks that have 'queued' activity entries
    const queuedTasks = matchingTasks.filter(t => {
      const activity = Array.isArray(t.activity) ? t.activity : [];
      return activity.some(e => e.action === 'queued');
    });

    if (queuedTasks.length === 0) {
      if (jsonMode) {
        output({
          project: resolvedProject,
          total: 0,
          completed: 0,
          failed: 0,
          cancelled: 0,
          tasks: [],
          message: 'No queued tasks found. Run `orion para queue` first.',
        }, true);
      } else {
        process.stdout.write(
          `No queued tasks found for project: ${resolvedProject}\n` +
          `Run 'orion para queue --project ${projectPath}' first.\n`
        );
      }
      return;
    }

    if (!jsonMode) {
      process.stdout.write(`Found ${queuedTasks.length} queued tasks\n`);
    }

    // ── Step 2: Reconstruct batch structure ──
    const { batches, sortedBatchIds } = reconstructBatches(queuedTasks);

    if (sortedBatchIds.length === 0) {
      exitWithError('Failed to reconstruct batch structure from queued tasks.', jsonMode);
    }

    if (!jsonMode) {
      process.stdout.write(`Batches: ${sortedBatchIds.length}\n\n`);
    }

    // ── Step 3: Build QueueScheduler items ──
    const { QueueScheduler } = await import('../../ccw/services/queue-scheduler.mjs');

    const items = [];
    for (const batchId of sortedBatchIds) {
      const batchTasks = batches.get(batchId) || [];
      for (const entry of batchTasks) {
        const { task } = entry;
        // Get full envelope for solution
        const envelope = getTaskStatus(db, task.id);
        const solution = envelope.solution;

        if (!solution) {
          if (!jsonMode) {
            process.stderr.write(`Warning: Task ${task.id} has no solution — skipping\n`);
          }
          continue;
        }

        const prompt = buildExecutionPrompt(task, solution, resolvedProject);

        items.push({
          id: task.id,
          prompt,
          executionGroup: entry.parallelGroup,
          dependsOn: entry.dependsOn,
          taskId: task.id,
          metadata: {
            taskId: task.id,
            title: task.title,
            tool: selectedTool,
            projectPath: resolvedProject,
            batchId: entry.batchId,
          },
        });
      }
    }

    if (items.length === 0) {
      exitWithError('No tasks with valid solutions to execute.', jsonMode);
    }

    // ── Step 4: Create and start scheduler ──
    const { execute } = await import('../../ccw/cli/executor.mjs');

    const scheduler = new QueueScheduler({
      projectPath: resolvedProject,
      emit: (event) => {
        if (jsonMode) {
          output(event, true);
        }
      },
      executeQuery: async (prompt, context) => {
        const { metadata, itemId } = context;
        const taskId = metadata.taskId;
        const taskStartTime = Date.now();

        // Mark execution started in PARA activity
        addActivity(db, taskId, 'execution_started', 'orion', {
          agent_id: itemId || taskId,
          session_id: `exec-${Date.now()}`,
          tool: metadata.tool,
        });

        if (!jsonMode) {
          process.stderr.write(`  [${metadata.batchId}] Executing: ${metadata.title}\n`);
        }

        // Execute via multi-CLI
        const result = await execute(
          {
            tool: metadata.tool,
            prompt,
            mode: 'auto',
            dir: metadata.projectPath,
            timeoutMs: 10 * 60 * 1000, // 10 min per task
          },
          {
            requestId: `exec-${taskId}`,
            emit: () => {},
            log: (...args) => {
              if (!jsonMode) process.stderr.write(`  [${taskId}] ${args.join(' ')}\n`);
            },
          }
        );

        const taskDuration = Date.now() - taskStartTime;

        if (result.success) {
          // Record success in PARA
          addActivity(db, taskId, 'progress', 'orion', {
            message: 'Execution completed successfully',
            duration_ms: taskDuration,
            tool: metadata.tool,
            execution_id: result.executionId,
          });
          completeTask(db, taskId, 'orion');

          taskResults.push({
            id: taskId,
            title: metadata.title,
            status: 'done',
            duration_ms: taskDuration,
          });

          if (!jsonMode) {
            process.stderr.write(`  [${metadata.batchId}] Completed: ${metadata.title} (${taskDuration}ms)\n`);
          }
        } else {
          // Record failure in PARA
          const errorMsg = (result.stderr || 'Execution failed').substring(0, 500);
          addActivity(db, taskId, 'failed', 'orion', {
            reason: errorMsg,
            error: errorMsg,
            retryable: true,
            duration_ms: taskDuration,
            tool: metadata.tool,
            execution_id: result.executionId,
          });
          updateTask(db, taskId, { status: 'blocked' });

          taskResults.push({
            id: taskId,
            title: metadata.title,
            status: 'blocked',
            duration_ms: taskDuration,
            error: errorMsg,
          });

          if (!jsonMode) {
            process.stderr.write(
              `  [${metadata.batchId}] Failed: ${metadata.title} — ${errorMsg.substring(0, 100)}\n`
            );
          }

          // Throw so QueueScheduler marks the item as failed and
          // cancels dependent items
          throw new Error(errorMsg);
        }

        return result;
      },
      log: (...args) => {
        if (!jsonMode) process.stderr.write(`[scheduler] ${args.join(' ')}\n`);
      },
      maxConcurrency,
    });

    scheduler.start(items);
    // CRITICAL: start() transitions to RUNNING but doesn't process items.
    // tick() is required to begin dispatching.
    scheduler.tick();

    // ── Step 5: Wait for completion ──
    // Poll scheduler state until it reaches a terminal status.
    // The tick() method is re-entrant — it's called internally when
    // tasks complete. We poll getState() to detect when all items
    // have reached terminal states.
    const terminalStatuses = new Set(['completed', 'failed', 'idle']);

    while (true) {
      const state = scheduler.getState();
      if (terminalStatuses.has(state.status)) break;

      // Also break if status is 'running' but all items are terminal
      // (edge case: scheduler hasn't self-transitioned yet)
      if (state.status === 'running') {
        const allDone = state.items.every(i =>
          ['completed', 'failed', 'cancelled', 'skipped'].includes(i.status)
        );
        if (allDone) break;
      }

      // Safety timeout — prevent infinite polling
      if (Date.now() - startTime > MAX_EXECUTION_MS) {
        if (!jsonMode) {
          process.stderr.write(`\nExecution timed out after ${MAX_EXECUTION_MS / 60000} minutes.\n`);
        }
        break;
      }

      await new Promise(r => setTimeout(r, POLL_INTERVAL_MS));
    }

    // ── Step 6: Build summary ──
    // Include any cancelled tasks from the scheduler (dependency failures)
    const finalState = scheduler.getState();
    for (const item of finalState.items) {
      const alreadyTracked = taskResults.some(r => r.id === item.id);
      if (!alreadyTracked && item.status === 'cancelled') {
        taskResults.push({
          id: item.id,
          title: item.metadata?.title || item.id,
          status: 'cancelled',
          duration_ms: 0,
          error: item.error || 'Dependency failed or was cancelled',
        });
      }
    }

    const totalDuration = Date.now() - startTime;
    // taskResults statuses use the migration-0034 vocabulary: success path
    // pushes 'done', failure path pushes 'blocked' (see Step 4 above).
    const completedCount = taskResults.filter(r => r.status === 'done').length;
    const failedCount = taskResults.filter(r => r.status === 'blocked').length;
    const cancelledCount = taskResults.filter(r => r.status === 'cancelled').length;

    const summary = {
      project: resolvedProject,
      total: items.length,
      completed: completedCount,
      failed: failedCount,
      cancelled: cancelledCount,
      duration_ms: totalDuration,
      tool: selectedTool,
      tasks: taskResults,
    };

    if (jsonMode) {
      output(summary, true);
    } else {
      process.stdout.write(`\nExecution Summary:\n`);
      process.stdout.write(`  Total: ${items.length}\n`);
      process.stdout.write(`  Completed: ${completedCount}\n`);
      process.stdout.write(`  Failed: ${failedCount}\n`);
      if (cancelledCount > 0) {
        process.stdout.write(`  Cancelled: ${cancelledCount}\n`);
      }
      process.stdout.write(`  Duration: ${Math.round(totalDuration / 1000)}s\n`);
      process.stdout.write(`  Tool: ${selectedTool}\n\n`);

      for (const r of taskResults) {
        const statusLabel = r.status === 'done' ? '[OK]  '
          : r.status === 'blocked' ? '[FAIL]'
          : '[SKIP]';
        process.stdout.write(`  ${statusLabel} ${r.id} — ${r.title}`);
        if (r.duration_ms > 0) {
          process.stdout.write(` (${Math.round(r.duration_ms / 1000)}s)`);
        }
        process.stdout.write('\n');
      }
    }
  } finally {
    db.close();
  }
}
