/**
 * Shared Task Display Constants
 *
 * Single source of truth for task status values, priority levels, display styles,
 * and kanban column configuration.
 *
 * Used by TaskCard (Kanban), TaskListView (table), CalendarViews, and all task rendering.
 *
 * Schema alignment: 5-value status enum (matches `src/db/schema/paraTasks.ts`,
 * `para_tasks.status` — `todo | queued | in_progress | done | blocked`, narrowed by
 * migration 0045) + integer priority (1-5). The pre-Multica 7-value vocab was
 * reconciled to these 5 values by F-005 IMPL-003.
 */

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

/** 5-value status enum — canonical source: `src/db/schema/paraTasks.ts` */
export const TASK_STATUSES = ['todo', 'queued', 'in_progress', 'done', 'blocked'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const LEGACY_TASK_STATUS_MAP = {
  registered: 'todo',
  planned: 'todo',
  executing: 'in_progress',
  paused: 'blocked',
  failed: 'blocked',
  completed: 'done',
} as const satisfies Record<string, TaskStatus>;

export type LegacyTaskStatus = keyof typeof LEGACY_TASK_STATUS_MAP;

export const LEGACY_TASK_STATUSES = Object.keys(LEGACY_TASK_STATUS_MAP) as LegacyTaskStatus[];

export const TASK_OPEN_STATUSES = [
  'todo',
  'queued',
  'in_progress',
  'blocked',
] as const satisfies readonly TaskStatus[];

export const TASK_ACTIONABLE_STATUSES = [
  'todo',
  'queued',
  'in_progress',
] as const satisfies readonly TaskStatus[];

export const TASK_DONE_STATUSES = ['done'] as const satisfies readonly TaskStatus[];

const TASK_STATUS_SET = new Set<string>(TASK_STATUSES);
const TASK_OPEN_STATUS_SET = new Set<string>(TASK_OPEN_STATUSES);
const TASK_ACTIONABLE_STATUS_SET = new Set<string>(TASK_ACTIONABLE_STATUSES);
const TASK_DONE_STATUS_SET = new Set<string>(TASK_DONE_STATUSES);

export interface TaskStatusDiagnostics {
  unknownStatuses: Record<string, number>;
  hasUnknownStatuses: boolean;
}

export function isCanonicalTaskStatus(status: unknown): status is TaskStatus {
  return typeof status === 'string' && TASK_STATUS_SET.has(status);
}

/**
 * Legacy -> canonical status map. This mirrors migrations 0034 and 0057 exactly:
 * registered/planned -> todo; executing -> in_progress; paused/failed -> blocked;
 * completed -> done; queued and the other canonical values pass through.
 */
export function normalizeTaskStatus(status: unknown): TaskStatus | null {
  if (typeof status !== 'string') return null;
  if (isCanonicalTaskStatus(status)) return status;
  return LEGACY_TASK_STATUS_MAP[status as LegacyTaskStatus] ?? null;
}

export function normalizeTaskStatusForSchema(status: string): string {
  return normalizeTaskStatus(status) ?? status;
}

export function normalizeTaskStatusOnRecord<T extends { status: unknown }>(task: T): T {
  const normalized = normalizeTaskStatus(task.status);
  return normalized ? ({ ...task, status: normalized } as T) : task;
}

export function isOpenTaskStatus(status: unknown): boolean {
  const normalized = normalizeTaskStatus(status);
  return normalized !== null && TASK_OPEN_STATUS_SET.has(normalized);
}

export function isActionableTaskStatus(status: unknown): boolean {
  const normalized = normalizeTaskStatus(status);
  return normalized !== null && TASK_ACTIONABLE_STATUS_SET.has(normalized);
}

export function isDoneTaskStatus(status: unknown): boolean {
  const normalized = normalizeTaskStatus(status);
  return normalized !== null && TASK_DONE_STATUS_SET.has(normalized);
}

export function getTaskStatusDiagnostics(statuses: Iterable<unknown>): TaskStatusDiagnostics {
  const unknownStatuses: Record<string, number> = {};

  for (const status of statuses) {
    if (typeof status !== 'string') continue;
    if (normalizeTaskStatus(status) !== null) continue;
    unknownStatuses[status] = (unknownStatuses[status] ?? 0) + 1;
  }

  return {
    unknownStatuses,
    hasUnknownStatuses: Object.keys(unknownStatuses).length > 0,
  };
}

function sqlStringList(statuses: readonly string[]): string {
  return statuses.map((status) => `'${status}'`).join(',');
}

export function taskStatusSqlCase(column = 'status'): string {
  return `CASE ${column}
    WHEN 'registered' THEN 'todo'
    WHEN 'planned' THEN 'todo'
    WHEN 'executing' THEN 'in_progress'
    WHEN 'paused' THEN 'blocked'
    WHEN 'failed' THEN 'blocked'
    WHEN 'completed' THEN 'done'
    ELSE ${column}
  END`;
}

export function taskStatusSqlIn(column: string, statuses: readonly TaskStatus[]): string {
  return `${taskStatusSqlCase(column)} IN (${sqlStringList(statuses)})`;
}

export function taskStatusSqlEquals(column: string, status: TaskStatus): string {
  return `${taskStatusSqlCase(column)} = '${status}'`;
}

export function taskOpenStatusSql(column = 'status'): string {
  return taskStatusSqlIn(column, TASK_OPEN_STATUSES);
}

export function taskActionableStatusSql(column = 'status'): string {
  return taskStatusSqlIn(column, TASK_ACTIONABLE_STATUSES);
}

export function taskDoneStatusSql(column = 'status'): string {
  return taskStatusSqlEquals(column, 'done');
}

/**
 * Excludes tasks whose parent project is archived. Archiving a project moves
 * it to cold storage but does not (yet) cascade `is_archived` onto its tasks,
 * so every dashboard read must apply this or archived-project tasks leak into
 * "Needs you today" / "In progress". Projectless tasks stay visible.
 *
 * @param projectAlias - alias of the joined para_projects table, or null when
 *   the query has no join (falls back to a NOT IN subquery on the task table).
 */
export function taskProjectNotArchivedSql(
  projectAlias: string | null = null,
  taskAlias = '',
): string {
  if (projectAlias) {
    return `(${projectAlias}.status IS NULL OR ${projectAlias}.status != 'archived')`;
  }
  const col = taskAlias ? `${taskAlias}.project_id` : 'project_id';
  return `(${col} IS NULL OR ${col} NOT IN (SELECT id FROM para_projects WHERE status = 'archived'))`;
}

// ---------------------------------------------------------------------------
// Priority
// ---------------------------------------------------------------------------

/** Integer priority model (1=highest, 5=lowest) */
export const PRIORITY_LABELS: Record<number, string> = {
  1: '1',
  2: '2',
  3: '3',
  4: '4',
  5: '5',
};

export const PRIORITY_COLORS: Record<number, string> = {
  1: 'orion-error', // P1 = red
  2: 'orion-warning', // P2 = amber
  3: 'orion-gold', // P3 = gold (default)
  4: 'orion-info', // P4 = blue
  5: 'orion-fg-muted', // P5 = muted
};

/** Priority dot colors (Orion token classes) — keyed by integer priority */
export const PRIORITY_DOT_COLOR: Record<number, string> = {
  1: 'bg-orion-error',
  2: 'bg-orion-warning',
  3: 'bg-orion-gold',
  4: 'bg-orion-info',
  5: 'bg-orion-fg-muted',
};

/** Priority border colors (for calendar chip left-border) — keyed by integer priority */
export const PRIORITY_BORDER: Record<number, string> = {
  1: 'border-l-orion-error',
  2: 'border-l-orion-warning',
  3: 'border-l-orion-gold',
  4: 'border-l-orion-info',
  5: 'border-l-orion-fg-muted',
};

// ---------------------------------------------------------------------------
// Status Display Styles
// ---------------------------------------------------------------------------

/** STATUS_STYLES for the 5 statuses — bg, text, dot, and label */
export const STATUS_STYLES: Record<
  TaskStatus,
  { bg: string; text: string; dot: string; label: string }
> = {
  todo: {
    bg: 'bg-orion-fg-muted/20',
    text: 'text-orion-fg-muted',
    dot: 'bg-orion-fg-muted',
    label: 'Todo',
  },
  queued: {
    bg: 'bg-orion-info/20',
    text: 'text-orion-info',
    dot: 'bg-orion-info',
    label: 'Queued',
  },
  in_progress: {
    bg: 'bg-orion-gold/20',
    text: 'text-orion-gold',
    dot: 'bg-orion-gold',
    label: 'In Progress',
  },
  done: {
    bg: 'bg-orion-success/20',
    text: 'text-orion-success',
    dot: 'bg-orion-success',
    label: 'Done',
  },
  blocked: {
    bg: 'bg-orion-error/20',
    text: 'text-orion-error',
    dot: 'bg-orion-error',
    label: 'Blocked',
  },
};

// ---------------------------------------------------------------------------
// Kanban Column Grouping
// ---------------------------------------------------------------------------

/** 5 visual columns — 1:1 with the 5 statuses */
export const KANBAN_COLUMNS = [
  { id: 'todo', label: 'Todo', statuses: ['todo'] as TaskStatus[] },
  { id: 'queued', label: 'Queued', statuses: ['queued'] as TaskStatus[] },
  { id: 'in_progress', label: 'In Progress', statuses: ['in_progress'] as TaskStatus[] },
  { id: 'done', label: 'Done', statuses: ['done'] as TaskStatus[] },
  { id: 'blocked', label: 'Blocked', statuses: ['blocked'] as TaskStatus[] },
] as const;

export type KanbanColumnId = (typeof KANBAN_COLUMNS)[number]['id'];

// ---------------------------------------------------------------------------
// Status Group Order
// ---------------------------------------------------------------------------

/** STATUS_GROUP_ORDER for sort priority (lower = first) */
export const STATUS_GROUP_ORDER: Record<TaskStatus, number> = {
  in_progress: 0,
  todo: 1,
  queued: 2,
  blocked: 3,
  done: 4,
};
