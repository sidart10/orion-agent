/**
 * Project Store
 * Right Sidebar Phase 1: Data Layer
 *
 * Zustand store for managing project selection state:
 * - Current project ID
 * - Cached list of all active projects
 * - Loading/error states
 */

import { create } from 'zustand';
import type { ParaProject } from '@/db/schema';
import { getActiveProjects } from '@/lib/para/queries';
import { renameProject as renameProjectIpc } from '@/lib/ipc/para';
import { slugify } from '@/lib/sdk/session-naming';
import { logger } from '@/lib/logger';

/**
 * Project Store State Interface
 */
interface ProjectStore {
  // Current selection
  currentProjectId: string | null;

  /** When true, the center panel shows the project landing page instead of chat */
  isViewingProjectLanding: boolean;

  // All active projects for dropdown (cached)
  allProjects: ParaProject[];

  // Loading states
  isLoading: boolean;
  error: string | null;

  // Active tab in the project dashboard (v3 IA: Home · Tasks · Sessions · Files · Settings)
  activeTab: 'home' | 'tasks' | 'sessions' | 'files' | 'settings';
  /** Sub-view within the Tasks tab — Board / List / Calendar fold under one tab */
  tasksView: 'board' | 'list' | 'calendar';

  // Actions
  setCurrentProjectId: (id: string | null) => void;
  /** Enter project landing view — sets currentProjectId and isViewingProjectLanding */
  enterProjectView: (projectId: string) => void;
  /** Exit project landing view — keeps currentProjectId for sidebar highlight */
  exitProjectView: () => void;
  loadAllProjects: () => Promise<void>;
  setActiveTab: (tab: 'home' | 'tasks' | 'sessions' | 'files' | 'settings') => void;
  setTasksView: (view: 'board' | 'list' | 'calendar') => void;

  /**
   * Rename a project — persists folder + _meta.yaml + DB row via the
   * `rename_project` IPC, then reloads the authoritative project list (new
   * name + path). The project `id` is unchanged, so `currentProjectId` and
   * every session linkage stay valid.
   */
  renameProject: (projectId: string, newName: string) => Promise<void>;

  /** Reset to initial state (Phase 9: sign-out data isolation) */
  reset: () => void;
}

/**
 * Zustand store for project state
 *
 * Usage:
 * ```tsx
 * // Get current project using selector
 * const currentProject = useProjectStore(state =>
 *   state.allProjects.find(p => p.id === state.currentProjectId) ?? null
 * );
 *
 * // Actions
 * const { setCurrentProjectId, loadAllProjects } = useProjectStore.getState();
 * await loadAllProjects();
 * setCurrentProjectId('proj_abc123');
 * ```
 */
const initialProjectState = {
  currentProjectId: null as string | null,
  isViewingProjectLanding: false,
  allProjects: [] as ParaProject[],
  isLoading: false,
  error: null as string | null,
  activeTab: 'home' as const,
  tasksView: 'list' as const,
}

export const useProjectStore = create<ProjectStore>((set, get) => ({
  ...initialProjectState,

  // Set current project ID (also clears error)
  setCurrentProjectId: (id) =>
    set({
      currentProjectId: id,
      error: null,
    }),

  // Enter project landing page view
  enterProjectView: (projectId) =>
    set({
      currentProjectId: projectId,
      isViewingProjectLanding: true,
      error: null,
    }),

  // Exit project landing page (back to chat) — keeps currentProjectId for sidebar highlight
  exitProjectView: () =>
    set({ isViewingProjectLanding: false }),

  // Load all active projects from database
  loadAllProjects: async () => {
    logger.debug('[ProjectStore] loadAllProjects called');
    set({ isLoading: true, error: null });

    try {
      const projects = await getActiveProjects();
      logger.debug(`[ProjectStore] getActiveProjects returned ${projects.length} projects`);
      set({
        allProjects: projects,
        isLoading: false,
        error: null,
      });
    } catch (error) {
      logger.error('[ProjectStore] loadAllProjects failed:', error);
      set({
        allProjects: [],
        isLoading: false,
        error: 'Failed to load projects',
      });
    }
  },

  // Set active tab in the project dashboard
  setActiveTab: (tab) => set({ activeTab: tab }),

  // Set the Tasks sub-view (board/list/calendar)
  setTasksView: (view) => set({ tasksView: view }),

  // Rename a project (folder + _meta.yaml + DB row), then reload the
  // authoritative list. slugify() throws on an empty/symbol-only name — the
  // caller (InlineSessionRename) already guards trimmed-non-empty, so the
  // common path never throws.
  renameProject: async (projectId, newName) => {
    const trimmed = newName.trim();
    const slug = slugify(trimmed);
    await renameProjectIpc(projectId, trimmed, slug);
    await get().loadAllProjects();
  },

  // Phase 9: Reset to initial state on sign-out
  reset: () => set(initialProjectState),
}));
