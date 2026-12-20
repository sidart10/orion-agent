/**
 * useProjectTasks — Project-scoped task data hook
 *
 * Fetches and groups tasks for a single project. Refreshes on
 * para-entity-synced (CustomEvent) and orion://task/changed (Tauri event).
 * No polling — event-driven only (user is focused on one project).
 */

'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { listen } from '@tauri-apps/api/event';
import { getActiveTasksByProject, getProjectCompletionCounts } from '@/lib/para/queries/tasks';
import type { ParaTask } from '@/db/schema/paraTasks';
import type { ActiveTaskWithProject } from '@/lib/para/queries/tasks';
import {
  TASK_STATUSES,
  STATUS_STYLES,
  getTaskStatusDiagnostics,
  normalizeTaskStatus,
  type TaskStatus,
} from '@/lib/para/task-constants';
import { logger } from '@/lib/logger';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface TaskGroup {
  id: TaskStatus;
  label: string;
  dotColor: string;
  badgeBg: string;
  badgeText: string;
  tasks: ActiveTaskWithProject[];
}

export interface UseProjectTasksReturn {
  taskGroups: TaskGroup[];
  totalCount: number;
  doneCount: number;
  /**
   * The ONE "open" number (TASK-002 unification): status != 'done' AND
   * is_archived = 0. All three surfaces (Home list count, right rail, header)
   * consume THIS, so they can never show three different numbers.
   */
  openCount: number;
  /**
   * Computed completion % (TASK-003): round(doneCount / totalCount * 100), 0
   * when the project has no tasks. The Settings progress control surfaces this
   * as the "Auto" suggestion beside the manual override.
   */
  progressPct: number;
  isLoading: boolean;
  refresh: () => Promise<void>;
}

// ---------------------------------------------------------------------------
// Debounce
// ---------------------------------------------------------------------------

const SYNC_DEBOUNCE_MS = 300;

function normalizeProjectTaskRows(rows: ParaTask[]): ParaTask[] {
  const diagnostics = getTaskStatusDiagnostics(rows.map((row) => row.status));
  if (diagnostics.hasUnknownStatuses) {
    logger.warn(
      '[useProjectTasks] Unknown task statuses normalized to todo for project board visibility',
      diagnostics.unknownStatuses,
    );
  }

  return rows.map((task) => ({
    ...task,
    status: normalizeTaskStatus(task.status) ?? 'todo',
  }));
}

function debounce<T extends (...args: unknown[]) => void>(fn: T, ms: number): T {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return ((...args: unknown[]) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  }) as unknown as T;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useProjectTasks(
  projectId: string | null,
  projectName?: string,
): UseProjectTasksReturn {
  const [tasks, setTasks] = useState<ActiveTaskWithProject[]>([]);
  const [counts, setCounts] = useState({ openCount: 0, doneCount: 0 });
  const [isLoading, setIsLoading] = useState(true);

  const refresh = useCallback(async () => {
    if (!projectId) {
      setTasks([]);
      setCounts({ openCount: 0, doneCount: 0 });
      setIsLoading(false);
      return;
    }

    try {
      // Board lists stay on the 7-day-done window (recent churn), but the
      // completion stats come from the full-history query: counting only the
      // windowed/non-archived rows made "Clear completed" collapse a project's
      // completion to 0% (archived done tasks vanished from the numerator).
      const [results, completionCounts] = await Promise.all([
        getActiveTasksByProject(projectId),
        getProjectCompletionCounts(projectId),
      ]);
      // Augment with projectName locally (avoids JOIN query)
      const augmented: ActiveTaskWithProject[] = normalizeProjectTaskRows(results).map((t) => ({
        ...t,
        projectName: projectName ?? null,
      }));
      setTasks(augmented);
      setCounts(completionCounts);
    } catch (error) {
      logger.error('[useProjectTasks] Failed to fetch tasks:', error);
      setTasks([]);
    } finally {
      setIsLoading(false);
    }
  }, [projectId, projectName]);

  // Initial fetch
  useEffect(() => {
    setIsLoading(true);
    refresh();
  }, [refresh]);

  // Listen for para-entity-synced (CustomEvent from task mutations)
  useEffect(() => {
    const handler = debounce(() => {
      refresh();
    }, SYNC_DEBOUNCE_MS);
    window.addEventListener('para-entity-synced', handler as EventListener);
    return () => window.removeEventListener('para-entity-synced', handler as EventListener);
  }, [refresh]);

  // Listen for orion://task/changed (Tauri event)
  useEffect(() => {
    const debouncedRefresh = debounce(() => {
      refresh();
    }, SYNC_DEBOUNCE_MS);
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    listen('orion://task/changed', () => {
      debouncedRefresh();
    })
      .then((fn) => {
        if (cancelled) {
          fn();
          return;
        }
        unlisten = fn;
      })
      .catch((err) => {
        logger.error('[useProjectTasks] Failed to subscribe to task changes:', err);
      });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [refresh]);

  // Group tasks by status (iterate over all 5 statuses)
  const taskGroups: TaskGroup[] = useMemo(
    () =>
      TASK_STATUSES.map((statusId) => {
        const style = STATUS_STYLES[statusId];
        return {
          id: statusId,
          label: style?.label ?? statusId,
          dotColor: style?.dot ?? 'bg-orion-fg-muted',
          badgeBg: style?.bg ?? 'bg-orion-fg-muted/10',
          badgeText: style?.text ?? 'text-orion-fg-muted',
          tasks: tasks.filter((t) => t.status === statusId),
        };
      }),
    [tasks],
  );

  // Full-history completion (see refresh): open + all-time done, so the
  // project's % never moves backwards when done tasks are archived.
  const totalCount = counts.openCount + counts.doneCount;
  const doneCount = counts.doneCount;
  // The unified "open" population (TASK-002): non-archived AND non-done.
  const openCount = counts.openCount;
  // Computed completion % (TASK-003); guard total==0 -> 0.
  const progressPct = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;

  return { taskGroups, totalCount, doneCount, openCount, progressPct, isLoading, refresh };
}
