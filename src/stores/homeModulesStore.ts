/**
 * Home Modules Store — stale-while-revalidate cache for the Command Center
 * home (launchpad) data modules: Needs-you-today, In-progress, Active
 * projects, and the footer stats.
 *
 * The launchpad unmounts on every page switch; before this store each module
 * hook re-loaded from component-local useState and the modules rendered
 * empty, then popped in. Caching here means a revisit renders the last data
 * instantly while the loaders refresh silently in the background (the
 * libraryStore-pins pattern). First-ever visit keeps the old behavior:
 * empty/`loading` until the initial load lands.
 *
 * Loaders are deduped per module (in-flight promise guard) so the multiple
 * hook consumers + the 'para-entity-synced' listeners don't stack IPC calls.
 * The cache is not keyed by the hooks' `max` args — the launchpad is the
 * only consumer and always uses the defaults.
 *
 * Error semantics mirror the original hooks: needs-attention and home-stats
 * degrade to empty/zero with status 'error' (error-vs-empty stays legible);
 * the two list modules keep whatever they had (degrade silently).
 */

import { create } from 'zustand';
import {
  getNeedsAttentionTasks,
  getInProgressTasks,
  type ActiveTaskWithProject,
  type NeedsAttention,
} from '@/lib/para/queries/tasks';
import {
  getActiveProjectsWithOpenCounts,
  type ProjectWithOpenCount,
} from '@/lib/para/queries/projects';
import { getHomeFooterStats, type HomeFooterStats } from '@/lib/para/queries/home-stats';
import type { LoadStatus } from '@/hooks/useNeedsAttention';

const EMPTY_NEEDS: NeedsAttention = { tasks: [], total: 0 };
const EMPTY_TASKS: ActiveTaskWithProject[] = [];
const EMPTY_PROJECTS: ProjectWithOpenCount[] = [];
const EMPTY_STATS: HomeFooterStats = { notes: 0, sessions: 0, areas: 0 };

interface HomeModulesState {
  needsAttention: NeedsAttention;
  needsAttentionStatus: LoadStatus;

  inProgressTasks: ActiveTaskWithProject[];
  inProgressLoaded: boolean;

  activeProjects: ProjectWithOpenCount[];
  activeProjectsLoaded: boolean;

  homeStats: HomeFooterStats;
  homeStatsStatus: LoadStatus;

  loadNeedsAttention: (maxRows: number) => Promise<void>;
  loadInProgressTasks: (max: number) => Promise<void>;
  loadActiveProjects: (max: number) => Promise<void>;
  loadHomeStats: () => Promise<void>;

  /** Sign-out reset (wired in lib/store-reset.ts). */
  reset: () => void;
}

// In-flight dedupe guards (one per module) + an epoch so a load that was
// pending across a sign-out reset can never write the old user's data.
let needsInflight: Promise<void> | null = null;
let inProgressInflight: Promise<void> | null = null;
let projectsInflight: Promise<void> | null = null;
let statsInflight: Promise<void> | null = null;
let epoch = 0;

export const useHomeModulesStore = create<HomeModulesState>((set) => ({
  needsAttention: EMPTY_NEEDS,
  needsAttentionStatus: 'loading',
  inProgressTasks: EMPTY_TASKS,
  inProgressLoaded: false,
  activeProjects: EMPTY_PROJECTS,
  activeProjectsLoaded: false,
  homeStats: EMPTY_STATS,
  homeStatsStatus: 'loading',

  loadNeedsAttention: (maxRows) => {
    if (needsInflight) return needsInflight;
    const at = epoch;
    needsInflight = getNeedsAttentionTasks(maxRows)
      .then((d) => {
        if (at === epoch) set({ needsAttention: d, needsAttentionStatus: 'ready' });
      })
      .catch(() => {
        // Degrade to an empty strip, but flag the failure so the home can
        // distinguish "read broke" from "nothing needs you" (Riley red flag).
        if (at === epoch) set({ needsAttention: EMPTY_NEEDS, needsAttentionStatus: 'error' });
      })
      .finally(() => {
        needsInflight = null;
      });
    return needsInflight;
  },

  loadInProgressTasks: (max) => {
    if (inProgressInflight) return inProgressInflight;
    const at = epoch;
    inProgressInflight = getInProgressTasks(max)
      .then((d) => {
        if (at === epoch) set({ inProgressTasks: d, inProgressLoaded: true });
      })
      .catch(() => {
        /* degrade: keep the cached (or empty) list */
      })
      .finally(() => {
        inProgressInflight = null;
      });
    return inProgressInflight;
  },

  loadActiveProjects: (max) => {
    if (projectsInflight) return projectsInflight;
    const at = epoch;
    projectsInflight = getActiveProjectsWithOpenCounts(max)
      .then((d) => {
        if (at === epoch) set({ activeProjects: d, activeProjectsLoaded: true });
      })
      .catch(() => {
        /* degrade: keep the cached (or empty) list */
      })
      .finally(() => {
        projectsInflight = null;
      });
    return projectsInflight;
  },

  loadHomeStats: () => {
    if (statsInflight) return statsInflight;
    const at = epoch;
    statsInflight = getHomeFooterStats()
      .then((d) => {
        if (at === epoch) set({ homeStats: d, homeStatsStatus: 'ready' });
      })
      .catch(() => {
        // Degrade to zeroed stats, but flag the failure (error-vs-empty).
        if (at === epoch) set({ homeStats: EMPTY_STATS, homeStatsStatus: 'error' });
      })
      .finally(() => {
        statsInflight = null;
      });
    return statsInflight;
  },

  reset: () => {
    epoch += 1;
    needsInflight = null;
    inProgressInflight = null;
    projectsInflight = null;
    statsInflight = null;
    set({
      needsAttention: EMPTY_NEEDS,
      needsAttentionStatus: 'loading',
      inProgressTasks: EMPTY_TASKS,
      inProgressLoaded: false,
      activeProjects: EMPTY_PROJECTS,
      activeProjectsLoaded: false,
      homeStats: EMPTY_STATS,
      homeStatsStatus: 'loading',
    });
  },
}));
