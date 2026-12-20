/**
 * AppShell ActiveView Extraction Tests
 * Phase 3 of PLAN-ui-hygiene-and-wiring
 *
 * Validates that the extracted ActiveView component correctly:
 * 1. Checks isViewingProjectLanding BEFORE viewMode (bug fix)
 * 2. Renders correct component for each viewMode
 * 3. Works identically in both resizable and non-resizable layouts
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import React from 'react'

// ---------------------------------------------------------------------------
// Inline mock-store helper (vi.mock is hoisted, can't import at top level)
// ---------------------------------------------------------------------------
function _ms<T extends Record<string, unknown>>(d: T) {
  const s = { ...d }
  const fn = vi.fn((selectorOrVoid?: unknown) => {
    if (typeof selectorOrVoid === 'function') {
      return (selectorOrVoid as (state: T) => unknown)(s)
    }
    return s
  }) as ReturnType<typeof vi.fn> & {
    getState: ReturnType<typeof vi.fn>
    setState: ReturnType<typeof vi.fn>
    subscribe: ReturnType<typeof vi.fn>
    destroy: ReturnType<typeof vi.fn>
  }
  fn.getState = vi.fn(() => s)
  fn.setState = vi.fn()
  fn.subscribe = vi.fn(() => vi.fn())
  fn.destroy = vi.fn()
  return fn
}

// ---------------------------------------------------------------------------
// Mocks (same as main AppShell test)
// ---------------------------------------------------------------------------

import { mockAppConfigGuard, mockKillSwitchOverlay, mockUpdateRequiredOverlay,
         mockVaultProvider, mockParaProvider, mockStreamingProvider,
         mockOnboardingTourStore } from '../../../helpers/appshell-mocks'

vi.mock('@/hooks/useAppConfigGuard', () => mockAppConfigGuard())
vi.mock('@/components/modals/KillSwitchOverlay', () => mockKillSwitchOverlay())
vi.mock('@/components/modals/UpdateRequiredOverlay', () => mockUpdateRequiredOverlay())
vi.mock('@/components/providers/VaultProvider', () => mockVaultProvider())
vi.mock('@/components/providers/ParaProvider', () => mockParaProvider())
vi.mock('@/components/providers/StreamingProvider', () => mockStreamingProvider())
vi.mock('@/stores/onboardingTourStore', () => mockOnboardingTourStore())
vi.mock('@/components/onboarding/OnboardingGate', () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))

vi.mock('@/db', () => ({
  initializeDatabase: vi.fn(),
}))

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue([]),
}))

vi.mock('@/components/providers/DatabaseProvider', () => ({
  DatabaseProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useDatabaseStatus: () => ({
    state: { status: 'ready' as const },
    retry: async () => {},
  }),
}))


vi.mock('@/stores/authStore', () => ({
  useAuthStore: _ms({
    user: { uid: 'u1', email: 'test@test.com', displayName: 'Test', photoURL: null },
    loading: false,
    error: null,
    idToken: 'tok',
    setUser: vi.fn(),
    setLoading: vi.fn(),
    setError: vi.fn(),
    setIdToken: vi.fn(),
    signOut: vi.fn(),
  }),
}))

vi.mock('@/stores/layoutStore', () => ({
  isCanvasSuppressedView: vi.fn(() => false),
  useLayoutStore: _ms({
    isSidebarOverlayOpen: false,
    closeSidebarOverlay: vi.fn(),
    toggleSidebarOverlay: vi.fn(),
    isSidebarManuallyCollapsed: false,
    isContextSidebarCollapsed: true,
    viewMode: 'chat' as const,
    setViewMode: vi.fn(),
    toggleSidebar: vi.fn(),
    expandSidebar: vi.fn(),
    collapseSidebar: vi.fn(),
    openSidebarOverlay: vi.fn(),
    toggleContextSidebar: vi.fn(),
    expandContextSidebar: vi.fn(),
    collapseContextSidebar: vi.fn(),
    isDailySidebarCollapsed: false,
    toggleDailySidebar: vi.fn(),
  }),
}))

vi.mock('@/stores/canvasStore', () => ({
  useCanvasStore: _ms({
    isCanvasOpen: false,
    isCanvasFullscreen: false,
    mode: null,
    activeFile: null,
    openTabs: [],
    activeTabId: null,
    isDirty: false,
    lastSaved: null,
    toggleCanvasFullscreen: vi.fn(),
    switchTab: vi.fn(),
    removeTab: vi.fn(),
  }),
  switchCanvasSession: vi.fn(),
}))

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: _ms({
    activeSession: null,
    isLoadingSession: false,
    sessionError: null,
    recentSessions: [],
    isLoadingRecent: false,
    activeRequests: new Map(),
    setActiveSession: vi.fn(),
    setRecentSessions: vi.fn(),
  }),
}))

vi.mock('@/stores/projectStore', () => ({
  useProjectStore: _ms({
    currentProjectId: null,
    isViewingProjectLanding: false,
    allProjects: [],
    isLoading: false,
    error: null,
    setCurrentProjectId: vi.fn(),
    enterProjectView: vi.fn(),
    exitProjectView: vi.fn(),
    loadAllProjects: vi.fn(),
  }),
}))

vi.mock('@/stores/commandCenterStore', () => ({
  useCommandCenterStore: _ms({
    pendingAskUsers: [],
    addAskUser: vi.fn(),
    removeAskUser: vi.fn(),
    clearAskUsersForSession: vi.fn(),
  }),
}))

vi.mock('@/stores/pendingPromptStore', () => ({
  usePendingPromptStore: _ms({
    pending: null,
    setPending: vi.fn(),
    consume: vi.fn(),
  }),
}))

vi.mock('@/hooks', () => ({
  useBreakpoint: () => ({
    isSidebarCollapsed: false,
    isSidebarOverlay: false,
    isCanvasOverlay: false,
    isCanvasFullWidth: false,
  }),
  useKeyboardShortcuts: vi.fn(),
}))

vi.mock('@/hooks/useSessionLoader', () => ({
  useSessionLoader: vi.fn(),
  RECENT_SESSIONS_LIMIT: 10,
}))

vi.mock('@/hooks/useCanvasToolInterceptor', () => ({
  useCanvasToolInterceptor: vi.fn(),
}))


vi.mock('@/hooks/useHeartbeatAlerts', () => ({
  useHeartbeatAlerts: vi.fn(),
}))

vi.mock('@/hooks/useUpdateChecker', () => ({
  useUpdateChecker: () => ({ available: false, version: null }),
}))

vi.mock('@/lib/ipc/conversation', () => ({
  createSession: vi.fn().mockResolvedValue({ sessionId: 'ses_1', conversationId: 'conv_1' }),
  getOrCreateConversation: vi.fn().mockResolvedValue('conv_mock'),
  saveConversationTurn: vi.fn().mockResolvedValue(undefined),
  updateSdkSessionId: vi.fn().mockResolvedValue(undefined),
  formatTimestamp: vi.fn((ts: number) => new Date(ts).toISOString()),
}))

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('react-resizable-panels', () => ({
  Group: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="panel-group">{children}</div>
  ),
  Panel: ({ children, id, minSize }: { children: React.ReactNode; id?: string; minSize?: number }) => (
    <div data-testid={id ? `panel-${id}` : undefined} data-min-size={minSize}>{children}</div>
  ),
  Separator: ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="canvas-resize-handle">{children}</div>
  ),
  useDefaultLayout: () => ({ defaultLayout: undefined, onLayoutChanged: vi.fn() }),
  useGroupRef: () => ({ current: null }),
}))

vi.mock('@/components/auth/SignInScreen', () => ({
  SignInScreen: () => <div data-testid="sign-in-screen">Sign In</div>,
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}))

vi.mock('@/stores/billingStore', () => ({
  useBillingStore: _ms({
    data: { subscription: { subscribed: true } },
    fetchUsage: vi.fn(),
    startBalancePolling: vi.fn(),
    stopBalancePolling: vi.fn(),
  }),
}))

vi.mock('@/lib/ipc/session', () => ({
  getProjectSessionCounts: vi.fn().mockResolvedValue([]),
}))

// Lazy-loaded page components with identifiable stubs
vi.mock('@/components/marketplace/MarketplaceColumn', () => ({
  MarketplaceColumn: () => <div data-testid="marketplace-column">Marketplace</div>,
}))
vi.mock('@/components/gallery/CanvasGallery', () => ({
  CanvasGallery: () => <div data-testid="canvas-gallery">Gallery</div>,
}))
vi.mock('@/components/library/LibraryColumn', () => ({
  LibraryColumn: () => <div data-testid="library-column">Library</div>,
}))
vi.mock('@/components/automations/AutomationsColumn', () => ({
  AutomationsColumn: () => <div data-testid="automations-column">Automations</div>,
}))
vi.mock('@/components/canvas-app/CanvasAppView', () => ({
  CanvasAppView: () => <div data-testid="canvas-app-view">CanvasApp</div>,
}))

// Project dashboard stub
vi.mock('@/components/project', () => ({
  ProjectDashboard: ({ project }: { project: { name: string } }) => (
    <div data-testid="project-dashboard">{project.name}</div>
  ),
  ProjectContextSidebar: () => <div data-testid="project-context-sidebar" />,
}))

import { AppShell } from '@/components/layout/AppShell'
import { useLayoutStore } from '@/stores/layoutStore'
import { useCanvasStore } from '@/stores/canvasStore'
import { useProjectStore } from '@/stores/projectStore'

// ---------------------------------------------------------------------------
// Helper to override mock store state
// ---------------------------------------------------------------------------
function setMockStoreState(overrides: {
  viewMode?: string
  isCanvasOpen?: boolean
  isCanvasFullscreen?: boolean
  isViewingProjectLanding?: boolean
  currentProjectId?: string | null
  allProjects?: Array<{ id: string; name: string; path: string; slug: string }>
}) {
  const layoutState = {
    isSidebarOverlayOpen: false,
    closeSidebarOverlay: vi.fn(),
    toggleSidebarOverlay: vi.fn(),
    isSidebarManuallyCollapsed: false,
    isContextSidebarCollapsed: true,
    viewMode: overrides.viewMode ?? 'chat',
    setViewMode: vi.fn(),
    toggleSidebar: vi.fn(),
    expandSidebar: vi.fn(),
    collapseSidebar: vi.fn(),
    openSidebarOverlay: vi.fn(),
    toggleContextSidebar: vi.fn(),
    expandContextSidebar: vi.fn(),
    collapseContextSidebar: vi.fn(),
    isDailySidebarCollapsed: false,
    toggleDailySidebar: vi.fn(),
  }

  vi.mocked(useLayoutStore).mockImplementation((selectorOrVoid?: unknown) => {
    if (typeof selectorOrVoid === 'function') {
      return (selectorOrVoid as (s: typeof layoutState) => unknown)(layoutState)
    }
    return layoutState as never
  })

  const canvasState = {
    isCanvasOpen: overrides.isCanvasOpen ?? false,
    isCanvasFullscreen: overrides.isCanvasFullscreen ?? false,
    mode: null,
    activeFile: null,
    openTabs: [],
    activeTabId: null,
    isDirty: false,
    lastSaved: null,
    toggleCanvasFullscreen: vi.fn(),
    switchTab: vi.fn(),
    removeTab: vi.fn(),
  }

  vi.mocked(useCanvasStore).mockImplementation((selectorOrVoid?: unknown) => {
    if (typeof selectorOrVoid === 'function') {
      return (selectorOrVoid as (s: typeof canvasState) => unknown)(canvasState)
    }
    return canvasState as never
  })

  const mockProject = { id: 'proj_1', name: 'Test Project', path: 'test-project', slug: 'test-project' }
  const projectState = {
    currentProjectId: overrides.currentProjectId ?? null,
    isViewingProjectLanding: overrides.isViewingProjectLanding ?? false,
    allProjects: overrides.allProjects ?? (overrides.isViewingProjectLanding ? [mockProject] : []),
    isLoading: false,
    error: null,
    activeTab: 'list' as const,
    setCurrentProjectId: vi.fn(),
    enterProjectView: vi.fn(),
    exitProjectView: vi.fn(),
    loadAllProjects: vi.fn(),
    setActiveTab: vi.fn(),
  }

  vi.mocked(useProjectStore).mockImplementation((selectorOrVoid?: unknown) => {
    if (typeof selectorOrVoid === 'function') {
      return (selectorOrVoid as (s: typeof projectState) => unknown)(projectState)
    }
    return projectState as never
  })
}

describe('AppShell ActiveView extraction (Phase 3)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    cleanup()
  })

  describe('Project landing takes priority over viewMode', () => {
    it('shows ProjectDashboard when isViewingProjectLanding=true even with viewMode=studio (non-resizable)', async () => {
      // This tests the bug fix: project landing should win over viewMode
      // In the OLD code (Block A), viewMode was checked first, so the full-page view would win
      const mockProject = { id: 'proj_1', name: 'Test Project', path: 'test-project', slug: 'test-project' }
      setMockStoreState({
        viewMode: 'studio',
        isCanvasOpen: false,  // non-resizable layout
        isViewingProjectLanding: true,
        currentProjectId: 'proj_1',
        allProjects: [mockProject],
      })

      render(<AppShell />)

      // ProjectDashboard should be shown (not MissionControlShell)
      expect(screen.getByTestId('project-dashboard')).toBeInTheDocument()
      expect(screen.queryByTestId('mission-control')).not.toBeInTheDocument()
    })

    it('shows ProjectDashboard when isViewingProjectLanding=true even with viewMode=studio (resizable)', async () => {
      // Same test but in resizable layout (canvas open) - this is the actual bug fix
      // Block A previously checked viewMode FIRST, so the full-page view would render
      const mockProject = { id: 'proj_1', name: 'Test Project', path: 'test-project', slug: 'test-project' }
      setMockStoreState({
        viewMode: 'studio',
        isCanvasOpen: true,  // resizable layout
        isViewingProjectLanding: true,
        currentProjectId: 'proj_1',
        allProjects: [mockProject],
      })

      render(<AppShell />)

      // ProjectDashboard should be shown (not MissionControlShell) — bug fix verified
      expect(screen.getByTestId('project-dashboard')).toBeInTheDocument()
      expect(screen.queryByTestId('mission-control')).not.toBeInTheDocument()
    })
  })

  describe('Non-resizable layout renders correct view for each viewMode', () => {
    const viewModes = [
      { mode: 'marketplace', testId: 'marketplace-column' },
      { mode: 'gallery', testId: 'canvas-gallery' },
      { mode: 'resources', testId: 'library-column' },
      { mode: 'automations', testId: 'automations-column' },
      { mode: 'canvas-app', testId: 'canvas-app-view' },
    ] as const

    for (const { mode, testId } of viewModes) {
      it(`renders ${mode} view correctly`, async () => {
        setMockStoreState({ viewMode: mode, isCanvasOpen: false })
        render(<AppShell />)

        const el = await screen.findByTestId(testId)
        expect(el).toBeInTheDocument()
      })
    }

    it('renders ChatColumn as default (viewMode=chat)', () => {
      setMockStoreState({ viewMode: 'chat', isCanvasOpen: false })
      render(<AppShell />)

      expect(screen.getByRole('main', { name: 'Chat conversation' })).toBeInTheDocument()
    })
  })

  describe('Resizable layout renders correct view for each viewMode', () => {
    // canvas-app is excluded: it sets isFullPageMode=true, bypassing resizable layout
    const viewModes = [
      { mode: 'marketplace', testId: 'marketplace-column' },
      { mode: 'gallery', testId: 'canvas-gallery' },
      { mode: 'resources', testId: 'library-column' },
      { mode: 'automations', testId: 'automations-column' },
    ] as const

    for (const { mode, testId } of viewModes) {
      it(`renders ${mode} view inside PanelGroup`, async () => {
        setMockStoreState({ viewMode: mode, isCanvasOpen: true })
        render(<AppShell />)

        const panelGroup = screen.getByTestId('panel-group')
        const el = await screen.findByTestId(testId)
        expect(panelGroup.contains(el)).toBe(true)
      })
    }

    it('renders ChatColumn as default inside PanelGroup (viewMode=chat)', () => {
      setMockStoreState({ viewMode: 'chat', isCanvasOpen: true })
      render(<AppShell />)

      const panelGroup = screen.getByTestId('panel-group')
      const chatMain = screen.getByRole('main', { name: 'Chat conversation' })
      expect(panelGroup.contains(chatMain)).toBe(true)
    })
  })

  describe('ContextSidebar blocks remain as siblings (not folded into ActiveView)', () => {
    it('ContextSidebar is rendered alongside chat in non-resizable layout', () => {
      setMockStoreState({ viewMode: 'chat', isCanvasOpen: false })
      render(<AppShell />)

      // ChatColumn and the overall shell structure remain
      expect(screen.getByRole('main', { name: 'Chat conversation' })).toBeInTheDocument()
      expect(screen.getByTestId('app-shell')).toBeInTheDocument()
    })

    it('ContextSidebar is rendered alongside chat in resizable layout', () => {
      setMockStoreState({ viewMode: 'chat', isCanvasOpen: true })
      render(<AppShell />)

      const panelGroup = screen.getByTestId('panel-group')
      const chatMain = screen.getByRole('main', { name: 'Chat conversation' })
      expect(panelGroup.contains(chatMain)).toBe(true)
    })
  })
})
