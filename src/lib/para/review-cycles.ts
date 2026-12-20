/**
 * Review Cycle Logic
 * Phase 3.4: Reusable review cycle utilities for /para-review skill
 *
 * Provides utilities for calculating review scopes, data sources,
 * area health metrics, stuck items detection, and archive candidates.
 */

import type { AreaMeta } from '@/lib/para/schemas/area';
import type { Task } from '@/lib/para/schemas/task';
import type { ProjectMeta } from '@/lib/para/schemas/project';

// =============================================================================
// Types
// =============================================================================

/**
 * Review cycle frequency
 */
export type ReviewCycle = 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'annual';

/**
 * Date range for a review cycle
 */
export interface ReviewScope {
  /** Start date (ISO 8601) */
  start: string;
  /** End date (ISO 8601) */
  end: string;
  /** Cycle type */
  cycle: ReviewCycle;
}

/**
 * Data sources available for review
 */
export type DataSource = 'inbox' | 'tasks' | 'projects' | 'areas' | 'goals' | 'life_priorities';

/**
 * Area health metrics
 */
export interface AreaHealth {
  /** Area ID */
  areaId: string;
  /** Area name (optional) */
  areaName?: string;
  /** Overall health score (0-100) */
  score: number;
  /** Score breakdown by category */
  breakdown: {
    /** Task completion rate score */
    taskCompletion: number;
    /** Activity recency score */
    activityRecency: number;
    /** Responsibility tracking score */
    responsibilityTracking: number;
  };
  /** Whether area is considered neglected (score < 30) */
  isNeglected: boolean;
}

/**
 * Item that is stuck (no updates in N days)
 */
export interface StuckItem {
  /** Item ID */
  id: string;
  /** Item title */
  title: string;
  /** Item type */
  type: 'task' | 'project';
  /** Current status */
  status: string;
  /** Last update timestamp (ISO 8601) */
  updatedAt: string;
  /** Number of days since last update */
  daysSinceUpdate: number;
}

/**
 * Candidates for archiving
 */
export interface ArchiveCandidates {
  /** Completed/cancelled projects */
  projects: Array<{ id: string; name: string; status: string; completedAt?: string }>;
  /** Dormant areas */
  areas: Array<{ id: string; name: string; status: string }>;
  /** Inactive resources */
  resources: Array<{ id: string; name: string; lastAccessed?: string }>;
}

/**
 * Item with upcoming deadline
 */
export interface DeadlineItem {
  /** Item ID */
  id: string;
  /** Item title */
  title: string;
  /** Item type */
  type: 'task' | 'project';
  /** Deadline date (ISO 8601 or YYYY-MM-DD) */
  deadline: string;
  /** Current status */
  status: string;
  /** Days until deadline (negative if overdue) */
  daysUntil: number;
}

// =============================================================================
// Resource interface for archive candidates
// =============================================================================

interface ResourceItem {
  id: string;
  name: string;
  lastAccessed?: string;
}

// =============================================================================
// Helper Functions
// =============================================================================

/**
 * Calculate the number of days between two dates
 * @param start - Start date (ISO 8601)
 * @param end - End date (ISO 8601)
 * @returns Number of days (can be negative if start > end)
 */
function daysBetween(start: string, end: string): number {
  const startDate = new Date(start);
  const endDate = new Date(end);
  return Math.floor((endDate.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24));
}

// =============================================================================
// Data Source Mapping
// =============================================================================

const DATA_SOURCES_BY_CYCLE: Record<ReviewCycle, DataSource[]> = {
  daily: ['inbox', 'tasks'],
  weekly: ['inbox', 'tasks', 'projects'],
  monthly: ['inbox', 'tasks', 'projects', 'areas', 'goals'],
  quarterly: ['inbox', 'tasks', 'projects', 'areas', 'goals', 'life_priorities'],
  annual: ['inbox', 'tasks', 'projects', 'areas', 'goals', 'life_priorities'],
};

// =============================================================================
// Functions
// =============================================================================

/**
 * Get the date range for a review cycle
 *
 * @param cycle - Review cycle type
 * @param options - Optional configuration
 * @returns Review scope with start/end dates
 */
export function getReviewScope(
  cycle: ReviewCycle,
  options?: { referenceDate?: string }
): ReviewScope {
  const end = options?.referenceDate ? new Date(options.referenceDate) : new Date();
  const endStr = end.toISOString();

  let startDate: Date;
  switch (cycle) {
    case 'daily':
      startDate = new Date(end);
      startDate.setHours(0, 0, 0, 0);
      break;
    case 'weekly':
      startDate = new Date(end);
      startDate.setDate(startDate.getDate() - 7);
      break;
    case 'monthly':
      startDate = new Date(end);
      startDate.setMonth(startDate.getMonth() - 1);
      break;
    case 'quarterly':
      startDate = new Date(end);
      startDate.setMonth(startDate.getMonth() - 3);
      break;
    case 'annual':
      startDate = new Date(end);
      startDate.setFullYear(startDate.getFullYear() - 1);
      break;
  }

  return {
    start: startDate.toISOString(),
    end: endStr,
    cycle,
  };
}

/**
 * Get the data sources to review for a given cycle
 *
 * @param cycle - Review cycle type
 * @returns Array of data sources to review
 */
export function getReviewDataSources(cycle: ReviewCycle): DataSource[] {
  return DATA_SOURCES_BY_CYCLE[cycle];
}

/**
 * Calculate health metrics for an area
 *
 * @param area - Area metadata
 * @param tasks - Tasks associated with the area
 * @returns Area health metrics
 */
export function calculateAreaHealth(area: AreaMeta, tasks: Task[]): AreaHealth {
  const now = new Date().toISOString();

  // Filter tasks related to this area
  const areaTasks = tasks.filter((t) => t.area_id === area.id);

  // Task completion rate (weight: 40%)
  const completedTasks = areaTasks.filter((t) => t.status === 'done');
  const taskCompletion =
    areaTasks.length > 0 ? (completedTasks.length / areaTasks.length) * 100 : 50; // Neutral if no tasks

  // Activity recency (weight: 30%)
  const daysSinceUpdate = daysBetween(area.updated_at, now);
  const activityRecency = Math.max(0, 100 - daysSinceUpdate * 2); // Loses 2 points per day

  // Responsibility tracking (weight: 30%)
  // Empty array = 30 (low), undefined = 50 (neutral), has items = 70 (good)
  const responsibilityTracking =
    area.responsibilities === undefined ? 50 : area.responsibilities.length > 0 ? 70 : 30;

  const score = Math.round(
    taskCompletion * 0.4 + activityRecency * 0.3 + responsibilityTracking * 0.3
  );

  const clampedScore = Math.min(100, Math.max(0, score));

  return {
    areaId: area.id,
    areaName: area.name,
    score: clampedScore,
    breakdown: {
      taskCompletion: Math.round(taskCompletion),
      activityRecency: Math.round(activityRecency),
      responsibilityTracking: Math.round(responsibilityTracking),
    },
    isNeglected: clampedScore < 30,
  };
}

/**
 * Get items that are stuck (no updates in N days)
 *
 * @param items - Tasks to check
 * @param options - Optional configuration
 * @returns Array of stuck items
 */
export function getStuckItems(
  items: Array<Task | { id: string; title: string; status: string; updated_at: string }>,
  options?: { days?: number }
): StuckItem[] {
  const threshold = options?.days ?? 7;
  const now = new Date().toISOString();

  // Canonical non-done statuses that represent active work (can get stuck).
  // Post-migration-0057 the legacy values (registered/planned/executing/paused)
  // no longer exist — this MUST be the canonical non-done set or stuck
  // todo/in_progress/blocked tasks silently vanish from PARA review (VF-001).
  const activeStatuses = ['todo', 'queued', 'in_progress', 'blocked'];

  return items
    .filter((item) => {
      if (!activeStatuses.includes(item.status)) return false;
      if (!item.updated_at) return false;
      const daysSince = daysBetween(item.updated_at, now);
      return daysSince >= threshold;
    })
    .map((item) => ({
      id: item.id,
      title: item.title,
      type: 'task' as const,
      status: item.status,
      updatedAt: item.updated_at ?? now,
      daysSinceUpdate: daysBetween(item.updated_at ?? now, now),
    }))
    .sort((a, b) => b.daysSinceUpdate - a.daysSinceUpdate);
}

/**
 * Get candidates for archiving
 *
 * @param options - Optional configuration
 * @param data - Data to analyze
 * @returns Archive candidates by category
 */
export function getArchiveCandidates(
  options?: { completedDaysAgo?: number; resourceInactiveDays?: number },
  data?: {
    projects?: ProjectMeta[];
    areas?: AreaMeta[];
    resources?: ResourceItem[];
  }
): ArchiveCandidates {
  const completedThreshold = options?.completedDaysAgo ?? 30;
  const resourceThreshold = options?.resourceInactiveDays ?? 90;
  const now = new Date().toISOString();

  const projects = (data?.projects ?? [])
    .filter((p) => {
      if (p.status === 'cancelled') return true;
      if (p.status === 'completed') {
        // Use updated_at as completion time proxy
        return daysBetween(p.updated_at, now) >= completedThreshold;
      }
      return false;
    })
    .map((p) => ({
      id: p.id,
      name: p.name,
      status: p.status,
      completedAt: p.status === 'completed' ? p.updated_at : undefined,
    }));

  const areas = (data?.areas ?? [])
    .filter((a) => a.status === 'dormant')
    .map((a) => ({ id: a.id, name: a.name, status: a.status }));

  const resources = (data?.resources ?? [])
    .filter((r) => {
      if (!r.lastAccessed) return true; // Never accessed = candidate
      return daysBetween(r.lastAccessed, now) >= resourceThreshold;
    })
    .map((r) => ({
      id: r.id,
      name: r.name,
      lastAccessed: r.lastAccessed,
    }));

  return { projects, areas, resources };
}

/**
 * Get items with upcoming deadlines
 *
 * @param options - Optional configuration
 * @param data - Data to analyze
 * @returns Array of deadline items
 */
export function getUpcomingDeadlines(
  options?: { days?: number; includeOverdue?: boolean },
  data?: {
    tasks?: Task[];
    projects?: ProjectMeta[];
  }
): DeadlineItem[] {
  const threshold = options?.days ?? 14;
  const includeOverdue = options?.includeOverdue ?? false;
  const now = new Date();
  const nowStr = now.toISOString();

  const items: DeadlineItem[] = [];

  // Process tasks
  for (const task of data?.tasks ?? []) {
    // Canonical: 'done' is the only terminal state — 'blocked' (the old
    // 'failed'/'paused') is still active and keeps its deadline reminders.
    if (!task.due_date || task.status === 'done') continue;

    const daysUntil = daysBetween(nowStr.slice(0, 10), task.due_date);

    if (includeOverdue) {
      if (daysUntil <= threshold) {
        items.push({
          id: task.id,
          title: task.title,
          type: 'task',
          deadline: task.due_date,
          status: task.status,
          daysUntil,
        });
      }
    } else {
      if (daysUntil >= 0 && daysUntil <= threshold) {
        items.push({
          id: task.id,
          title: task.title,
          type: 'task',
          deadline: task.due_date,
          status: task.status,
          daysUntil,
        });
      }
    }
  }

  // Process projects
  for (const project of data?.projects ?? []) {
    if (!project.deadline || project.status === 'completed' || project.status === 'cancelled')
      continue;

    const deadlineDate = project.deadline.slice(0, 10);
    const daysUntil = daysBetween(nowStr.slice(0, 10), deadlineDate);

    if (includeOverdue) {
      if (daysUntil <= threshold) {
        items.push({
          id: project.id,
          title: project.name,
          type: 'project',
          deadline: project.deadline,
          status: project.status,
          daysUntil,
        });
      }
    } else {
      if (daysUntil >= 0 && daysUntil <= threshold) {
        items.push({
          id: project.id,
          title: project.name,
          type: 'project',
          deadline: project.deadline,
          status: project.status,
          daysUntil,
        });
      }
    }
  }

  // Sort by deadline ascending
  return items.sort((a, b) => a.deadline.localeCompare(b.deadline));
}

/**
 * Get overdue tasks
 *
 * @param data - Data to analyze
 * @returns Array of overdue deadline items
 */
export function getOverdueTasks(data?: { tasks?: Task[] }): DeadlineItem[] {
  const now = new Date();
  const nowStr = now.toISOString();

  return (data?.tasks ?? [])
    .filter((task) => {
      if (!task.due_date || task.status === 'done') return false;
      return new Date(task.due_date) < now;
    })
    .map((task) => ({
      id: task.id,
      title: task.title,
      type: 'task' as const,
      deadline: task.due_date!,
      status: task.status,
      daysUntil: daysBetween(nowStr.slice(0, 10), task.due_date!), // Will be negative
    }))
    .sort((a, b) => a.deadline.localeCompare(b.deadline)); // Oldest first
}
