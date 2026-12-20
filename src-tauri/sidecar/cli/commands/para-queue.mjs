/**
 * `orion para queue` — DAG Builder for Task Execution.
 *
 * Analyzes file conflicts between planned tasks and builds an execution DAG
 * with maximum parallelism using a greedy first-fit algorithm.
 *
 * Algorithm:
 *   1. COLLECT — List tasks with status 'queued', filter to --project path
 *   2. ENRICH — Get task status envelopes, extract solution.files
 *   3. DAG BUILD — Greedy first-fit batching by file conflict detection
 *   4. WRITE — Add 'queued' activity entries with batch + dependency metadata
 *   5. RETURN — DAG structure with batches, parallelism info, conflict stats
 *
 * Usage:
 *   orion para queue --project <path> [--max-concurrency 2] [--json]
 */

import { resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { openDb } from '../db.mjs';
import { output } from '../output.mjs';
import { exitWithError, exitWithUsage } from '../errors.mjs';
import { addActivity, getTaskStatus } from '../lib/para-write.mjs';
import { listTasks } from '../lib/para-db.mjs';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const USAGE = `Usage: orion para queue --project <path> [options] [--json]

Options:
  --project <path>         Path to PARA project entity (required)
  --max-concurrency <n>    Max parallel tasks per batch (default: unlimited)
  --json                   Output as machine-readable JSON`;

/** Priority sort order — integer priorities are already ordered (1=highest, 5=lowest). */
const PRIORITY_ORDER = { 1: 0, 2: 1, 3: 2, 4: 3, 5: 4 };

// ---------------------------------------------------------------------------
// File conflict detection
// ---------------------------------------------------------------------------

/**
 * Extract the set of file paths from a task's solution.
 *
 * @param {object|null} solution - Solution detail from getTaskStatus
 * @returns {Set<string>} Set of file paths
 */
function extractFileSet(solution) {
  if (!solution || typeof solution !== 'object') return new Set();
  if (!Array.isArray(solution.files)) return new Set();
  return new Set(
    solution.files
      .filter(f => f && typeof f.path === 'string')
      .map(f => f.path)
  );
}

/**
 * Check if two sets have any overlap.
 *
 * @param {Set<string>} setA
 * @param {Set<string>} setB
 * @returns {boolean}
 */
function setsOverlap(setA, setB) {
  // Iterate the smaller set for efficiency
  const [smaller, larger] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
  for (const item of smaller) {
    if (larger.has(item)) return true;
  }
  return false;
}

/**
 * Count the number of conflicting task pairs.
 * A pair conflicts if their file sets overlap.
 *
 * @param {Array<{ id: string, files: Set<string> }>} taskEntries
 * @returns {{ detected: number, resolved: number }}
 */
function countConflicts(taskEntries) {
  let detected = 0;
  for (let i = 0; i < taskEntries.length; i++) {
    for (let j = i + 1; j < taskEntries.length; j++) {
      if (setsOverlap(taskEntries[i].files, taskEntries[j].files)) {
        detected++;
      }
    }
  }
  // All conflicts are "resolved" by the DAG — tasks with conflicts
  // are placed in separate sequential batches.
  return { detected, resolved: detected };
}

// ---------------------------------------------------------------------------
// DAG builder (greedy first-fit)
// ---------------------------------------------------------------------------

/**
 * Build execution batches using greedy first-fit file-conflict avoidance.
 *
 * Tasks are sorted by priority (urgent first). For each batch, tasks are
 * added if their files don't overlap with any task already in the batch.
 * If no task can fit (all remaining conflict with batch), the first
 * remaining task is force-added (deadlock prevention).
 *
 * @param {Array<{ id: string, title: string, priority: number, files: Set<string>, estimatedMinutes: number }>} tasks
 * @param {number} maxConcurrency - Max tasks per batch (0 = unlimited)
 * @returns {Array<{ id: string, tasks: Array<{ id: string, title: string, priority: number }>, parallel: boolean, depends_on: string[] }>}
 */
function buildBatches(tasks, maxConcurrency) {
  // Sort by priority (urgent first, then high, medium, low)
  const sorted = [...tasks].sort(
    (a, b) => (PRIORITY_ORDER[a.priority] ?? 3) - (PRIORITY_ORDER[b.priority] ?? 3)
  );

  /** @type {typeof sorted} */
  let remaining = sorted;
  const batches = [];
  let batchIndex = 0;

  while (remaining.length > 0) {
    const batch = [];
    const batchFiles = new Set();
    const used = new Set();

    for (const task of remaining) {
      // Respect max concurrency
      if (maxConcurrency > 0 && batch.length >= maxConcurrency) break;

      // Tasks with no files can always join any batch (no conflicts)
      if (task.files.size === 0 || !setsOverlap(task.files, batchFiles)) {
        batch.push(task);
        used.add(task.id);
        // Merge files into batch set
        for (const f of task.files) {
          batchFiles.add(f);
        }
      }
    }

    // Deadlock prevention: if no task was added (all remaining conflict
    // with each other on the very first pass), force-add the first one
    if (batch.length === 0) {
      const forced = remaining[0];
      batch.push(forced);
      used.add(forced.id);
    }

    const batchId = `batch-${batchIndex}`;
    const dependsOn = batchIndex > 0 ? [`batch-${batchIndex - 1}`] : [];

    batches.push({
      id: batchId,
      tasks: batch.map(t => ({
        id: t.id,
        title: t.title,
        priority: t.priority,
      })),
      parallel: batch.length > 1,
      depends_on: dependsOn,
    });

    // Remove used tasks from remaining
    remaining = remaining.filter(t => !used.has(t.id));
    batchIndex++;
  }

  return batches;
}

// ---------------------------------------------------------------------------
// Main handler
// ---------------------------------------------------------------------------

/**
 * Handle `orion para queue`.
 *
 * @param {Record<string, string|boolean>} flags
 * @param {boolean} jsonMode
 */
export async function handleQueue(flags, jsonMode) {
  // ── Validate required flags ──
  const projectPath = typeof flags.project === 'string' ? flags.project : null;
  if (!projectPath) {
    exitWithUsage('para queue', USAGE, jsonMode);
  }

  const resolvedProject = resolve(projectPath);
  if (!existsSync(resolvedProject)) {
    exitWithError(`Project path does not exist: ${resolvedProject}`, jsonMode);
  }

  const maxConcurrency = flags['max-concurrency']
    ? parseInt(flags['max-concurrency'], 10)
    : 0; // 0 = unlimited

  if (!jsonMode) {
    process.stdout.write(`Building execution queue for ${resolvedProject}...\n`);
  }

  const db = openDb(false); // read-write — we'll write 'queued' activity entries

  try {
    // ── Step 1: Collect queued tasks (status 'queued') ──
    // Tasks become 'queued' after plan-task binds their solution.
    // We use a generous limit since we need all tasks for conflict analysis.
    const taskResult = listTasks(db, {
      status: 'queued',
      limit: 100,
      sortBy: 'priority',
    });

    // Filter to tasks matching the project path (by sourcePath or projectId)
    const matchingTasks = taskResult.tasks.filter(t =>
      (t.sourcePath && t.sourcePath.startsWith(resolvedProject)) ||
      t.projectId === resolvedProject
    );

    if (matchingTasks.length === 0) {
      if (jsonMode) {
        output({
          project: resolvedProject,
          total_tasks: 0,
          batches: [],
          estimated_minutes: 0,
          conflicts_detected: 0,
          conflicts_resolved: 0,
          message: 'No planned tasks found with status "planned" for this project',
        }, true);
      } else {
        process.stdout.write(
          `No planned tasks found for project: ${resolvedProject}\n` +
          `Run 'orion para plan-tasks --project ${projectPath}' first.\n`
        );
      }
      return;
    }

    if (!jsonMode) {
      process.stdout.write(`Found ${matchingTasks.length} planned tasks\n`);
    }

    // ── Step 2: Enrich — get task status envelopes with solutions ──
    const enrichedTasks = [];
    const warnings = [];

    for (const task of matchingTasks) {
      const envelope = getTaskStatus(db, task.id);

      if (!envelope.solution) {
        warnings.push(`Task ${task.id} ("${task.title}") has no solution — skipping`);
        continue;
      }

      const files = extractFileSet(envelope.solution);

      enrichedTasks.push({
        id: task.id,
        title: task.title,
        priority: task.priority,
        files,
        estimatedMinutes: envelope.solution.estimated_minutes || 0,
      });
    }

    if (!jsonMode && warnings.length > 0) {
      for (const w of warnings) {
        process.stderr.write(`Warning: ${w}\n`);
      }
    }

    if (enrichedTasks.length === 0) {
      if (jsonMode) {
        output({
          project: resolvedProject,
          total_tasks: 0,
          batches: [],
          estimated_minutes: 0,
          conflicts_detected: 0,
          conflicts_resolved: 0,
          warnings,
          message: 'No tasks with valid solutions found',
        }, true);
      } else {
        process.stdout.write('No tasks with valid solutions found.\n');
      }
      return;
    }

    // ── Step 3: Detect conflicts and build DAG ──
    const conflicts = countConflicts(enrichedTasks);

    if (!jsonMode) {
      process.stdout.write(`File conflicts: ${conflicts.detected} pairs\n`);
      process.stdout.write('Building execution DAG...\n');
    }

    const batches = buildBatches(enrichedTasks, maxConcurrency);

    // ── Step 4: Write queue entries ──
    // Collect all task IDs from prior batches for depends_on
    const priorBatchTaskIds = [];

    for (const batch of batches) {
      const batchTaskIds = batch.tasks.map(t => t.id);

      for (let i = 0; i < batch.tasks.length; i++) {
        const task = batch.tasks[i];
        addActivity(db, task.id, 'queued', 'orion', {
          batch_id: batch.id,
          order: i,
          depends_on: [...priorBatchTaskIds],
          parallel_group: batch.id,
        });
      }

      // Accumulate task IDs for dependency tracking
      priorBatchTaskIds.push(...batchTaskIds);
    }

    // ── Step 5: Build summary ──
    const totalEstimatedMinutes = enrichedTasks.reduce(
      (sum, t) => sum + t.estimatedMinutes, 0
    );

    const dagResult = {
      project: resolvedProject,
      total_tasks: enrichedTasks.length,
      batches,
      estimated_minutes: totalEstimatedMinutes,
      conflicts_detected: conflicts.detected,
      conflicts_resolved: conflicts.resolved,
    };

    if (warnings.length > 0) {
      dagResult.warnings = warnings;
    }

    // ── Output ──
    if (jsonMode) {
      output(dagResult, true);
    } else {
      process.stdout.write(`\nExecution Queue:\n`);
      process.stdout.write(`  Total tasks: ${enrichedTasks.length}\n`);
      process.stdout.write(`  Batches: ${batches.length}\n`);
      process.stdout.write(`  Conflicts: ${conflicts.detected} detected, ${conflicts.resolved} resolved\n`);
      process.stdout.write(`  Estimated time: ${totalEstimatedMinutes} minutes\n\n`);

      for (const batch of batches) {
        const parallelLabel = batch.parallel ? ' (parallel)' : '';
        const depLabel = batch.depends_on.length > 0
          ? ` [after ${batch.depends_on.join(', ')}]`
          : '';
        process.stdout.write(`${batch.id}${parallelLabel}${depLabel}:\n`);
        for (const t of batch.tasks) {
          const prioLabel = `[P${t.priority}]`;
          process.stdout.write(`  ${prioLabel} ${t.id} — ${t.title}\n`);
        }
      }
    }
  } finally {
    db.close();
  }
}
