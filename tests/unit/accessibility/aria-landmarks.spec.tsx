/**
 * ARIA Landmarks Tests
 * Story 1.17: Accessibility Foundation - ARIA Landmarks
 *
 * Test IDs: 1.17-UNIT-030 through 1.17-UNIT-039
 *
 * Requirements:
 * - <nav aria-label="Main navigation"> for sidebar
 * - <main aria-label="Chat conversation"> for chat
 * - <aside aria-label="Canvas panel"> for canvas
 *
 * NOTE: These tests mock DatabaseProvider to avoid database initialization.
 * AppShell uses useSessionLoader which depends on useDatabaseStatus.
 */

import React from 'react'
import { describe, it, expect, vi, beforeAll } from 'vitest'
import { render, screen } from '@testing-library/react'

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
vi.mock('@/stores/billingStore', () => ({
  useBillingStore: vi.fn((selector?: unknown) => {
    const s = {
      data: { subscription: { subscribed: true } },
      fetchUsage: vi.fn(),
      startBalancePolling: vi.fn(),
      stopBalancePolling: vi.fn(),
    }
    return typeof selector === 'function' ? (selector as (state: typeof s) => unknown)(s) : s
  }),
}))

// Mock layout store for sidebar collapse/expand state
vi.mock('@/stores/layoutStore', () => ({
  isCanvasSuppressedView: vi.fn(() => false),
  useLayoutStore: vi.fn((selector?: unknown) => {
    const s = {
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
      toggleContextSidebar: vi.fn(),
    }
    return typeof selector === 'function' ? (selector as (state: typeof s) => unknown)(s) : s
  }),
}))

// Mock react-resizable-panels (uses browser APIs not available in test)
vi.mock('react-resizable-panels', () => ({
  Group: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Panel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Separator: () => <div data-testid="resize-handle" />,
  useDefaultLayout: () => ({ defaultLayout: undefined, onLayoutChanged: vi.fn() }),
  useGroupRef: () => ({ current: null }),
}))

// Mock SignInScreen
vi.mock('@/components/auth/SignInScreen', () => ({
  SignInScreen: () => <div data-testid="sign-in-screen">Sign In</div>,
}))

// Mock stores needed by AppShell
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

// Mock hooks
vi.mock('@/hooks', () => ({
  useStreamingMachineWrapper: vi.fn(() => ({
    streamingRef: { current: { state: 'idle', messages: [], send: vi.fn() } },
    send: vi.fn(),
    state: 'idle',
    messages: [],
    isStreaming: false,
  })),
  useBreakpoint: vi.fn(() => ({
    isMobile: false,
    isTablet: false,
    isLaptop: true,
    isDesktop: true,
  })),
}))

vi.mock('@/hooks/useSessionLoader', () => ({
  useSessionLoader: vi.fn(),
}))

vi.mock('@/hooks/useCanvasToolInterceptor', () => ({
  useCanvasToolInterceptor: vi.fn(),
}))


vi.mock('@/hooks/useHeartbeatAlerts', () => ({
  useHeartbeatAlerts: vi.fn(),
}))

vi.mock('@/hooks/useUpdateChecker', () => ({
  useUpdateChecker: vi.fn(() => ({ updateAvailable: false })),
}))

vi.mock('@/lib/ipc/conversation', () => ({
  loadConversation: vi.fn().mockResolvedValue(null),
  saveConversation: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/ipc/session', () => ({
  getProjectSessionCounts: vi.fn().mockResolvedValue([]),
}))

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

import { AppShell } from '@/components/layout/AppShell'
import { Sidebar } from '@/components/sidebar/Sidebar'
import { ChatColumn } from '@/components/chat/ChatColumn'
import { CanvasColumn } from '@/components/canvas/CanvasColumn'
import { createMockStreamingMachineReturn } from '../../helpers/mock-streaming-machine'

// Mock streaming machine for ChatColumn tests
const mockStreamingMachine = createMockStreamingMachineReturn()

// Mock window.matchMedia for responsive hooks (desktop breakpoint)
beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
})

// Mock stores to control state
vi.mock('@/stores/canvasStore', () => ({
  useCanvasStore: vi.fn((selector) => {
    const state = {
      isCanvasOpen: true,
      closeCanvas: vi.fn(),
      openTabs: [],
      activeTabId: null,
      switchTab: vi.fn(),
      removeTab: vi.fn(),
      openToolPanel: vi.fn(),
      isCanvasFullscreen: false,
      toggleCanvasFullscreen: vi.fn(),
    }
    return selector(state)
  }),
}))

describe('Story 1.17: ARIA Landmarks', () => {
  describe('AppShell landmarks integration', () => {
    // TODO: AppShell renders a loading spinner without full provider setup
    // (VaultProvider, DatabaseProvider, AuthProvider). These integration-level
    // landmark checks need either a complete provider wrapper or Playwright E2E.
    // The individual component tests below (Sidebar, ChatColumn, CanvasColumn)
    // cover the same ARIA landmark requirements at the unit level.
    it.skip('1.17-UNIT-030: should have nav landmark with "Main navigation" label', () => {
      render(<AppShell />)
      const nav = screen.getByRole('navigation', { name: 'Main navigation' })
      expect(nav).toBeInTheDocument()
    })

    it.skip('1.17-UNIT-031: should have main landmark with "Chat conversation" label', () => {
      render(<AppShell />)
      const main = screen.getByRole('main', { name: 'Chat conversation' })
      expect(main).toBeInTheDocument()
    })

    it.skip('1.17-UNIT-032: should have complementary landmark with "Canvas panel" label', () => {
      render(<AppShell />)
      const aside = screen.getByRole('complementary', { name: 'Canvas panel' })
      expect(aside).toBeInTheDocument()
    })
  })

  describe('Sidebar navigation landmark', () => {
    it('1.17-UNIT-033: Sidebar should use nav element with aria-label', () => {
      render(<Sidebar />)
      const nav = screen.getByRole('navigation', { name: 'Main navigation' })
      expect(nav).toBeInTheDocument()
      expect(nav.tagName.toLowerCase()).toBe('nav')
    })

    it('1.17-UNIT-034: Sidebar overlay mode should have aria-label "Main navigation"', () => {
      render(<Sidebar isOverlay={true} isOverlayOpen={true} />)
      const nav = screen.getByRole('navigation', { name: 'Main navigation' })
      expect(nav).toBeInTheDocument()
    })

    it('1.17-UNIT-035: Sidebar collapsed mode should maintain aria-label', () => {
      render(<Sidebar isCollapsed={true} />)
      const nav = screen.getByRole('navigation', { name: 'Main navigation' })
      expect(nav).toBeInTheDocument()
    })
  })

  describe('ChatColumn main landmark', () => {
    it('1.17-UNIT-036: ChatColumn should use main element', () => {
      render(<ChatColumn streamingMachine={mockStreamingMachine} />)
      const main = screen.getByRole('main')
      expect(main).toBeInTheDocument()
      expect(main.tagName.toLowerCase()).toBe('main')
    })

    it('1.17-UNIT-037: ChatColumn should have aria-label "Chat conversation"', () => {
      render(<ChatColumn streamingMachine={mockStreamingMachine} />)
      const main = screen.getByRole('main', { name: 'Chat conversation' })
      expect(main).toBeInTheDocument()
    })
  })

  describe('CanvasColumn complementary landmark', () => {
    it('1.17-UNIT-038: CanvasColumn should use aside element', () => {
      render(<CanvasColumn />)
      const aside = screen.getByRole('complementary')
      expect(aside).toBeInTheDocument()
      expect(aside.tagName.toLowerCase()).toBe('aside')
    })

    it('1.17-UNIT-039: CanvasColumn should have aria-label "Canvas panel"', () => {
      render(<CanvasColumn />)
      const aside = screen.getByRole('complementary', { name: 'Canvas panel' })
      expect(aside).toBeInTheDocument()
    })
  })
})
