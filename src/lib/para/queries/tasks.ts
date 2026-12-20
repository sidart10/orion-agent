/**
 * PARA Task Queries
 * Phase 0: Command Center Task Infrastructure
 *
 * Query helpers for the para_tasks table.
 * Uses raw SQL via tauri-plugin-sql (same pattern as other PARA queries).
 */

import { db } from '@/db';
import type { ParaTask } from '@/db/schema/paraTasks';
import { logger } from '@/lib/logger';
import { localDateString } from '@/lib/calendar-utils';
import {
  getTaskStatusDiagnostics,
  normalizeTaskStatusOnRecord,
  taskDoneStatusSql,
  taskOpenStatusSql,
  taskProjectNotArchivedSql,
  taskStatusSqlEquals,
} from '@/lib/para/task-constants';

// `localDateString` (the ONLY correct way to derive "today" — due_date/do_date
// are local-intent strings; UTC toISOString misclassifies after ~5pm local)
// now lives in the pure calendar-utils module (no db import) so presentational
// components can use it too. Re-exported here for existing consumers.
export { localDateString };

function normalizeTaskRows<T extends { status: unknown }>(rows: T[], source: string): T[] {
  const diagnostics = getTaskStatusDiagnostics(rows.map((row) => row.status));
  if (diagnostics.hasUnknownStatuses) {
    logger.warn(`[PARA] ${source} returned unknown task statuses`, diagnostics.unknownStatuses);
  }

  return rows.map(normalizeTaskStatusOnRecord);
}

/**
 * Get all tasks for a project
 *
 * @param projectId - Project ID (e.g., 'proj_abc123')
 * @returns Array of ParaTask objects
 */
export async function getTasksByProject(projectId: string): Promise<ParaTask[]> {
  try {
    const results = await db.select<ParaTask>(
      `SELECT * FROM para_tasks WHERE project_id = ? ORDER BY
        priority ASC,
        created_at DESC`,
      [projectId],
    );
    return normalizeTaskRows(results, 'getTasksByProject');
  } catch (error) {
    logger.error(`[PARA] Failed to fetch tasks for project ${projectId}:`, error);
    return [];
  }
}

/**
 * Get active tasks for a project (non-archived, done limited to 7 days).
 * Mirrors getActiveTasksWithProjects() filtering but scoped to one project.
 */
export async function getActiveTasksByProject(projectId: string): Promise<ParaTask[]> {
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

  try {
    const results = await db.select<ParaTask>(
      `SELECT * FROM para_tasks
       WHERE project_id = ?
         AND is_archived = 0
         AND (
           ${taskOpenStatusSql('status')}
           OR (${taskDoneStatusSql('status')} AND completed_at >= ?)
         )
       ORDER BY
         priority ASC,
         created_at DESC`,
      [projectId, sevenDaysAgo],
    );
    return normalizeTaskRows(results, 'getActiveTasksByProject');
  } catch (error) {
    logger.error(`[PARA] Failed to fetch active tasks for project ${projectId}:`, error);
    return [];
  }
}

/**
 * Get today's tasks (do_date = today OR due_date = today), capped for dashboard
 *
 * Results are ordered by priority (high first) and limited.
 *
 * @param limit - Maximum number of tasks to return (default 20)
 * @returns Array of ParaTask objects for today
 */
export async function getTodaysTasks(limit = 20): Promise<ParaTask[]> {
  const today = localDateString();

  try {
    const results = await db.select<ParaTask>(
      `SELECT * FROM para_tasks
      WHERE (do_date = ? OR due_date = ?)
        AND is_archived = 0
        AND ${taskOpenStatusSql('status')}
        AND ${taskProjectNotArchivedSql()}
      ORDER BY priority ASC
      LIMIT ?`,
      [today, today, limit],
    );
    return normalizeTaskRows(results, 'getTodaysTasks');
  } catch (error) {
    logger.error("[PARA] Failed to fetch today's tasks:", error);
    return [];
  }
}

/**
 * Get canonical open, non-archived tasks with pagination.
 *
 * @param limit - Maximum number of tasks to return (default 50)
 * @param offset - Number of tasks to skip (default 0)
 * @returns Array of active ParaTask objects
 */
export async function getActiveTasks(limit = 50, offset = 0): Promise<ParaTask[]> {
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

  try {
    const results = await db.select<ParaTask>(
      `SELECT * FROM para_tasks
      WHERE is_archived = 0
        AND (
          ${taskOpenStatusSql('status')}
          OR (${taskDoneStatusSql('status')} AND completed_at >= ?)
        )
        AND ${taskProjectNotArchivedSql()}
      ORDER BY priority ASC
      LIMIT ? OFFSET ?`,
      [sevenDaysAgo, limit, offset],
    );
    return normalizeTaskRows(results, 'getActiveTasks');
  } catch (error) {
    logger.error('[PARA] Failed to fetch active tasks:', error);
    return [];
  }
}

/** Task row with denormalized project name for dashboard display */
export interface ActiveTaskWithProject extends ParaTask {
  projectName: string | null;
}

/**
 * Get all active tasks with project name denormalized.
 * For dashboard display — returns tasks joined with project names.
 *
 * @param limit - Maximum number of tasks to return (default 50)
 * @returns Array of active tasks with projectName field
 */
export async function getActiveTasksWithProjects(limit = 50): Promise<ActiveTaskWithProject[]> {
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

  try {
    const results = await db.select<ActiveTaskWithProject>(
      `SELECT t.*, p.name AS projectName
      FROM para_tasks t
      LEFT JOIN para_projects p ON t.project_id = p.id
      WHERE t.is_archived = 0
        AND (
          ${taskOpenStatusSql('t.status')}
          OR (${taskDoneStatusSql('t.status')} AND t.completed_at >= ?)
        )
        AND ${taskProjectNotArchivedSql('p')}
      ORDER BY t.priority ASC,
              t.due_date ASC,
              t.created_at DESC
      LIMIT ?`,
      [sevenDaysAgo, limit],
    );
    return normalizeTaskRows(results, 'getActiveTasksWithProjects');
  } catch (error) {
    logger.error('[PARA] Failed to fetch active tasks with projects:', error);
    return [];
  }
}

/**
 * The curated "Needs you today" read for the home launchpad.
 *
 * Replaces the former Command Center due-strip query, whose unbounded
 * `due_date <= today` window let 100+day-stale items permanently occupy the
 * visible rows while the headline claimed "N more due today" (counting all
 * overdue history). Honest contract here:
 *   - `tasks`: open tasks due/do TODAY (local date) first, plus at most ONE
 *     recent-overdue row (due within the last 14 days), capped at `maxRows`.
 *   - `total`: open tasks due/do today + recent-overdue (≤14d) — the same
 *     population the rows sample, so the stat sentence can never contradict
 *     the list. Ancient overdue items are excluded by design (reachable from
 *     their project pages, not the calm landing).
 */
export interface NeedsAttention {
  tasks: ActiveTaskWithProject[];
  total: number;
}

const EMPTY_NEEDS_ATTENTION: NeedsAttention = { tasks: [], total: 0 };

export async function getNeedsAttentionTasks(maxRows = 4): Promise<NeedsAttention> {
  const today = localDateString();
  const overdueCutoff = localDateString(new Date(Date.now() - 14 * 24 * 60 * 60 * 1000));

  try {
    const dueToday = await db.select<ActiveTaskWithProject>(
      `SELECT t.*, p.name AS projectName
      FROM para_tasks t
      LEFT JOIN para_projects p ON t.project_id = p.id
      WHERE t.is_archived = 0
        AND ${taskOpenStatusSql('t.status')}
        AND ${taskProjectNotArchivedSql('p')}
        AND (t.due_date = ? OR t.do_date = ?)
      ORDER BY t.priority ASC, t.created_at DESC
      LIMIT ?`,
      [today, today, maxRows],
    );

    const recentOverdue = await db.select<ActiveTaskWithProject>(
      `SELECT t.*, p.name AS projectName
      FROM para_tasks t
      LEFT JOIN para_projects p ON t.project_id = p.id
      WHERE t.is_archived = 0
        AND ${taskOpenStatusSql('t.status')}
        AND ${taskProjectNotArchivedSql('p')}
        AND t.due_date IS NOT NULL AND t.due_date < ? AND t.due_date >= ?
      ORDER BY t.due_date DESC, t.priority ASC
      LIMIT 1`,
      [today, overdueCutoff],
    );

    const [countRow] = await db.select<{ total: number }>(
      `SELECT COUNT(*) AS total
      FROM para_tasks
      WHERE is_archived = 0
        AND ${taskOpenStatusSql('status')}
        AND ${taskProjectNotArchivedSql()}
        AND (
          due_date = ? OR do_date = ?
          OR (due_date IS NOT NULL AND due_date < ? AND due_date >= ?)
        )`,
      [today, today, today, overdueCutoff],
    );

    // Compose: today rows first, then the single overdue row (dedupe — a task
    // with do_date = today and an overdue due_date appears in both queries).
    const normalizedDueToday = normalizeTaskRows(dueToday, 'getNeedsAttentionTasks.today');
    const normalizedRecentOverdue = normalizeTaskRows(
      recentOverdue,
      'getNeedsAttentionTasks.recentOverdue',
    );
    const seen = new Set<string>();
    const tasks: ActiveTaskWithProject[] = [];
    const todaySlots = normalizedRecentOverdue.length > 0 ? maxRows - 1 : maxRows;
    for (const t of normalizedDueToday.slice(0, todaySlots)) {
      if (!seen.has(t.id)) {
        seen.add(t.id);
        tasks.push(t);
      }
    }
    for (const t of normalizedRecentOverdue) {
      if (!seen.has(t.id) && tasks.length < maxRows) {
        seen.add(t.id);
        tasks.push(t);
      }
    }

    return { tasks, total: countRow?.total ?? 0 };
  } catch (error) {
    logger.error('[PARA] Failed to fetch needs-attention tasks:', error);
    return { ...EMPTY_NEEDS_ATTENTION };
  }
}

/** True completion counts for one project (project header + progress). */
export interface ProjectCompletionCounts {
  openCount: number;
  doneCount: number;
}

/**
 * Completion counts that stay monotonic over the project's full history.
 *
 * done = canonical done INCLUDING archived rows. The board's "Clear completed"
 * action archives done tasks, so any formula that excludes archived rows
 * collapses a 90%-complete project to 0% the moment the user tidies up.
 * open = non-archived canonical open statuses (archived open tasks were
 * deliberately removed from the plate and don't belong in the denominator).
 */
export async function getProjectCompletionCounts(
  projectId: string,
): Promise<ProjectCompletionCounts> {
  try {
    const [row] = await db.select<Partial<ProjectCompletionCounts>>(
      `SELECT
        SUM(CASE WHEN ${taskDoneStatusSql('status')} THEN 1 ELSE 0 END) AS doneCount,
        SUM(CASE WHEN ${taskOpenStatusSql('status')} AND is_archived = 0 THEN 1 ELSE 0 END) AS openCount
      FROM para_tasks
      WHERE project_id = ?`,
      [projectId],
    );
    return {
      openCount: row?.openCount ?? 0,
      doneCount: row?.doneCount ?? 0,
    };
  } catch (error) {
    logger.error(`[PARA] Failed to fetch completion counts for ${projectId}:`, error);
    return { openCount: 0, doneCount: 0 };
  }
}

/**
 * Get in-progress tasks for the Command Center "In progress" module.
 *
 * Reuses the getActiveTasksWithProjects join shape (task + denormalized
 * project name) but narrows to the human-actionable running set:
 *   canonical status = 'in_progress' ONLY. Legacy 'executing' rows are
 *   normalized by the shared task-status contract before matching.
 * Ordered most-recently-touched first. Degrades to [] on error.
 *
 * @param limit - Maximum number of tasks to return (default 6)
 * @returns Array of in-progress tasks with projectName field
 */
export async function getInProgressTasks(limit = 6): Promise<ActiveTaskWithProject[]> {
  try {
    const results = await db.select<ActiveTaskWithProject>(
      `SELECT t.*, p.name AS projectName
      FROM para_tasks t
      LEFT JOIN para_projects p ON t.project_id = p.id
      WHERE t.is_archived = 0
        AND ${taskStatusSqlEquals('t.status', 'in_progress')}
        AND ${taskProjectNotArchivedSql('p')}
      ORDER BY t.updated_at DESC
      LIMIT ?`,
      [limit],
    );
    return normalizeTaskRows(results, 'getInProgressTasks');
  } catch (error) {
    logger.error('[PARA] Failed to fetch in-progress tasks:', error);
    return [];
  }
}
