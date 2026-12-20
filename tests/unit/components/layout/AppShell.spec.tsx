/**
 * AppShell Component Tests
 * Story 1.4 + Story 1.5: Layout Structure
 *
 * Test IDs: 1.4-UNIT-040 through 1.4-UNIT-050
 *
 * NOTE: These tests mock DatabaseProvider to avoid database initialization.
 * AppShell uses useSessionLoader which depends on useDatabaseStatus.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import React from 'react'

// ---------------------------------------------------------------------------
// Inline mock-store helper (vi.mock is hoisted, can't import at top level)
// ---------------------------------------------------------------------------
function _ms<T extends Record<string, unknown>>(d: T) {
  const s = { ...d }
  // Support both useStore() and useStore(selector) calling patterns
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

const authMock = vi.hoisted(() => {
  const state = {
    user: { uid: 'u1', email: 'test@test.com', displayName: 'Test', photoURL: null } as {
      uid: string
      email: string | null
      displayName: string | null
      photoURL: string | null
    } | null,
    loading: false,
    error: null as string | null,
    idToken: 'tok' as string | null,
    setUser: vi.fn(),
    setLoading: vi.fn(),
    setError: vi.fn(),
    setIdToken: vi.fn(),
    signOut: vi.fn(),
  }
  const useAuthStore = vi.fn((selector?: (value: typeof state) => unknown) => (
    typeof selector === 'function' ? selector(state) : state
  ))
  return { state, useAuthStore }
})

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

// AppShell provider/guard mocks (vault, para, config guard, streaming)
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

// Mock the database module and DatabaseProvider hook
vi.mock('@/db', () => ({
  initializeDatabase: vi.fn(),
}))

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue([]),
}))

// Mock the useDatabaseStatus hook to always return ready
vi.mock('@/components/providers/DatabaseProvider', () => ({
  DatabaseProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useDatabaseStatus: () => ({
    state: { status: 'ready' as const },
    retry: async () => {},
  }),
}))


// Auth store: user authenticated, not loading
vi.mock('@/stores/authStore', () => ({
  useAuthStore: authMock.useAuthStore,
}))

// Layout store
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

// Canvas store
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

// Session store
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

// Project store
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

// Command center store
vi.mock('@/stores/commandCenterStore', () => ({
  useCommandCenterStore: _ms({
    pendingAskUsers: [],
    addAskUser: vi.fn(),
    removeAskUser: vi.fn(),
    clearAskUsersForSession: vi.fn(),
  }),
}))

// Pending prompt store
vi.mock('@/stores/pendingPromptStore', () => ({
  usePendingPromptStore: _ms({
    pending: null,
    setPending: vi.fn(),
    consume: vi.fn(),
  }),
}))

// Breakpoint hook
vi.mock('@/hooks', () => ({
  useBreakpoint: () => ({
    isSidebarCollapsed: false,
    isSidebarOverlay: false,
    isCanvasOverlay: false,
    isCanvasFullWidth: false,
  }),
  useKeyboardShortcuts: vi.fn(),
}))

// Session loader, canvas interceptor, scratch pad, heartbeat alerts, update checker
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

// IPC conversation
vi.mock('@/lib/ipc/conversation', () => ({
  createSession: vi.fn().mockResolvedValue({ sessionId: 'ses_1', conversationId: 'conv_1' }),
  getOrCreateConversation: vi.fn().mockResolvedValue('conv_mock'),
  saveConversationTurn: vi.fn().mockResolvedValue(undefined),
  updateSdkSessionId: vi.fn().mockResolvedValue(undefined),
  formatTimestamp: vi.fn((ts: number) => new Date(ts).toISOString()),
}))

// Logger
vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

// react-resizable-panels — lightweight stubs that expose props for assertions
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

// Auth sign-in screen
vi.mock('@/components/auth/SignInScreen', () => ({
  SignInScreen: () => <div data-testid="sign-in-screen">Sign In</div>,
}))

// next/navigation for SidebarProfileBar
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}))

// Billing store for SidebarProfileBar
vi.mock('@/stores/billingStore', () => ({
  useBillingStore: _ms({
    data: { subscription: { subscribed: true } },
    fetchUsage: vi.fn(),
    startBalancePolling: vi.fn(),
    stopBalancePolling: vi.fn(),
  }),
}))

// IPC session for ProjectsSection
vi.mock('@/lib/ipc/session', () => ({
  getProjectSessionCounts: vi.fn().mockResolvedValue([]),
}))

// Lazy-loaded page components — render identifiable stubs for view-mode tests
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

import { AppShell } from '@/components/layout/AppShell'
import { useLayoutStore } from '@/stores/layoutStore'
import { useCanvasStore } from '@/stores/canvasStore'

describe('AppShell Component', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    Object.assign(authMock.state, {
      user: { uid: 'u1', email: 'test@test.com', displayName: 'Test', photoURL: null },
      loading: false,
      error: null,
      idToken: 'tok',
    })
  })

  afterEach(() => {
    cleanup()
  })

  describe('Auth lifecycle gate', () => {
    it('shows the lifecycle error instead of a silent spinner while auth is gated', () => {
      Object.assign(authMock.state, {
        user: null,
        loading: true,
        error: 'Cron activation recovery is scheduled',
        idToken: null,
      })

      render(<AppShell />)

      expect(screen.getByRole('alert')).toHaveTextContent(
        'Cron activation recovery is scheduled',
      )
      expect(screen.queryByTestId('app-shell')).not.toBeInTheDocument()
    })
  })

  describe('Layout structure', () => {
    it('1.4-UNIT-041: should have flex layout', () => {
      render(<AppShell />)
      const shell = screen.getByTestId('app-shell')
      expect(shell).toHaveClass('flex')
    })

    it('1.4-UNIT-042: should have full screen height', () => {
      render(<AppShell />)
      const shell = screen.getByTestId('app-shell')
      expect(shell).toHaveClass('h-screen')
    })

    it('1.4-UNIT-043: should use bg-orion-bg background', () => {
      render(<AppShell />)
      const shell = screen.getByTestId('app-shell')
      expect(shell).toHaveClass('bg-orion-bg')
    })

    it('1.4-UNIT-044: should include Sidebar component', () => {
      render(<AppShell />)
      const sidebar = screen.getByTestId('sidebar')
      expect(sidebar).toBeInTheDocument()
    })

    it('1.4-UNIT-045: should render main content area', () => {
      render(<AppShell />)
      // ChatColumn uses <main> with role="region" for the chat area
      const main = screen.getByRole('main', { name: 'Chat conversation' })
      expect(main).toBeInTheDocument()
      expect(main.tagName.toLowerCase()).toBe('main')
    })

    it('1.4-UNIT-046: main area should have flex-1 to fill remaining space', () => {
      render(<AppShell />)
      const main = screen.getByRole('main', { name: 'Chat conversation' })
      expect(main).toHaveClass('flex-1')
    })

    it('1.4-UNIT-047: main area should have flex column layout', () => {
      render(<AppShell />)
      const main = screen.getByRole('main', { name: 'Chat conversation' })
      expect(main).toHaveClass('flex')
      expect(main).toHaveClass('flex-col')
    })
  })

  describe('Sidebar placement', () => {
    it('1.4-UNIT-049: sidebar should be first child (left side)', () => {
      render(<AppShell />)
      const shell = screen.getByTestId('app-shell')
      const firstChild = shell.firstElementChild
      expect(firstChild).toHaveAttribute('data-testid', 'sidebar')
    })
  })

  describe('Story 1.5 integration: ChatColumn', () => {
    it('1.5-INT-001a: should render ChatColumn as sibling to Sidebar', () => {
      render(<AppShell />)
      // Story 1.17: Sidebar now uses <nav aria-label="Main navigation"> for navigation landmark
      expect(screen.getByRole('navigation', { name: 'Main navigation' })).toBeInTheDocument()
      // ChatColumn exists as main content
      expect(screen.getByRole('main', { name: 'Chat conversation' })).toBeInTheDocument()
    })

    it('1.5-INT-001b: should position ChatColumn after Sidebar in flex container', () => {
      render(<AppShell />)
      const sidebar = screen.getByTestId('sidebar')
      const chatColumn = screen.getByRole('main', { name: 'Chat conversation' })
      // ChatColumn is wrapped in a flex container div, so it's nested one level deeper
      // Verify the structure: app-shell > [sidebar, wrapper > chatColumn]
      const appShell = screen.getByTestId('app-shell')
      expect(sidebar.parentElement).toBe(appShell)
      // ChatColumn should live within the main content wrapper after Sidebar.
      expect(appShell).toContainElement(chatColumn)
    })

    it('should render ChatColumn with ChatInput', () => {
      render(<AppShell />)
      const chatInput = screen.getByRole('textbox', { name: 'Chat input' })
      expect(chatInput).toBeInTheDocument()
    })

    it('should render ChatColumn with MessageArea', () => {
      render(<AppShell />)
      const messageArea = screen.getByTestId('message-area')
      expect(messageArea).toBeInTheDocument()
    })
  })

  describe('Resizable canvas from full-page views', () => {
    /**
     * Helper to override mock store state for resizable canvas tests.
     * Mutates the vi.fn mock implementations so the component receives
     * the desired state when it calls useLayoutStore / useCanvasStore.
     */
    function setMockStoreState(overrides: {
      viewMode?: string
      isCanvasOpen?: boolean
      isCanvasFullscreen?: boolean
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
    }

    it('gallery renders inside PanelGroup when canvas is open', async () => {
      setMockStoreState({ viewMode: 'gallery', isCanvasOpen: true })
      render(<AppShell />)

      const panelGroup = screen.getByTestId('panel-group')
      expect(panelGroup).toBeInTheDocument()

      // CanvasGallery is lazy-loaded — wait for Suspense to resolve
      const gallery = await screen.findByTestId('canvas-gallery')
      expect(gallery).toBeInTheDocument()
      expect(panelGroup.contains(gallery)).toBe(true)
    })

    it('canvas-app does NOT render inside PanelGroup', async () => {
      // canvas-app is isFullPageMode — it bypasses the resizable Group entirely
      setMockStoreState({ viewMode: 'canvas-app', isCanvasOpen: true })
      render(<AppShell />)

      // PanelGroup should NOT be rendered (isFullPageMode = true)
      expect(screen.queryByTestId('panel-group')).not.toBeInTheDocument()

      // CanvasAppView is lazy-loaded — wait for Suspense to resolve
      const canvasApp = await screen.findByTestId('canvas-app-view')
      expect(canvasApp).toBeInTheDocument()
    })

    it('left panel minSize is 40 for full-page views, 20 for chat', () => {
      // Full-page left-panel view: gallery with canvas open
      setMockStoreState({ viewMode: 'gallery', isCanvasOpen: true })
      const { unmount } = render(<AppShell />)

      const chatPanelFP = screen.getByTestId('panel-chat')
      expect(chatPanelFP).toHaveAttribute('data-min-size', '40')
      unmount()

      // Chat view: minSize should be 20
      setMockStoreState({ viewMode: 'chat', isCanvasOpen: true })
      render(<AppShell />)

      const chatPanelChat = screen.getByTestId('panel-chat')
      expect(chatPanelChat).toHaveAttribute('data-min-size', '20')
    })

    it('canvas panel minSize is 30 for full-page views, 50 for chat', () => {
      // Full-page view: gallery with canvas open
      setMockStoreState({ viewMode: 'gallery', isCanvasOpen: true })
      const { unmount } = render(<AppShell />)

      const canvasPanelFP = screen.getByTestId('panel-canvas')
      expect(canvasPanelFP).toHaveAttribute('data-min-size', '30')
      unmount()

      // Chat view: minSize should be 50
      setMockStoreState({ viewMode: 'chat', isCanvasOpen: true })
      render(<AppShell />)

      const canvasPanelChat = screen.getByTestId('panel-canvas')
      expect(canvasPanelChat).toHaveAttribute('data-min-size', '50')
    })
  })
})
