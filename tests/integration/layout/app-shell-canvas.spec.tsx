/**
 * AppShell + Canvas Integration Tests
 * Story 1.6: Canvas Column Placeholder
 *
 * Tests for the integration of CanvasColumn into AppShell layout.
 *
 * NOTE: These tests mock DatabaseProvider to avoid database initialization.
 * AppShell uses useSessionLoader which depends on useDatabaseStatus.
 */

import React from 'react'
import { describe, test, expect, beforeEach, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

// AppShell provider/guard mocks (vault, para, config guard, streaming)
import { mockAppConfigGuard, mockKillSwitchOverlay, mockUpdateRequiredOverlay,
         mockVaultProvider, mockParaProvider, mockStreamingProvider } from '../../helpers/appshell-mocks'

vi.mock('@/hooks/useAppConfigGuard', () => mockAppConfigGuard())
vi.mock('@/components/modals/KillSwitchOverlay', () => mockKillSwitchOverlay())
vi.mock('@/components/modals/UpdateRequiredOverlay', () => mockUpdateRequiredOverlay())
vi.mock('@/components/providers/VaultProvider', () => mockVaultProvider())
vi.mock('@/components/providers/ParaProvider', () => mockParaProvider())
vi.mock('@/components/providers/StreamingProvider', () => mockStreamingProvider())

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

// Mock next/navigation for SidebarProfileBar
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}))

// Mock auth store for SidebarProfileBar
vi.mock('@/stores/authStore', () => ({
  useAuthStore: vi.fn((selector?: unknown) => {
    const s = { user: { uid: 'u1', email: 'test@test.com', displayName: 'Test User', photoURL: null }, loading: false, error: null, idToken: 'tok', setUser: vi.fn(), setLoading: vi.fn(), setError: vi.fn(), setIdToken: vi.fn(), signOut: vi.fn() }
    return typeof selector === 'function' ? (selector as (state: typeof s) => unknown)(s) : s
  }),
}))

// Mock billing store for SidebarProfileBar tier label
vi.mock('@/stores/billingStore', () => {
  const state = {
    data: { subscription: { subscribed: true } },
    fetchUsage: vi.fn(),
    startBalancePolling: vi.fn(),
    stopBalancePolling: vi.fn(),
  }
  return {
    useBillingStore: Object.assign(
      vi.fn((selector?: unknown) =>
        typeof selector === 'function' ? (selector as (store: typeof state) => unknown)(state) : state
      ),
      { getState: () => state }
    ),
  }
})

// Mock react-resizable-panels (uses browser APIs not available in test)
vi.mock('react-resizable-panels', () => ({
  Group: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Panel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Separator: () => <div data-testid="resize-handle" />,
  useDefaultLayout: () => ({ defaultLayout: undefined, onLayoutChanged: vi.fn() }),
  useGroupRef: () => ({ current: null }),
}))

vi.mock('@/components/auth/SignInScreen', () => ({
  SignInScreen: () => <div data-testid="sign-in-screen">Sign In</div>,
}))

// Onboarding gate — passthrough for layout tests
vi.mock('@/components/onboarding/OnboardingGate', () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))


// Activation gate — always activated for layout tests
vi.mock('@/stores/activationStore', () => ({
  useActivationStore: vi.fn((selector?: unknown) => {
    const s = { isActivated: true, accessCode: 'TEST-CODE', checkActivation: vi.fn(), activate: vi.fn(), reset: vi.fn() }
    return typeof selector === 'function' ? (selector as (state: typeof s) => unknown)(s) : s
  }),
}))

vi.mock('@/stores/layoutStore', () => {
  const state = {
    isSidebarOverlayOpen: false, closeSidebarOverlay: vi.fn(), toggleSidebarOverlay: vi.fn(),
    isSidebarManuallyCollapsed: false, isContextSidebarCollapsed: true,
    viewMode: 'chat' as const, setViewMode: vi.fn(), toggleSidebar: vi.fn(),
    expandSidebar: vi.fn(), collapseSidebar: vi.fn(), toggleContextSidebar: vi.fn(),
    collapseContextSidebar: vi.fn(), expandContextSidebar: vi.fn(),
  }
  return {
    isCanvasSuppressedView: vi.fn(() => false),
    useLayoutStore: Object.assign(
      vi.fn((selector?: unknown) =>
        typeof selector === 'function' ? (selector as (store: typeof state) => unknown)(state) : state
      ),
      { getState: () => state }
    ),
  }
})

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: vi.fn((selector?: unknown) => {
    const s = { activeSession: null, sessions: [], setActiveSession: vi.fn(), clearSessionSdkId: vi.fn() }
    return typeof selector === 'function' ? (selector as (state: typeof s) => unknown)(s) : s
  }),
}))

vi.mock('@/stores/projectStore', () => ({
  useProjectStore: vi.fn((selector?: unknown) => {
    const s = { allProjects: [], currentProjectId: null, isViewingProjectLanding: false, error: null, setCurrentProjectId: vi.fn(), loadAllProjects: vi.fn() }
    return typeof selector === 'function' ? (selector as (state: typeof s) => unknown)(s) : s
  }),
}))

vi.mock('@/stores/commandCenterStore', () => ({
  useCommandCenterStore: vi.fn((selector?: unknown) => {
    const s = { isOpen: false, open: vi.fn(), close: vi.fn(), pendingAskUsers: [] as unknown[] }
    return typeof selector === 'function' ? (selector as (state: typeof s) => unknown)(s) : s
  }),
}))

vi.mock('@/stores/pendingPromptStore', () => ({
  usePendingPromptStore: vi.fn((selector?: unknown) => {
    const s = { pendingPrompt: null, setPendingPrompt: vi.fn(), clearPendingPrompt: vi.fn() }
    return typeof selector === 'function' ? (selector as (state: typeof s) => unknown)(s) : s
  }),
}))

vi.mock('@/hooks', () => ({
  useStreamingMachineWrapper: vi.fn(() => ({
    streamingRef: { current: { state: 'idle', messages: [], send: vi.fn() } },
    send: vi.fn(), state: 'idle', messages: [], isStreaming: false,
  })),
  useBreakpoint: vi.fn(() => ({ isMobile: false, isTablet: false, isLaptop: true, isDesktop: true })),
}))

vi.mock('@/hooks/useSessionLoader', () => ({ useSessionLoader: vi.fn() }))
vi.mock('@/hooks/useCanvasToolInterceptor', () => ({ useCanvasToolInterceptor: vi.fn() }))
vi.mock('@/hooks/useHeartbeatAlerts', () => ({ useHeartbeatAlerts: vi.fn() }))
vi.mock('@/hooks/useUpdateChecker', () => ({ useUpdateChecker: vi.fn(() => ({ updateAvailable: false })) }))
vi.mock('@/lib/ipc/conversation', () => ({ loadConversation: vi.fn().mockResolvedValue(null), saveConversation: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/ipc/session', () => ({ getProjectSessionCounts: vi.fn().mockResolvedValue([]) }))
vi.mock('@/lib/logger', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }, default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { AppShell } from '@/components/layout/AppShell'
import { useCanvasStore } from '@/stores/canvasStore'

/**
 * Helper to find the canvas element (which has aria-hidden when closed)
 * Since aria-hidden makes the name not computable, we find by role and filter
 * Story 1.17: Updated to use "Canvas panel" aria-label
 */
const getCanvasElement = () => {
  const complementaryElements = screen.getAllByRole('complementary', { hidden: true })
  const canvas = complementaryElements.find(el => el.getAttribute('aria-label') === 'Canvas panel')
  if (!canvas) throw new Error('Canvas element not found')
  return canvas
}

describe('AppShell + Canvas Integration', () => {
  // Reset store state before each test
  beforeEach(() => {
    useCanvasStore.setState({ isCanvasOpen: false })
  })

  test('1.6-INT-003: AppShell includes CanvasColumn', () => {
    render(<AppShell />)

    // Canvas should be present (hidden by default)
    // Story 1.17: Updated to use "Canvas panel" aria-label
    const canvas = getCanvasElement()
    expect(canvas).toBeInTheDocument()
    expect(canvas).toHaveAttribute('aria-label', 'Canvas panel')
  })

  test('AppShell renders all three columns', () => {
    render(<AppShell />)

    // Should have the app shell container
    const appShell = screen.getByTestId('app-shell')
    expect(appShell).toBeInTheDocument()
    expect(appShell).toHaveClass('flex')

    // Should have sidebar navigation
    // Story 1.17: Updated to use "Main navigation" aria-label
    const sidebar = screen.getByRole('navigation', { name: 'Main navigation' })
    expect(sidebar).toBeInTheDocument()

    // Should have main content area (chat)
    // Story 1.17: Updated to use <main> with "Chat conversation" aria-label
    const main = screen.getByRole('main', { name: 'Chat conversation' })
    expect(main).toBeInTheDocument()

    // Should have canvas
    const canvas = getCanvasElement()
    expect(canvas).toBeInTheDocument()
  })

  test('Canvas is hidden by default in AppShell', () => {
    render(<AppShell />)

    const canvas = getCanvasElement()
    // Canvas uses slide animation (translate-x-full) instead of width animation
    expect(canvas).toHaveClass('translate-x-full')
    expect(canvas).toHaveAttribute('aria-hidden', 'true')
  })

  test('Canvas width does not affect layout when hidden', () => {
    render(<AppShell />)

    const appShell = screen.getByTestId('app-shell')
    const canvas = getCanvasElement()

    // Canvas always has fixed width (w-canvas) but is hidden off-screen
    expect(canvas).toHaveClass('w-canvas')
    expect(canvas).toHaveClass('translate-x-full')

    // AppShell should still render properly
    expect(appShell).toHaveClass('flex')
    expect(appShell).toHaveClass('h-screen')
  })
})
