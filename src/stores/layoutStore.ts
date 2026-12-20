/**
 * Layout Store
 * Story 1.11: Laptop Breakpoint
 * Story 1.12: Tablet Breakpoint
 *
 * Zustand store for managing layout state including sidebar collapse and overlay.
 * This store manages user-initiated state (manual toggle).
 * Breakpoint-driven collapse is handled by CSS/hooks separately.
 */

import { create } from 'zustand';
import { useProjectStore } from '@/stores/projectStore';
import { useCanvasStore } from '@/stores/canvasStore';

export type ViewMode =
  | 'chat'
  | 'marketplace'
  | 'gallery'
  | 'resources'
  | 'studio'
  | 'automations'
  | 'canvas-app'
  | 'explore';

/** Full-page views that should close the canvas when navigated to */
export const FULL_PAGE_VIEWS: ReadonlySet<ViewMode> = new Set([
  'gallery',
  'marketplace',
  'studio',
  'automations',
  'canvas-app',
  'explore',
]);

/**
 * THE single source of truth for "the chat canvas (CanvasColumn split) must NOT
 * render on this view." A full-page view owns the whole content area, so a canvas
 * left over from a chat session must never leak onto it.
 *
 * `canvas-app` is the ONE exception: it IS a full-canvas viewer, so it renders the
 * canvas through its own full-width path — never suppress it there.
 *
 * Consume this EVERYWHERE the canvas is gated on the view (AppShell render gate,
 * canvasStore.switchCanvasSession restore). Do NOT hand-roll a view list — that
 * drift (a stale copy missing `explore`) was the multi-day "wrong canvas on
 * Explore" bug. Guarded by tests/unit/stores/layout-canvas-suppression.spec.ts.
 */
export function isCanvasSuppressedView(mode: ViewMode): boolean {
  return FULL_PAGE_VIEWS.has(mode) && mode !== 'canvas-app';
}

/**
 * Left-sidebar resize bounds.
 * DEFAULT/MIN match the locked v3 design width (`--width-sidebar: 240px`);
 * MAX caps "make it bigger, but not fully" per user request.
 */
export const SIDEBAR_WIDTH_DEFAULT = 240;
export const SIDEBAR_WIDTH_MIN = 240;
export const SIDEBAR_WIDTH_MAX = 380;
const SIDEBAR_WIDTH_STORAGE_KEY = 'orion-sidebar-width';

/** Clamp + round a candidate sidebar width into the allowed band. */
export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return SIDEBAR_WIDTH_DEFAULT;
  return Math.min(SIDEBAR_WIDTH_MAX, Math.max(SIDEBAR_WIDTH_MIN, Math.round(width)));
}

/** Read the persisted sidebar width (client-only; falls back to default). */
function readPersistedSidebarWidth(): number {
  if (typeof window === 'undefined') return SIDEBAR_WIDTH_DEFAULT;
  const raw = window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
  return raw ? clampSidebarWidth(Number(raw)) : SIDEBAR_WIDTH_DEFAULT;
}

/**
 * Layout store state and actions interface
 */
export interface LayoutStore {
  /**
   * Whether sidebar is manually collapsed by user
   * Note: At laptop breakpoint, sidebar is always collapsed regardless of this state
   */
  isSidebarManuallyCollapsed: boolean;

  /** Toggles the manual sidebar collapse state */
  toggleSidebar: () => void;

  /** Expands the sidebar (sets manual collapse to false) */
  expandSidebar: () => void;

  /** Collapses the sidebar (sets manual collapse to true) */
  collapseSidebar: () => void;

  /** Current width (px) of the expanded left sidebar — user drag-resizable. */
  sidebarWidth: number;

  /** Set the sidebar width (clamped to [MIN, MAX] + persisted to localStorage). */
  setSidebarWidth: (width: number) => void;

  /**
   * Whether sidebar overlay is open (tablet breakpoint)
   * Story 1.12: Sidebar slides in as overlay at tablet breakpoint
   */
  isSidebarOverlayOpen: boolean;

  /** Opens the sidebar overlay */
  openSidebarOverlay: () => void;

  /** Closes the sidebar overlay */
  closeSidebarOverlay: () => void;

  /** Toggles the sidebar overlay */
  toggleSidebarOverlay: () => void;

  /**
   * Whether context sidebar (right) is collapsed
   */
  isContextSidebarCollapsed: boolean;

  /** Toggles the context sidebar collapse state */
  toggleContextSidebar: () => void;

  /** Expands the context sidebar */
  expandContextSidebar: () => void;

  /** Collapses the context sidebar */
  collapseContextSidebar: () => void;

  /** Whether the daily intelligence sidebar is collapsed */
  isDailySidebarCollapsed: boolean;

  /** Toggles the daily intelligence sidebar */
  toggleDailySidebar: () => void;

  /** Which main view is shown */
  viewMode: ViewMode;
  /** Switch main view */
  setViewMode: (mode: ViewMode) => void;

  /** Atomically switch to chat view, clearing any project landing page */
  navigateToChat: () => void;

  /** Reset to initial state (Phase 9: sign-out data isolation) */
  reset: () => void;

  /** Whether the terminal overlay is open */
  isTerminalOpen: boolean;
  /** Terminal overlay height as percentage (20-80) */
  terminalHeight: number;
  /** Open the terminal overlay */
  openTerminal: () => void;
  /** Close the terminal overlay */
  closeTerminal: () => void;
  /** Toggle terminal overlay */
  toggleTerminal: () => void;
  /** Set terminal height percentage */
  setTerminalHeight: (height: number) => void;
}

/**
 * Layout state store
 *
 * @example
 * ```tsx
 * const { isSidebarManuallyCollapsed, toggleSidebar } = useLayoutStore();
 * const { isSidebarOverlayOpen, toggleSidebarOverlay } = useLayoutStore();
 * ```
 */
const initialLayoutState = {
  isSidebarManuallyCollapsed: false,
  isSidebarOverlayOpen: false,
  isContextSidebarCollapsed: false,
  isDailySidebarCollapsed: false,
  viewMode: 'chat' as const,
  isTerminalOpen: false,
  terminalHeight: 45,
  sidebarWidth: SIDEBAR_WIDTH_DEFAULT,
};

export const useLayoutStore = create<LayoutStore>((set) => ({
  ...initialLayoutState,
  // Hydrate the persisted sidebar width (client-only; default during SSG).
  sidebarWidth: readPersistedSidebarWidth(),
  toggleSidebar: () =>
    set((state) => ({
      isSidebarManuallyCollapsed: !state.isSidebarManuallyCollapsed,
    })),
  expandSidebar: () => set({ isSidebarManuallyCollapsed: false }),
  collapseSidebar: () => set({ isSidebarManuallyCollapsed: true }),
  setSidebarWidth: (width) => {
    const clamped = clampSidebarWidth(width);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(clamped));
    }
    set({ sidebarWidth: clamped });
  },

  // Story 1.12: Sidebar overlay state
  openSidebarOverlay: () => set({ isSidebarOverlayOpen: true }),
  closeSidebarOverlay: () => set({ isSidebarOverlayOpen: false }),
  toggleSidebarOverlay: () =>
    set((state) => ({ isSidebarOverlayOpen: !state.isSidebarOverlayOpen })),

  // Context sidebar (right) collapse state
  toggleContextSidebar: () =>
    set((state) => ({
      isContextSidebarCollapsed: !state.isContextSidebarCollapsed,
    })),
  expandContextSidebar: () => set({ isContextSidebarCollapsed: false }),
  collapseContextSidebar: () => set({ isContextSidebarCollapsed: true }),

  // Daily intelligence sidebar collapse state
  toggleDailySidebar: () =>
    set((state) => ({
      isDailySidebarCollapsed: !state.isDailySidebarCollapsed,
    })),

  // Main view mode — default to chat on app launch
  // Close canvas when navigating to full-page views (user can re-open from the new page)
  setViewMode: (mode) => {
    if (FULL_PAGE_VIEWS.has(mode)) {
      useCanvasStore.getState().closeCanvas();
    }
    set({ viewMode: mode });
  },

  // Atomically switch to chat + clear project landing (prevents view interception bug)
  navigateToChat: () => {
    useProjectStore.getState().exitProjectView();
    set({ viewMode: 'chat' });
  },

  // Phase 9: Reset to initial state on sign-out
  reset: () => set(initialLayoutState),

  // Terminal overlay state
  openTerminal: () => set({ isTerminalOpen: true }),
  closeTerminal: () => set({ isTerminalOpen: false }),
  toggleTerminal: () => set((s) => ({ isTerminalOpen: !s.isTerminalOpen })),
  setTerminalHeight: (height) => set({ terminalHeight: Math.min(80, Math.max(20, height)) }),
}));

// Expose store to window for E2E testing
if (typeof window !== 'undefined' && process.env.NODE_ENV === 'development') {
  window.__LAYOUT_STORE__ = useLayoutStore;
}
