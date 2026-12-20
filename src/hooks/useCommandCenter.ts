/**
 * useCommandCenter — read-only data hooks for the Command Center home modules.
 *
 * Each hook mirrors useNeedsAttention.ts exactly: stale-while-revalidate via
 * homeModulesStore — a revisit renders the cached data instantly and a silent
 * background refresh runs on mount (no loading flip once data exists); a
 * first-ever visit stays empty/`loading` until the initial load lands. Task /
 * project mutations still refresh via the 'para-entity-synced' window event.
 * Errors degrade to empty/zero — the module shows less, never a thrown
 * rejection.
 *
 * The three hooks are independently consumable so the LaunchpadView rebuild can
 * compose only the data each module needs.
 */

'use client';

import { useEffect } from 'react';
import type { ActiveTaskWithProject } from '@/lib/para/queries/tasks';
import type { ProjectWithOpenCount } from '@/lib/para/queries/projects';
import type { HomeFooterStats } from '@/lib/para/queries/home-stats';
import type { LoadStatus } from '@/hooks/useNeedsAttention';
import { useHomeModulesStore } from '@/stores/homeModulesStore';

/** HomeFooterStats plus the load lifecycle the home reads for error-vs-empty. */
export interface HomeStatsState extends HomeFooterStats {
  status: LoadStatus;
}

/** In-progress tasks (status='in_progress') with project name. */
export function useInProgressTasks(max = 6): ActiveTaskWithProject[] {
  const data = useHomeModulesStore((s) => s.inProgressTasks);
  const load = useHomeModulesStore((s) => s.loadInProgressTasks);

  useEffect(() => {
    const refresh = () => {
      void load(max);
    };
    refresh();
    window.addEventListener('para-entity-synced', refresh);
    return () => {
      window.removeEventListener('para-entity-synced', refresh);
    };
  }, [max, load]);

  return data;
}

/** Active projects with open-task counts + the single hot-project flag. */
export function useActiveProjectsWithCounts(max = 6): ProjectWithOpenCount[] {
  const data = useHomeModulesStore((s) => s.activeProjects);
  const load = useHomeModulesStore((s) => s.loadActiveProjects);

  useEffect(() => {
    const refresh = () => {
      void load(max);
    };
    refresh();
    window.addEventListener('para-entity-synced', refresh);
    return () => {
      window.removeEventListener('para-entity-synced', refresh);
    };
  }, [max, load]);

  return data;
}

/**
 * Footer/stat-line counts (notes / sessions / areas), with an explicit load
 * `status` so the home can tell a failed read apart from a genuinely empty
 * vault (mirrors useNeedsAttention).
 */
export function useHomeStats(): HomeStatsState {
  const stats = useHomeModulesStore((s) => s.homeStats);
  const status = useHomeModulesStore((s) => s.homeStatsStatus);
  const load = useHomeModulesStore((s) => s.loadHomeStats);

  useEffect(() => {
    const refresh = () => {
      void load();
    };
    refresh();
    window.addEventListener('para-entity-synced', refresh);
    return () => {
      window.removeEventListener('para-entity-synced', refresh);
    };
  }, [load]);

  return { ...stats, status };
}
