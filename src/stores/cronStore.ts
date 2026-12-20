/**
 * Cron Store
 *
 * Zustand store for centralized cron job / automation state management.
 * A global store consumed by the Automations page, sidebar badges, etc.
 *
 * Event handlers (handleJob*) are called from useCronEvents hook which
 * subscribes to Tauri 'orion://cron/update' events.
 *
 * @see src/hooks/useCronEvents.ts — event subscription hook
 * @see src/lib/ipc/cron.ts — IPC wrappers
 * @see src/lib/cron-helpers.ts — formatting utilities
 */

import { create } from 'zustand';
import {
  listCronJobs,
  listCronRuns,
  updateCronJob,
  removeCronJob,
  runCronJobNow,
  type CronJobRecord,
  type CronRunRecord,
} from '@/lib/ipc/cron';
import { logger } from '@/lib/logger';
import { toast } from 'sonner';

// =============================================================================
// Types
// =============================================================================

export interface CronFilter {
  status?: 'all' | 'active' | 'paused' | 'erroring';
  search?: string;
}

export interface CronSummaryStats {
  total: number;
  active: number;
  erroring: number;
  paused: number;
}

export interface ToolkitMeta {
  name: string;
  logo: string;
}

/** Payload shape for cron update events from Tauri */
export interface CronUpdateEventPayload {
  type: 'jobStarted' | 'jobCompleted' | 'jobFailed' | 'jobAutoDisabled';
  jobId?: string;
  job?: CronJobRecord;
  run?: CronRunRecord;
  error?: string;
  status?: string;
}

// =============================================================================
// Store Interface
// =============================================================================

export interface CronStore {
  // State
  jobs: CronJobRecord[];
  runs: Record<string, CronRunRecord[]>;
  toolkitMeta: Record<string, ToolkitMeta>;
  loading: boolean;
  error: string | null;
  filter: CronFilter;
  expandedJobId: string | null;

  // Actions
  loadJobs: () => Promise<void>;
  loadRuns: (jobId: string) => Promise<void>;
  toggleJob: (jobId: string, enabled: boolean) => Promise<void>;
  deleteJob: (jobId: string) => Promise<void>;
  runJobNow: (jobId: string) => Promise<void>;
  setFilter: (filter: Partial<CronFilter>) => void;
  expandJob: (jobId: string | null) => void;

  // Event handlers (called by useCronEvents)
  handleJobStarted: (payload: CronUpdateEventPayload) => void;
  handleJobCompleted: (payload: CronUpdateEventPayload) => void;
  handleJobFailed: (payload: CronUpdateEventPayload) => void;
  handleJobAutoDisabled: (payload: CronUpdateEventPayload) => void;

  // Derived (computed as functions to avoid stale closure issues)
  filteredJobs: () => CronJobRecord[];
  summaryStats: () => CronSummaryStats;

  /** Reset to initial state (Phase 9: sign-out data isolation) */
  reset: () => void;
}

// =============================================================================
// Store Implementation
// =============================================================================

const initialCronState = {
  jobs: [] as CronJobRecord[],
  runs: {} as Record<string, CronRunRecord[]>,
  toolkitMeta: {} as Record<string, ToolkitMeta>,
  loading: false,
  error: null as string | null,
  filter: { status: 'all' } as CronFilter,
  expandedJobId: null as string | null,
};

export const useCronStore = create<CronStore>((set, get) => ({
  ...initialCronState,

  // ---------------------------------------------------------------------------
  // Data Loading
  // ---------------------------------------------------------------------------

  loadJobs: async () => {
    try {
      // Skeleton only on first load; refresh silently when jobs already exist
      set({ loading: get().jobs.length === 0, error: null });
      const jobs = await listCronJobs();
      // Defensive: never let `jobs` become a non-array. A malformed/empty IPC
      // response (or a test invoke-mock returning undefined) would otherwise
      // crash every consumer that does `jobs.filter`/`jobs.map`
      // (AgentInterruptStack, AutomationsSection, the Command Center rail).
      set({ jobs: jobs ?? [], loading: false });
    } catch (err) {
      logger.error('Failed to load cron jobs:', err);
      set({ error: 'Failed to load scheduled jobs', loading: false });
    }
  },

  loadRuns: async (jobId: string) => {
    try {
      const runs = await listCronRuns(jobId, { limit: 25 });
      set((state) => ({
        runs: { ...state.runs, [jobId]: runs },
      }));
    } catch (err) {
      logger.error(`Failed to load runs for job ${jobId}:`, err);
    }
  },

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------

  toggleJob: async (jobId: string, enabled: boolean) => {
    try {
      const updated = await updateCronJob(jobId, { enabled });
      set((state) => ({
        jobs: state.jobs.map((j) => (j.id === jobId ? updated : j)),
      }));
      toast.success(enabled ? 'Automation resumed' : 'Automation paused');
    } catch (err) {
      logger.error('Failed to toggle cron job:', err);
      toast.error(`Failed to ${enabled ? 'resume' : 'pause'} automation`);
    }
  },

  deleteJob: async (jobId: string) => {
    try {
      await removeCronJob(jobId);
      set((state) => {
        const newRuns = { ...state.runs };
        delete newRuns[jobId];
        return {
          jobs: state.jobs.filter((j) => j.id !== jobId),
          runs: newRuns,
          expandedJobId: state.expandedJobId === jobId ? null : state.expandedJobId,
        };
      });
      toast.success('Automation deleted');
    } catch (err) {
      logger.error('Failed to delete cron job:', err);
      toast.error('Failed to delete automation');
    }
  },

  runJobNow: async (jobId: string) => {
    // Optimistic update: set runningAtMs so UI shows "Running" immediately
    const prevRunningAtMs = get().jobs.find((j) => j.id === jobId)?.runningAtMs ?? null;
    set((state) => ({
      jobs: state.jobs.map((j) => (j.id === jobId ? { ...j, runningAtMs: Date.now() } : j)),
    }));
    try {
      await runCronJobNow(jobId);
      toast.success('Automation triggered');
    } catch (err) {
      // Revert optimistic update on failure
      set((state) => ({
        jobs: state.jobs.map((j) => (j.id === jobId ? { ...j, runningAtMs: prevRunningAtMs } : j)),
      }));
      logger.error('Failed to run cron job now:', err);
      toast.error('Failed to trigger automation');
    }
  },

  setFilter: (filter: Partial<CronFilter>) => {
    set((state) => ({
      filter: { ...state.filter, ...filter },
    }));
  },

  expandJob: (jobId: string | null) => {
    set({ expandedJobId: jobId });
  },

  // ---------------------------------------------------------------------------
  // Event Handlers (called by useCronEvents)
  // ---------------------------------------------------------------------------

  handleJobStarted: (payload) => {
    const { jobId } = payload;
    if (!jobId) return;
    set((state) => ({
      jobs: state.jobs.map((j) => (j.id === jobId ? { ...j, runningAtMs: Date.now() } : j)),
    }));
  },

  handleJobCompleted: (payload) => {
    const { jobId, job, run } = payload;
    if (!jobId) return;
    set((state) => {
      const updatedJobs = state.jobs.map((j) => {
        if (j.id !== jobId) return j;
        // If the event includes the full updated job record, use it
        if (job) return job;
        // Otherwise patch what we know
        return {
          ...j,
          runningAtMs: null,
          lastRunAt: new Date().toISOString(),
          lastStatus: 'ok' as const,
          lastError: null,
          consecutiveErrors: 0,
        };
      });
      // Prepend new run to cached runs if available
      const updatedRuns = { ...state.runs };
      if (run && updatedRuns[jobId]) {
        updatedRuns[jobId] = [run, ...updatedRuns[jobId]];
      }
      return { jobs: updatedJobs, runs: updatedRuns };
    });
  },

  handleJobFailed: (payload) => {
    const { jobId, job, run, error: errorMsg } = payload;
    if (!jobId) return;
    set((state) => {
      const updatedJobs = state.jobs.map((j) => {
        if (j.id !== jobId) return j;
        if (job) return job;
        return {
          ...j,
          runningAtMs: null,
          lastRunAt: new Date().toISOString(),
          lastStatus: 'error' as const,
          lastError: errorMsg ?? 'Unknown error',
          consecutiveErrors: j.consecutiveErrors + 1,
        };
      });
      const updatedRuns = { ...state.runs };
      if (run && updatedRuns[jobId]) {
        updatedRuns[jobId] = [run, ...updatedRuns[jobId]];
      }
      return { jobs: updatedJobs, runs: updatedRuns };
    });
  },

  handleJobAutoDisabled: (payload) => {
    const { jobId, job } = payload;
    if (!jobId) return;
    set((state) => ({
      jobs: state.jobs.map((j) => {
        if (j.id !== jobId) return j;
        if (job) return job;
        return { ...j, enabled: false, runningAtMs: null };
      }),
    }));
  },

  // ---------------------------------------------------------------------------
  // Derived State (computed per call)
  // ---------------------------------------------------------------------------

  filteredJobs: () => {
    const { jobs, filter } = get();
    let result = jobs;

    // Status filter
    if (filter.status && filter.status !== 'all') {
      switch (filter.status) {
        case 'active':
          result = result.filter((j) => j.enabled);
          break;
        case 'paused':
          result = result.filter((j) => !j.enabled);
          break;
        case 'erroring':
          result = result.filter((j) => j.consecutiveErrors > 0);
          break;
      }
    }

    // Search filter
    if (filter.search) {
      const q = filter.search.toLowerCase();
      result = result.filter(
        (j) =>
          j.name.toLowerCase().includes(q) ||
          j.description?.toLowerCase().includes(q) ||
          j.triggerSlug?.toLowerCase().includes(q),
      );
    }

    return result;
  },

  summaryStats: () => {
    const { jobs } = get();
    return {
      total: jobs.length,
      active: jobs.filter((j) => j.enabled).length,
      erroring: jobs.filter((j) => j.consecutiveErrors > 0).length,
      paused: jobs.filter((j) => !j.enabled).length,
    };
  },

  // Phase 9: Reset to initial state on sign-out
  reset: () => set(initialCronState),
}));
