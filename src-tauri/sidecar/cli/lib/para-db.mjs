/**
 * PARA Database Queries
 *
 * Direct SQLite read queries for PARA entities, tasks, and inbox items.
 * Replicates the query logic from Rust para_invoke.rs and task_invoke.rs.
 *
 * All functions accept a DatabaseSync instance as the first argument
 * (dependency injection for testability — production code passes openDb()).
 */

import { readdirSync, lstatSync } from 'fs';
import { join, extname } from 'path';

// ---------------------------------------------------------------------------
// Entity type → table mapping
// ---------------------------------------------------------------------------

const ENTITY_TABLES = {
  project: 'para_projects',
  area: 'para_areas',
  resource: 'para_resources',
};

// ---------------------------------------------------------------------------
// Column definitions per entity type (matches Rust select_cols_for_type)
// ---------------------------------------------------------------------------

const ENTITY_COLUMNS = {
  project:
    'id, name, status, path, description, metadata, created_at, updated_at, ' +
    'kind, priority, deadline, area_id, owner, goal, start_date, estimated_completion, ' +
    'progress, tags, heartbeat_cadence',
  area:
    'id, name, status, path, description, metadata, created_at, updated_at, ' +
    'review_cadence, heartbeat_cadence, tags, responsibility, goals',
  resource:
    'id, name, status, path, description, metadata, created_at, updated_at, ' +
    'category, tags, type, source_url',
};

// ---------------------------------------------------------------------------
// Row → camelCase object mappers (matches Rust json! output)
// ---------------------------------------------------------------------------

function mapEntityRow(row, entityType) {
  const base = {
    id: row.id,
    name: row.name,
    status: row.status,
    path: row.path,
    description: row.description,
    metadata: row.metadata,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };

  if (entityType === 'project') {
    return {
      ...base,
      kind: row.kind ?? null,
      priority: row.priority,
      deadline: row.deadline,
      areaId: row.area_id,
      owner: row.owner,
      goal: row.goal,
      startDate: row.start_date,
      estimatedCompletion: row.estimated_completion,
      progress: row.progress,
      tags: row.tags,
      heartbeatCadence: row.heartbeat_cadence,
    };
  }

  if (entityType === 'area') {
    return {
      ...base,
      reviewCadence: row.review_cadence,
      heartbeatCadence: row.heartbeat_cadence,
      tags: row.tags,
      responsibility: row.responsibility,
      goals: row.goals,
    };
  }

  // resource
  return {
    ...base,
    category: row.category,
    tags: row.tags,
    resourceType: row.type,
    sourceUrl: row.source_url,
  };
}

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
    status: normalizeTaskStatus(row.status) ?? row.status,
    priority: PRIORITY_INT_TO_LABEL[row.priority] ?? row.priority,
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
  };
}

function mapInboxRow(row) {
  return {
    id: row.id,
    type: row.type,
    source: row.source,
    priorityScore: row.priority_score,
    processed: row.processed === 1,
    path: row.path,
    metadata: row.metadata,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// ---------------------------------------------------------------------------
// Sort clause builders (matches Rust task_invoke.rs)
// ---------------------------------------------------------------------------

const TASK_ORDER_CLAUSES = {
  sort_order: 'ORDER BY COALESCE(sort_order, 999999), created_at DESC',
  due_date: "ORDER BY COALESCE(due_date, '9999-99-99'), created_at DESC",
  seq: 'ORDER BY COALESCE(seq, 999999) DESC',
  priority: 'ORDER BY priority ASC, created_at DESC',
};

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export const VALID_STATUSES = ['todo', 'queued', 'in_progress', 'done', 'blocked'];
export const VALID_PRIORITIES = [1, 2, 3, 4, 5];

const LEGACY_TASK_STATUS_MAP = {
  registered: 'todo',
  planned: 'todo',
  executing: 'in_progress',
  paused: 'blocked',
  failed: 'blocked',
  completed: 'done',
};

const TASK_STATUS_SQL_CASE = `CASE status
  WHEN 'registered' THEN 'todo'
  WHEN 'planned' THEN 'todo'
  WHEN 'executing' THEN 'in_progress'
  WHEN 'paused' THEN 'blocked'
  WHEN 'failed' THEN 'blocked'
  WHEN 'completed' THEN 'done'
  ELSE status
END`;

const TASK_OPEN_STATUS_SQL = `${TASK_STATUS_SQL_CASE} IN ('todo','queued','in_progress','blocked')`;

function normalizeTaskStatus(status) {
  if (typeof status !== 'string') return null;
  if (VALID_STATUSES.includes(status)) return status;
  return LEGACY_TASK_STATUS_MAP[status] ?? null;
}

function localDateString(now = new Date()) {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Map integer priority to human-readable label for CLI output */
const PRIORITY_INT_TO_LABEL = { 1: 'urgent', 2: 'high', 3: 'medium', 4: 'low', 5: 'lowest' };

/** Map string slug to integer priority for CLI input (reverse of above) */
export const PRIORITY_LABEL_TO_INT = { urgent: 1, high: 2, medium: 3, low: 4, lowest: 5 };

/**
 * Resolve a priority value to integer.
 * Accepts: integer (1-5), numeric string ('3'), or slug ('high').
 * Returns the integer, or throws if invalid.
 */
export function resolvePriority(value) {
  if (value == null) return undefined;
  if (typeof value === 'number') {
    if (!VALID_PRIORITIES.includes(value)) {
      throw new Error(`Invalid priority '${value}'. Must be integer 1-5 or slug (urgent/high/medium/low/lowest).`);
    }
    return value;
  }
  const str = String(value).toLowerCase().trim();
  // Try slug first
  if (str in PRIORITY_LABEL_TO_INT) return PRIORITY_LABEL_TO_INT[str];
  // Try numeric string
  const num = parseInt(str, 10);
  if (!isNaN(num) && VALID_PRIORITIES.includes(num)) return num;
  throw new Error(`Invalid priority '${value}'. Must be integer 1-5 or slug (urgent/high/medium/low/lowest).`);
}

// ---------------------------------------------------------------------------
// Task columns (27 columns, matches Rust TASK_SELECT_COLS)
// ---------------------------------------------------------------------------

const TASK_SELECT_COLS =
  'id, title, status, priority, due_date, do_date, assignee, blocked_by, ' +
  'project_id, area_id, parent_id, url, notes, tags, is_archived, source_path, ' +
  'created_at, updated_at, completed_at, seq, created_by, completed_by, ' +
  'estimate_minutes, recurrence, sort_order, activity, session_id';

// ---------------------------------------------------------------------------
// Public query functions
// ---------------------------------------------------------------------------

/**
 * List PARA entities (projects, areas, or resources).
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ type: string, status?: string, limit?: number }} opts
 * @returns {{ entities: object[], count: number, type: string }}
 */
export function listEntities(db, opts) {
  const entityType = opts.type;
  const table = ENTITY_TABLES[entityType];
  if (!table) {
    let hint = '';
    if (entityType === 'inbox') {
      hint = `\n\nHint: Use 'orion para list-inbox' to view inbox items.`;
    } else if (entityType === 'archive') {
      hint = `\n\nHint: Use 'orion para list-entities --type project --status archived' to view archived entities.`;
    }
    throw new Error(
      `Invalid entity type: '${entityType}'. Expected project, area, or resource.${hint}`
    );
  }

  const limit = Math.min(opts.limit ?? 50, 200);
  const cols = ENTITY_COLUMNS[entityType];
  const params = [];

  let sql = `SELECT ${cols} FROM ${table} `;

  if (opts.status) {
    sql += 'WHERE status = ? ';
    params.push(opts.status);
  }

  sql += 'ORDER BY updated_at DESC LIMIT ?';
  params.push(limit);

  const rows = db.prepare(sql).all(...params);
  const entities = rows.map((r) => mapEntityRow(r, entityType));

  return { entities, count: entities.length, type: entityType };
}

/**
 * List PARA tasks (non-archived by default, with optional filters).
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{
 *   projectId?: string,
 *   areaId?: string,
 *   status?: string,
 *   priority?: string,
 *   assignee?: string,
 *   todayOnly?: boolean,
 *   todayDate?: string,
 *   overdueOnly?: boolean,
 *   includeCounts?: boolean,
 *   sortBy?: string,
 *   limit?: number,
 *   offset?: number,
 * }} opts
 * @returns {{ tasks: object[] }}
 */
export function listTasks(db, opts) {
  const limit = Math.min(opts.limit ?? 30, 100);
  const offset = opts.offset ?? 0;

  const normalizedStatus = opts.status ? normalizeTaskStatus(opts.status) : null;

  // Validate enum fields. Legacy statuses are accepted for read compatibility
  // but are evaluated through the canonical SQL predicate.
  if (opts.status && !normalizedStatus) {
    throw new Error(
      `Invalid status: '${opts.status}'. Expected one of: ${VALID_STATUSES.join(', ')}`
    );
  }
  if (opts.priority != null) {
    resolvePriority(opts.priority); // throws if invalid
  }

  const conditions = ['is_archived = 0'];
  const params = [];

  // Archiving a project does not cascade is_archived onto its tasks, so
  // unscoped listings must exclude archived-project tasks or they leak into
  // "what's open" answers (mirrors taskProjectNotArchivedSql on the frontend).
  // Explicit projectId reads stay unfiltered — asking for an archived
  // project's tasks by id/slug is a deliberate act.
  if (!opts.projectId) {
    conditions.push(
      `(project_id IS NULL OR project_id NOT IN (SELECT id FROM para_projects WHERE status = 'archived'))`
    );
  }

  if (opts.projectId) {
    // Resolve slug → internal ID if needed (e.g. 'getting-started' → 'proj_getting_started')
    let resolvedProjectId = opts.projectId;
    if (!opts.projectId.startsWith('proj_')) {
      // Match by slug in path. Since mig 0054 path is the bundle DIR
      // (`…/<slug>`); legacy rows may still end in `…/<slug>/_meta.yaml` — the
      // two LIKE patterns below cover both shapes.
      const row = db.prepare(
        `SELECT id FROM para_projects WHERE path LIKE ? OR path LIKE ? LIMIT 1`
      ).get(`%/${opts.projectId}/_meta.yaml`, `%/${opts.projectId}`);
      if (row) resolvedProjectId = row.id;
      // If no match found, use the original value (will just return empty results)
    }
    conditions.push('project_id = ?');
    params.push(resolvedProjectId);
  }
  if (opts.areaId) {
    let resolvedAreaId = opts.areaId;
    if (!opts.areaId.startsWith('area_')) {
      const row = db.prepare(
        `SELECT id FROM para_areas WHERE path LIKE ? OR path LIKE ? LIMIT 1`
      ).get(`%/${opts.areaId}/_meta.yaml`, `%/${opts.areaId}`);
      if (row) resolvedAreaId = row.id;
    }
    conditions.push('area_id = ?');
    params.push(resolvedAreaId);
  }
  if (opts.status) {
    conditions.push(`${TASK_STATUS_SQL_CASE} = ?`);
    params.push(normalizedStatus);
  }
  if (opts.priority) {
    conditions.push('priority = ?');
    params.push(resolvePriority(opts.priority));
  }
  if (opts.assignee) {
    conditions.push('assignee = ?');
    params.push(opts.assignee);
  }

  if (opts.todayOnly) {
    if (!opts.todayDate) {
      throw new Error(
        'todayOnly requires todayDate (YYYY-MM-DD) to be provided'
      );
    }
    conditions.push(`${TASK_OPEN_STATUS_SQL} AND (do_date = ? OR due_date = ?)`);
    params.push(opts.todayDate);
    params.push(opts.todayDate);
  }
  if (opts.overdueOnly) {
    conditions.push(`${TASK_OPEN_STATUS_SQL} AND due_date < ?`);
    params.push(opts.todayDate ?? localDateString());
  }

  const whereSql = `WHERE ${conditions.join(' AND ')}`;
  const count = db.prepare(`SELECT COUNT(*) as count FROM para_tasks ${whereSql}`).get(...params).count;

  // Sort clause
  const sortBy = opts.sortBy ?? 'priority';
  const orderClause = TASK_ORDER_CLAUSES[sortBy] ?? TASK_ORDER_CLAUSES.priority;
  let sql = `SELECT ${TASK_SELECT_COLS} FROM para_tasks ${whereSql} ${orderClause}`;

  sql += ' LIMIT ? OFFSET ?';
  const rowParams = [...params, limit, offset];

  const rows = db.prepare(sql).all(...rowParams);
  const tasks = rows.map(mapTaskRow);

  if (opts.includeCounts) {
    const statusRows = db.prepare(
      `SELECT ${TASK_STATUS_SQL_CASE} as status, COUNT(*) as count
       FROM para_tasks ${whereSql}
       GROUP BY ${TASK_STATUS_SQL_CASE}`
    ).all(...params);
    const statusCounts = {};
    for (const row of statusRows) {
      statusCounts[row.status] = row.count;
    }

    const aggregate = db.prepare(
      `SELECT
         SUM(CASE WHEN ${TASK_OPEN_STATUS_SQL} THEN 1 ELSE 0 END) as openCount,
         SUM(CASE WHEN ${TASK_OPEN_STATUS_SQL} AND due_date < ? THEN 1 ELSE 0 END) as overdueCount
       FROM para_tasks ${whereSql}`
    ).get(...params, opts.todayDate ?? localDateString());

    return {
      tasks,
      count,
      statusCounts,
      openCount: aggregate.openCount ?? 0,
      overdueCount: aggregate.overdueCount ?? 0,
    };
  }

  return { tasks, count };
}

/**
 * List inbox items with optional filters.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ processed?: boolean, type?: string, limit?: number }} opts
 * @returns {{ items: object[], count: number }}
 */
export function listInbox(db, opts) {
  const limit = Math.min(opts.limit ?? 20, 100);
  const params = [];
  const conditions = [];

  if (opts.processed !== undefined) {
    conditions.push('processed = ?');
    params.push(opts.processed ? 1 : 0);
  }
  if (opts.type) {
    conditions.push('type = ?');
    params.push(opts.type);
  }

  let sql =
    'SELECT id, type, source, priority_score, processed, path, metadata, created_at, updated_at FROM para_inbox_items ';

  if (conditions.length > 0) {
    sql += 'WHERE ' + conditions.join(' AND ') + ' ';
  }

  sql += 'ORDER BY created_at DESC LIMIT ?';
  params.push(limit);

  const rows = db.prepare(sql).all(...params);
  const items = rows.map(mapInboxRow);

  return { items, count: items.length };
}

// ---------------------------------------------------------------------------
// Contacts (para_contacts) — used by the contact-maintenance skill for dedup
// ---------------------------------------------------------------------------

/**
 * List contact cards from para_contacts (the index written by capture-contact).
 * The table is created lazily by capture-contact, so a vault that has never
 * captured a contact has no table — that is "no contacts yet", not an error.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ limit?: number }} [opts]
 * @returns {{ contacts: object[], count: number }}
 */
export function listContacts(db, opts = {}) {
  const limit = Math.min(opts.limit ?? 200, 1000);
  try {
    const rows = db
      .prepare(
        `SELECT id, name, type, email, relationship, path, metadata, created_at, updated_at
         FROM para_contacts ORDER BY name ASC LIMIT ?`,
      )
      .all(limit);
    return { contacts: rows, count: rows.length };
  } catch (err) {
    if (/no such table/i.test(String(err?.message ?? ''))) {
      return { contacts: [], count: 0 };
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Inbox filesystem scanner
// ---------------------------------------------------------------------------

const INBOX_SKIP = new Set(['_queue.yaml', '_meta.yaml', 'tasks.yaml', '.DS_Store']);

/**
 * Scan the Inbox directory and return synthetic inbox item records
 * for files not tracked in the database.
 *
 * @param {string} vaultRoot - Path to the vault root (contains Inbox/)
 * @returns {Array<object>} Array of inbox item records with shape matching mapInboxRow output
 *
 * NOTE: Uses synchronous fs calls (lstatSync). Suitable for CLI use, not hot-path sidecar use.
 * lstatSync is used instead of statSync to avoid following symlinks outside the vault.
 */
export function scanInboxFilesystem(vaultRoot) {
  if (!vaultRoot) return [];
  const inboxDir = join(vaultRoot, 'Inbox');
  const items = [];

  let entries;
  try {
    entries = readdirSync(inboxDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const now = new Date().toISOString();

  for (const entry of entries) {
    if (entry.isDirectory()) continue;
    if (entry.name.startsWith('.')) continue;
    if (INBOX_SKIP.has(entry.name)) continue;

    const filePath = join(inboxDir, entry.name);
    const ext = extname(entry.name).slice(1).toLowerCase();

    let type = 'capture';
    if (['md', 'txt'].includes(ext)) type = 'note';
    if (['yaml', 'yml', 'json'].includes(ext)) type = 'reference';

    let mtime = null;
    let size = null;
    try {
      const st = lstatSync(filePath);
      mtime = st.mtime.toISOString();
      size = st.size;
    } catch { /* skip */ }

    items.push({
      id: `inbox_fs_${entry.name}`,
      type,
      source: 'filesystem',
      priorityScore: null,
      processed: false,
      path: filePath,
      metadata: JSON.stringify({ title: entry.name, size }),
      createdAt: mtime || now,
      updatedAt: mtime || now,
      fileName: entry.name,
      fileSize: size,
    });
  }

  return items;
}
