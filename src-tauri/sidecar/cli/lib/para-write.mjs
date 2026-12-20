/**
 * PARA Task Write Operations
 *
 * Direct SQLite write queries for PARA task mutations.
 * Counterpart to para-db.mjs (reads). Replicates the logic from
 * Rust task_invoke.rs for use in the `orion para` CLI.
 *
 * All functions accept a DatabaseSync instance as the first argument
 * (dependency injection for testability).
 */

import { readFileSync, existsSync } from 'fs';
import { join, resolve } from 'path';
import { randomBytes } from 'crypto';
import { VALID_STATUSES, VALID_PRIORITIES, resolvePriority } from './para-db.mjs';
import { getOrionHome } from '../../lib/paths.mjs';
import { readManifest } from '../../para/manifest-frontmatter.mjs';

// ---------------------------------------------------------------------------
// ID generation (matches Rust generate_task_id)
// ---------------------------------------------------------------------------

const CHARSET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/**
 * Generate a task ID: `task_` + 12 random alphanumeric chars.
 * Matches the Rust implementation in task_invoke.rs.
 * @returns {string}
 */
export function generateTaskId() {
  const bytes = randomBytes(12);
  let suffix = '';
  for (let i = 0; i < 12; i++) {
    suffix += CHARSET[bytes[i] % CHARSET.length];
  }
  return `task_${suffix}`;
}

/**
 * Generate a solution ID: `sol_` + 12 random alphanumeric chars.
 * @returns {string}
 */
export function generateSolutionId() {
  const bytes = randomBytes(12);
  let suffix = '';
  for (let i = 0; i < 12; i++) {
    suffix += CHARSET[bytes[i] % CHARSET.length];
  }
  return `sol_${suffix}`;
}

// ---------------------------------------------------------------------------
// Entity inference (matches Rust infer_entity_ids)
// ---------------------------------------------------------------------------

/**
 * Infer project_id and area_id from a PARA entity directory path by reading its
 * manifest. Routes through the both-format-aware {@link readManifest}, so the
 * id is read from the legacy `_meta.yaml` whole-file YAML OR the new `index.md`
 * frontmatter fence — a body line `id: foo` is never mis-parsed.
 *
 * @param {string} entityPath - Absolute path to entity directory (or manifest)
 * @returns {{ projectId: string|null, areaId: string|null }}
 */
export function inferEntityIds(entityPath) {
  // Normalize: DB stores paths ending in /_meta.yaml (or /index.md); we want
  // the directory so we can resolve whichever manifest is present.
  let dirPath = entityPath;
  if (dirPath.endsWith('/_meta.yaml')) {
    dirPath = dirPath.slice(0, -'/_meta.yaml'.length);
  } else if (dirPath.endsWith('/index.md')) {
    dirPath = dirPath.slice(0, -'/index.md'.length);
  }

  // Prefer the new index.md manifest; fall back to legacy _meta.yaml.
  const indexMd = join(dirPath, 'index.md');
  const metaPath = existsSync(indexMd) ? indexMd : join(dirPath, '_meta.yaml');
  if (!existsSync(metaPath)) return { projectId: null, areaId: null };

  let content;
  try {
    content = readFileSync(metaPath, 'utf-8');
  } catch {
    return { projectId: null, areaId: null };
  }

  const rawId = readManifest(content).data?.id;
  const id =
    typeof rawId === 'string'
      ? rawId.trim()
      : rawId !== undefined && rawId !== null
        ? String(rawId)
        : null;

  let projectId = null;
  let areaId = null;
  if (id) {
    if (id.startsWith('proj_')) projectId = id;
    else if (id.startsWith('area_')) areaId = id;
  }

  return { projectId, areaId };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function safeJsonParse(str, fallback) {
  if (!str || typeof str !== 'string') return fallback;
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function mapTaskRow(row) {
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    priority: row.priority,
    dueDate: row.due_date,
    doDate: row.do_date,
    assignee: row.assignee,
    blockedBy: row.blocked_by,
    projectId: row.project_id,
    areaId: row.area_id,
    parentId: row.parent_id,
    url: row.url,
    notes: row.notes,
    tags: safeJsonParse(row.tags, []),
    isArchived: row.is_archived !== 0,
    sourcePath: row.source_path,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
    seq: row.seq,
    createdBy: row.created_by,
    completedBy: row.completed_by,
    estimateMinutes: row.estimate_minutes,
    recurrence: row.recurrence,
    sortOrder: row.sort_order,
    activity: safeJsonParse(row.activity, []),
    sessionId: row.session_id,
    boundSolutionId: row.bound_solution_id,
  };
}

const TASK_SELECT_COLS =
  'id, title, status, priority, due_date, do_date, assignee, blocked_by, ' +
  'project_id, area_id, parent_id, url, notes, tags, is_archived, source_path, ' +
  'created_at, updated_at, completed_at, seq, created_by, completed_by, ' +
  'estimate_minutes, recurrence, sort_order, activity, session_id, bound_solution_id';

/**
 * Fetch a single task by ID. Throws if not found.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} taskId
 * @returns {object} camelCase task object
 */
function fetchTaskById(db, taskId) {
  const row = db
    .prepare(`SELECT ${TASK_SELECT_COLS} FROM para_tasks WHERE id = ?`)
    .get(taskId);
  if (!row) throw new Error(`Task not found: ${taskId}`);
  return mapTaskRow(row);
}

// ---------------------------------------------------------------------------
// Write operations
// ---------------------------------------------------------------------------

/**
 * Create a new task. Mirrors Rust handle_task_create.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {object} opts
 * @param {string} opts.title
 * @param {string} opts.entityPath - Absolute path to PARA entity directory
 * @param {number} [opts.priority=3]
 * @param {string} [opts.status='todo']
 * @param {string} [opts.dueDate]
 * @param {string} [opts.doDate]
 * @param {string} [opts.notes]
 * @param {string[]} [opts.tags]
 * @param {string} [opts.parentId]
 * @param {string} [opts.url]
 * @param {string} [opts.assignee]
 * @param {string} [opts.blockedBy]
 * @param {string} [opts.createdBy='user']
 * @param {number} [opts.estimateMinutes]
 * @param {string} [opts.recurrence]
 * @param {number} [opts.sortOrder]
 * @param {string} [opts.sessionId]
 * @returns {object} Full task object (camelCase)
 */
export function createTask(db, opts) {
  const title = opts.title;
  if (!title) throw new Error('title required');

  const rawEntityPath = opts.entityPath;
  if (!rawEntityPath) throw new Error('entityPath required');
  // Normalize: callers may pass DB paths ending in /_meta.yaml — strip to directory
  const entityPath = rawEntityPath.endsWith('/_meta.yaml')
    ? rawEntityPath.slice(0, -'/_meta.yaml'.length)
    : rawEntityPath;

  // Security: validate entity path is within the Orion vault (matches Rust validate_entity_path)
  // getOrionHome() reads ORION_VAULT_ROOT with the ~/Orion fallback — the
  // ONLY sanctioned resolver (vault-path-sidecar-bypass audit).
  const vaultRoot = getOrionHome();
  const resolved = resolve(entityPath);
  if (!resolved.startsWith(resolve(vaultRoot))) {
    throw new Error(`Entity path must be within Orion vault (${vaultRoot}): ${entityPath}`);
  }

  const taskId = generateTaskId();
  const now = new Date().toISOString();
  const status = opts.status || 'todo';
  const priority = resolvePriority(opts.priority) ?? 3;
  const createdBy = opts.createdBy || 'user';

  // Validate status
  if (!VALID_STATUSES.includes(status)) {
    throw new Error(`Invalid status '${status}'. Must be one of: ${VALID_STATUSES.join(', ')}`);
  }

  // Infer project/area IDs from entity _meta.yaml
  const { projectId: inferredProjectId, areaId: inferredAreaId } = inferEntityIds(entityPath);
  const projectId = inferredProjectId || opts.projectId || null;
  const areaId = inferredAreaId || opts.areaId || null;

  const tagsJson = JSON.stringify(opts.tags || []);
  const isArchived = entityPath.includes('/Archive/') ? 1 : 0;
  const sourcePath = entityPath;

  // Initial activity entry (matches Rust: {"at": now, "action": "created", "by": createdBy})
  const initialActivity = [{ at: now, action: 'created', by: createdBy }];
  const activityJson = JSON.stringify(initialActivity);

  // Compute seq atomically inside the INSERT (matches Rust: per-entity scope via
  // source_path LIKE pattern). Embedding the subquery avoids the TOCTOU race of
  // a separate SELECT then INSERT.
  const seqPattern = sourcePath + '%';

  const stmt = db.prepare(`
    INSERT INTO para_tasks (
      id, title, status, priority, due_date, do_date, assignee, blocked_by,
      project_id, area_id, parent_id, url, notes, tags, is_archived, source_path,
      created_at, updated_at, completed_at, seq, created_by, completed_by,
      estimate_minutes, recurrence, sort_order, activity, session_id, bound_solution_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
      COALESCE((SELECT MAX(seq) FROM para_tasks WHERE source_path LIKE ?), 0) + 1,
      ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  stmt.run(
    taskId, title, status, priority,
    opts.dueDate || null, opts.doDate || null,
    opts.assignee || null, opts.blockedBy || null,
    projectId, areaId,
    opts.parentId || null, opts.url || null,
    opts.notes || null, tagsJson, isArchived, sourcePath,
    now, now, null,
    seqPattern,
    createdBy, null,
    opts.estimateMinutes ?? null, opts.recurrence || null,
    opts.sortOrder ?? null, activityJson, opts.sessionId || null, null
  );

  return fetchTaskById(db, taskId);
}

/**
 * Update an existing task. Mirrors Rust handle_task_update.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} taskId
 * @param {object} changes - camelCase field names to update
 * @returns {object} Updated task object
 */
export function updateTask(db, taskId, changes) {
  if (!taskId) throw new Error('taskId required');
  const existing = fetchTaskById(db, taskId);

  // Validate status and priority if provided
  if ('status' in changes && !VALID_STATUSES.includes(changes.status)) {
    throw new Error(`Invalid status '${changes.status}'. Must be one of: ${VALID_STATUSES.join(', ')}`);
  }
  if ('priority' in changes) {
    changes = { ...changes, priority: resolvePriority(changes.priority) };
  }

  const now = new Date().toISOString();
  const setClauses = [];
  const params = [];

  // Field map: camelCase arg -> snake_case DB column
  const fieldMap = [
    ['title', 'title'], ['status', 'status'], ['priority', 'priority'],
    ['dueDate', 'due_date'], ['doDate', 'do_date'], ['assignee', 'assignee'],
    ['blockedBy', 'blocked_by'], ['projectId', 'project_id'], ['areaId', 'area_id'],
    ['parentId', 'parent_id'], ['url', 'url'], ['notes', 'notes'],
    ['estimateMinutes', 'estimate_minutes'], ['recurrence', 'recurrence'],
    ['sortOrder', 'sort_order'], ['createdBy', 'created_by'],
    ['sessionId', 'session_id'], ['boundSolutionId', 'bound_solution_id'],
  ];

  const changedFields = [];

  for (const [argKey, dbCol] of fieldMap) {
    if (argKey in changes) {
      setClauses.push(`${dbCol} = ?`);
      params.push(changes[argKey] ?? null);
      if (existing[argKey] !== changes[argKey]) {
        changedFields.push(argKey);
      }
    }
  }

  // Handle tags specially (array -> JSON string)
  if ('tags' in changes) {
    setClauses.push('tags = ?');
    params.push(JSON.stringify(changes.tags || []));
    changedFields.push('tags');
  }

  // If status changes to done, set completed_at and completed_by
  if (changes.status === 'done') {
    setClauses.push('completed_at = ?');
    params.push(now);
    const completedBy = changes.completedBy || 'user';
    setClauses.push('completed_by = ?');
    params.push(completedBy);
    if (existing.completedBy !== completedBy) changedFields.push('completedBy');
  }

  if (setClauses.length === 0) throw new Error('No fields to update');

  // Always update updated_at
  setClauses.push('updated_at = ?');
  params.push(now);

  // Build activity entry for field changes
  if (changedFields.length > 0) {
    // Activity label stays 'completed' (historical verb) even though status value is 'done'
    const action = changes.status === 'done' ? 'completed' : 'updated';
    const by = changes.completedBy || changes.createdBy || 'user';
    const detail = changedFields.join(', ');

    const activityArr = Array.isArray(existing.activity) ? [...existing.activity] : [];
    activityArr.push({ at: now, action, by, detail });
    setClauses.push('activity = ?');
    params.push(JSON.stringify(activityArr));
  }

  // WHERE clause
  params.push(taskId);

  const sql = `UPDATE para_tasks SET ${setClauses.join(', ')} WHERE id = ?`;
  db.prepare(sql).run(...params);

  return fetchTaskById(db, taskId);
}

/**
 * Complete a task (set status=done). Mirrors Rust handle_task_complete.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} taskId
 * @param {string} [completedBy='user']
 * @returns {object} Updated task object
 */
export function completeTask(db, taskId, completedBy = 'user') {
  return updateTask(db, taskId, { status: 'done', completedBy });
}

/**
 * Delete a task. Mirrors Rust handle_task_delete.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} taskId
 * @returns {{ deleted: boolean, id: string, title: string }}
 */
export function deleteTask(db, taskId) {
  if (!taskId) throw new Error('taskId required');
  const existing = fetchTaskById(db, taskId);

  db.prepare('DELETE FROM para_tasks WHERE id = ?').run(taskId);

  // Phase-2 2f cascade: memory_edges has no FK, so the task's edges would
  // dangle. Prune both directions. Non-fatal — the orphan reconcile sweep
  // heals any miss on the next reindex. (node:sqlite: single-quote literals.)
  try {
    db.prepare('DELETE FROM memory_edges WHERE from_id = ? OR to_id = ?').run(
      taskId,
      taskId,
    );
  } catch {
    // memory_edges may be absent on a pre-v20 / minimal DB — ignore.
  }

  return {
    deleted: true,
    id: taskId,
    title: existing.title,
    sourcePath: existing.sourcePath,
  };
}

/**
 * Add a note to a task's activity log. Mirrors Rust handle_task_add_note.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} taskId
 * @param {string} message
 * @param {string} [by='user']
 * @returns {{ id: string, title: string, message: string, by: string, at: string }}
 */
export function addNote(db, taskId, message, by = 'user') {
  if (!taskId) throw new Error('taskId required');
  if (!message) throw new Error('message required');

  const existing = fetchTaskById(db, taskId);
  const now = new Date().toISOString();

  const activityArr = Array.isArray(existing.activity) ? [...existing.activity] : [];
  activityArr.push({ at: now, action: 'note', by, detail: message });

  db.prepare('UPDATE para_tasks SET activity = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify(activityArr), now, taskId);

  return {
    id: taskId,
    title: existing.title,
    message,
    by,
    at: now,
    sourcePath: existing.sourcePath,
  };
}

/**
 * Add a typed activity entry to a task's activity log.
 * Supports agent workflow entry types: context, solution, queued,
 * execution_started, progress, review, failed, paused.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} taskId
 * @param {string} action - Entry type
 * @param {string} [by='orion']
 * @param {object|string|null} [detail=null] - Structured detail object
 * @returns {{ id: string, title: string, action: string, by: string, at: string }}
 */
export function addActivity(db, taskId, action, by = 'orion', detail = null) {
  if (!taskId) throw new Error('taskId required');
  if (!action) throw new Error('action required');

  const existing = fetchTaskById(db, taskId);
  const now = new Date().toISOString();

  const entry = { at: now, action, by };
  if (detail !== null && detail !== undefined) {
    entry.detail = detail;
  }

  const activityArr = Array.isArray(existing.activity) ? [...existing.activity] : [];
  activityArr.push(entry);

  db.prepare('UPDATE para_tasks SET activity = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify(activityArr), now, taskId);

  return {
    id: taskId,
    title: existing.title,
    action,
    by,
    at: now,
    sourcePath: existing.sourcePath,
  };
}

// ---------------------------------------------------------------------------
// Enriched task status (task-status command)
// ---------------------------------------------------------------------------

/**
 * Get enriched task status — the CCW-equivalent of `ccw issue status <id> --json`.
 *
 * Returns the task + extracted context/solution/review/progress from activity,
 * subtasks, and derived pipeline stage.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} taskId
 * @returns {object} Enriched task envelope
 */
export function getTaskStatus(db, taskId) {
  if (!taskId) throw new Error('taskId required');
  const task = fetchTaskById(db, taskId);

  const activity = Array.isArray(task.activity) ? task.activity : [];

  // Extract latest entries by action type
  const latestByAction = (action) => {
    const entries = activity.filter(e => e.action === action);
    return entries.length > 0 ? entries[entries.length - 1] : null;
  };

  const context = latestByAction('context');
  const solution = latestByAction('solution');
  const review = latestByAction('review');
  const progress = activity.filter(e => e.action === 'progress');

  // Fetch subtasks (children via parentId)
  const subtaskRows = db
    .prepare(`SELECT ${TASK_SELECT_COLS} FROM para_tasks WHERE parent_id = ? AND is_archived = 0`)
    .all(taskId);
  const subtasks = subtaskRows.map(mapTaskRow);

  return {
    task,
    context: context?.detail ?? null,
    solution: solution?.detail ?? null,
    progress,
    review: review?.detail ?? null,
    subtasks,
    pipeline_stage: task.status,
    boundSolutionId: task.boundSolutionId ?? null,
  };
}

// ---------------------------------------------------------------------------
// Solution lifecycle operations
// ---------------------------------------------------------------------------

/**
 * Add a solution proposal to a task's activity log.
 * Does NOT change status — solutions are proposals until bound.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} taskId
 * @param {object|string} solutionDetail - Solution description or structured detail
 * @param {string} [by='orion']
 * @returns {{ taskId: string, solutionId: string, title: string, at: string }}
 */
export function addSolution(db, taskId, solutionDetail, by = 'orion') {
  if (!taskId) throw new Error('taskId required');
  if (!solutionDetail) throw new Error('solutionDetail required');

  const existing = fetchTaskById(db, taskId);
  const now = new Date().toISOString();
  const solutionId = generateSolutionId();

  const entry = { at: now, action: 'solution', by, id: solutionId, detail: solutionDetail };

  const activityArr = Array.isArray(existing.activity) ? [...existing.activity] : [];
  activityArr.push(entry);

  db.prepare('UPDATE para_tasks SET activity = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify(activityArr), now, taskId);

  return {
    taskId,
    solutionId,
    title: existing.title,
    at: now,
  };
}

/**
 * List all solutions for a task (activity entries with action === 'solution').
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} taskId
 * @returns {{ taskId: string, solutions: Array, count: number, boundSolutionId: string|null }}
 */
export function listSolutions(db, taskId) {
  if (!taskId) throw new Error('taskId required');

  const task = fetchTaskById(db, taskId);
  const activity = Array.isArray(task.activity) ? task.activity : [];

  const solutions = activity
    .map((entry, idx) => {
      if (entry.action !== 'solution') return null;
      const id = entry.id || `legacy_${idx}`;
      return {
        id,
        at: entry.at,
        by: entry.by,
        detail: entry.detail,
        isBound: id === task.boundSolutionId,
      };
    })
    .filter(Boolean);

  return {
    taskId,
    solutions,
    count: solutions.length,
    boundSolutionId: task.boundSolutionId ?? null,
  };
}

/**
 * Bind a solution to a task — sets bound_solution_id and transitions status to 'queued'.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} taskId
 * @param {string} solutionId
 * @returns {{ taskId: string, solutionId: string, status: string, title: string }}
 */
export function bindSolution(db, taskId, solutionId) {
  if (!taskId) throw new Error('taskId required');
  if (!solutionId) throw new Error('solutionId required');

  const existing = fetchTaskById(db, taskId);
  const activity = Array.isArray(existing.activity) ? [...existing.activity] : [];

  // Verify solutionId exists in activity
  const solutionExists = activity.some(
    e => e.action === 'solution' && e.id === solutionId
  );
  if (!solutionExists) {
    throw new Error(`Solution not found: ${solutionId}`);
  }

  const now = new Date().toISOString();

  // Add bound activity entry
  activity.push({ at: now, action: 'bound', by: 'orion', detail: { solutionId } });

  db.prepare(
    'UPDATE para_tasks SET bound_solution_id = ?, status = ?, activity = ?, updated_at = ? WHERE id = ?'
  ).run(solutionId, 'queued', JSON.stringify(activity), now, taskId);

  return {
    taskId,
    solutionId,
    status: 'queued',
    title: existing.title,
  };
}

/**
 * Get the bound solution for a task.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} taskId
 * @returns {{ taskId: string, solutionId: string|null, solution: object|null, boundAt: string|null }}
 */
export function getTaskSolution(db, taskId) {
  if (!taskId) throw new Error('taskId required');

  const task = fetchTaskById(db, taskId);
  const boundId = task.boundSolutionId;

  if (!boundId) {
    return { taskId, solutionId: null, solution: null, boundAt: null };
  }

  const activity = Array.isArray(task.activity) ? task.activity : [];

  // Find the solution entry
  const solutionEntry = activity.find(
    e => e.action === 'solution' && e.id === boundId
  );

  // Find the bound entry to get the binding timestamp
  const boundEntry = activity.find(
    e => e.action === 'bound' && e.detail?.solutionId === boundId
  );

  return {
    taskId,
    solutionId: boundId,
    solution: solutionEntry?.detail ?? null,
    boundAt: boundEntry?.at ?? null,
  };
}
