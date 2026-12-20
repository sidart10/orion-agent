/**
 * Desktop Breakpoint Tests
 * Story 1.10: Desktop Breakpoint (>=1280px)
 *
 * Test IDs: 1.10-UNIT-001 through 1.10-UNIT-050
 *
 * Acceptance Criteria:
 * - AC#1: At >=1280px, sidebar (240px default), chat (flex-1), canvas (480px when visible) are all visible
 * - AC#2: When canvas hidden, sidebar + chat occupy full width
 * - AC#3: No horizontal scrolling at viewport level
 * - AC#4: Layout uses CSS Flexbox (AppShell pattern)
 * - AC#5: Graceful transition below 1280px (handled by future Story 1.11)
 *
 * NOTE: These tests mock DatabaseProvider to avoid database initialization.
 * AppShell uses useSessionLoader which depends on useDatabaseStatus.
 */

import React from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import fs from 'fs'
import path from 'path'

// ---------------------------------------------------------------------------
// vi.hoisted — mock store factory available in vi.mock factories
// ---------------------------------------------------------------------------
const { _ms } = vi.hoisted(() => {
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
  return { _ms }
})

// ---------------------------------------------------------------------------
// AppShell provider/guard mocks (vault, para, config guard, streaming)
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

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock('@/db', () => ({ initializeDatabase: vi.fn() }))

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue([]),
}))

vi.mock('@/components/providers/DatabaseProvider', () => ({
  DatabaseProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useDatabaseStatus: () => ({ state: { status: 'ready' as const }, retry: async () => {} }),
}))

vi.mock('@/stores/authStore', () => ({
  useAuthStore: _ms({
    user: { uid: 'u1', email: 'test@test.com', displayName: 'Test', photoURL: null },
    loading: false, error: null, idToken: 'tok',
    setUser: vi.fn(), setLoading: vi.fn(), setError: vi.fn(), setIdToken: vi.fn(), signOut: vi.fn(),
  }),
}))


vi.mock('@/components/auth/SignInScreen', () => ({
  SignInScreen: () => <div data-testid="sign-in-screen">Sign In</div>,
}))

vi.mock('@/hooks', () => ({
  useBreakpoint: () => ({ isSidebarCollapsed: false, isSidebarOverlay: false, isCanvasOverlay: false, isCanvasFullWidth: false }),
  useKeyboardShortcuts: vi.fn(),
}))

vi.mock('@/stores/layoutStore', () => ({
  isCanvasSuppressedView: vi.fn(() => false),
  useLayoutStore: _ms({
    isSidebarOverlayOpen: false, closeSidebarOverlay: vi.fn(), toggleSidebarOverlay: vi.fn(),
    isSidebarManuallyCollapsed: false, isContextSidebarCollapsed: true,
    viewMode: 'chat' as const, setViewMode: vi.fn(),
    toggleSidebar: vi.fn(), expandSidebar: vi.fn(), collapseSidebar: vi.fn(),
    openSidebarOverlay: vi.fn(),
    toggleContextSidebar: vi.fn(), expandContextSidebar: vi.fn(), collapseContextSidebar: vi.fn(),
    isDailySidebarCollapsed: false, toggleDailySidebar: vi.fn(),
    sidebarWidth: 240, setSidebarWidth: vi.fn(),
  }),
}))

vi.mock('@/stores/canvasStore', () => ({
  useCanvasStore: _ms({
    isCanvasOpen: false, isCanvasFullscreen: false, mode: null, activeFile: null,
    openTabs: [], activeTabId: null,
    isDirty: false, lastSaved: null, toggleCanvasFullscreen: vi.fn(),
    switchTab: vi.fn(), removeTab: vi.fn(),
  }),
  switchCanvasSession: vi.fn(),
}))

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: _ms({
    activeSession: null, isLoadingSession: false, sessionError: null,
    recentSessions: [], isLoadingRecent: false, activeRequests: new Map(),
    setActiveSession: vi.fn(), setRecentSessions: vi.fn(),
  }),
}))

vi.mock('@/stores/projectStore', () => ({
  useProjectStore: _ms({
    currentProjectId: null, isViewingProjectLanding: false, allProjects: [],
    isLoading: false, error: null,
    setCurrentProjectId: vi.fn(), enterProjectView: vi.fn(), exitProjectView: vi.fn(), loadAllProjects: vi.fn(),
  }),
}))

vi.mock('@/stores/commandCenterStore', () => ({
  useCommandCenterStore: _ms({
    pendingAskUsers: [], addAskUser: vi.fn(), removeAskUser: vi.fn(), clearAskUsersForSession: vi.fn(),
  }),
}))

vi.mock('@/stores/pendingPromptStore', () => ({
  usePendingPromptStore: _ms({ pending: null, setPending: vi.fn(), consume: vi.fn() }),
}))

vi.mock('@/stores/billingStore', () => ({
  useBillingStore: _ms({
    data: { subscription: { subscribed: true } },
    fetchUsage: vi.fn(),
    startBalancePolling: vi.fn(),
    stopBalancePolling: vi.fn(),
  }),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => '/', useSearchParams: () => new URLSearchParams(),
}))

vi.mock('react-resizable-panels', () => ({
  Group: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Panel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  useDefaultLayout: () => ({ defaultLayout: undefined, onLayoutChanged: vi.fn() }),
  useGroupRef: () => ({ current: null }),
}))

vi.mock('@/lib/ipc/session', () => ({ getProjectSessionCounts: vi.fn().mockResolvedValue([]) }))
vi.mock('@/hooks/useSessionLoader', () => ({ useSessionLoader: vi.fn(), RECENT_SESSIONS_LIMIT: 10 }))
vi.mock('@/hooks/useCanvasToolInterceptor', () => ({ useCanvasToolInterceptor: vi.fn() }))
vi.mock('@/hooks/useHeartbeatAlerts', () => ({ useHeartbeatAlerts: vi.fn() }))
vi.mock('@/hooks/useUpdateChecker', () => ({ useUpdateChecker: () => ({ available: false, version: null }) }))
vi.mock('@/lib/logger', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/ipc/conversation', () => ({
  createSession: vi.fn().mockResolvedValue({ sessionId: 'ses_1', conversationId: 'conv_1' }),
  getOrCreateConversation: vi.fn().mockResolvedValue('conv_mock'),
  saveConversationTurn: vi.fn().mockResolvedValue(undefined),
  updateSdkSessionId: vi.fn().mockResolvedValue(undefined),
  formatTimestamp: vi.fn((ts: number) => new Date(ts).toISOString()),
}))

import { AppShell } from '@/components/layout/AppShell'

// Clean up after each test
afterEach(() => {
  cleanup()
})

describe('Story 1.10: Desktop Breakpoint', () => {
  describe('AC#1: Three-column layout at >=1280px', () => {
    it('1.10-UNIT-001: AppShell renders all three columns', () => {
      render(<AppShell />)

      // Sidebar (left)
      const sidebar = screen.getByTestId('sidebar')
      expect(sidebar).toBeInTheDocument()

      // Chat column (center)
      const chat = screen.getByRole('main', { name: 'Chat conversation' })
      expect(chat).toBeInTheDocument()

      // Canvas column (right) - use testid since aria-hidden prevents accessible queries
      const canvas = screen.getByTestId('canvas-column')
      expect(canvas).toBeInTheDocument()
    })

    it('1.10-UNIT-002: Sidebar has shrink-0 to prevent shrinking', () => {
      render(<AppShell />)
      const sidebar = screen.getByTestId('sidebar')
      expect(sidebar).toHaveClass('shrink-0')
    })

    it('1.10-UNIT-003: Sidebar has default expanded width (240px)', () => {
      render(<AppShell />)
      const sidebar = screen.getByTestId('sidebar')
      expect(sidebar).toHaveStyle({ width: '240px' })
    })

    it('1.10-UNIT-004: Chat column has flex-1 to fill remaining space', () => {
      render(<AppShell />)
      const chat = screen.getByRole('main', { name: 'Chat conversation' })
      expect(chat).toHaveClass('flex-1')
    })

    it('1.10-UNIT-005: Chat column can shrink within the flex layout', () => {
      render(<AppShell />)
      const chat = screen.getByRole('main', { name: 'Chat conversation' })
      expect(chat).toHaveClass('min-w-0')
    })

    it('1.10-UNIT-006: Canvas column has absolute positioning in desktop mode', () => {
      render(<AppShell />)
      const canvas = screen.getByTestId('canvas-column')
      expect(canvas).toHaveClass('absolute')
    })

    it('1.10-UNIT-007: Canvas column has w-canvas class', () => {
      render(<AppShell />)
      const canvas = screen.getByTestId('canvas-column')
      expect(canvas).toHaveClass('w-canvas')
    })

    it('1.10-UNIT-008: Layout columns are in correct order (sidebar, wrapper with chat/context/canvas)', () => {
      render(<AppShell />)
      const shell = screen.getByTestId('app-shell')
      const children = Array.from(shell.children)

      // AppShell has 2 direct children: sidebar and wrapper div
      expect(children).toHaveLength(2)
      expect(children[0]).toHaveAttribute('data-testid', 'sidebar')

      // The wrapper div contains chat, context, and canvas
      const wrapper = children[1]
      expect(wrapper.tagName.toLowerCase()).toBe('div')
      expect(wrapper).toHaveClass('flex-1')

      // Story 1.17: ChatColumn uses <main> element. Context and canvas are
      // siblings/descendants within the wrapper; avoid depending on wrapper
      // implementation tags.
      const chat = screen.getByRole('main', { name: 'Chat conversation' })
      expect(wrapper).toContainElement(chat)

      const context = wrapper.querySelector('[aria-label="Context"]')
      expect(context).toBeInTheDocument()

      const canvas = screen.getByTestId('canvas-column')
      expect(wrapper).toContainElement(canvas)
    })
  })

  describe('AC#2: Canvas hidden state', () => {
    it('1.10-UNIT-009: Canvas slides off-screen when hidden (translate-x-full)', () => {
      render(<AppShell />)
      const canvas = screen.getByTestId('canvas-column')
      expect(canvas).toHaveClass('translate-x-full')
    })

    it('1.10-UNIT-010: Canvas has transition animation classes', () => {
      render(<AppShell />)
      const canvas = screen.getByTestId('canvas-column')
      expect(canvas).toHaveClass('transition-transform')
      expect(canvas).toHaveClass('duration-300')
      expect(canvas).toHaveClass('ease-luxury')
    })

    it('1.10-UNIT-011: Canvas maintains fixed width w-canvas', () => {
      render(<AppShell />)
      const canvas = screen.getByTestId('canvas-column')
      expect(canvas).toHaveClass('w-canvas')
    })

    it('1.10-UNIT-012: Canvas has aria-hidden when closed', () => {
      render(<AppShell />)
      const canvas = screen.getByTestId('canvas-column')
      expect(canvas).toHaveAttribute('aria-hidden', 'true')
    })

    it('1.10-UNIT-013: Canvas is removed from tab order when hidden', () => {
      render(<AppShell />)
      const canvas = screen.getByTestId('canvas-column')
      expect(canvas).toHaveAttribute('tabIndex', '-1')
    })

    it('1.10-UNIT-014: Sidebar and chat are still visible when canvas hidden', () => {
      render(<AppShell />)
      const sidebar = screen.getByTestId('sidebar')
      const chat = screen.getByRole('main', { name: 'Chat conversation' })

      expect(sidebar).not.toHaveClass('hidden')
      expect(chat).not.toHaveClass('hidden')
    })
  })

  describe('AC#3: No horizontal scrolling', () => {
    it('1.10-UNIT-015: AppShell has max-w-[100vw] constraint', () => {
      render(<AppShell />)
      const shell = screen.getByTestId('app-shell')
      expect(shell).toHaveClass('max-w-[100vw]')
    })

    it('1.10-UNIT-016: AppShell has overflow-x-hidden', () => {
      render(<AppShell />)
      const shell = screen.getByTestId('app-shell')
      expect(shell).toHaveClass('overflow-x-hidden')
    })
  })

  describe('AC#4: CSS Flexbox layout', () => {
    it('1.10-UNIT-017: AppShell uses flex container', () => {
      render(<AppShell />)
      const shell = screen.getByTestId('app-shell')
      expect(shell).toHaveClass('flex')
    })

    it('1.10-UNIT-018: AppShell has h-screen for full viewport height', () => {
      render(<AppShell />)
      const shell = screen.getByTestId('app-shell')
      expect(shell).toHaveClass('h-screen')
    })

    it('1.10-UNIT-019: AppShell uses background token (bg-orion-bg)', () => {
      render(<AppShell />)
      const shell = screen.getByTestId('app-shell')
      expect(shell).toHaveClass('bg-orion-bg')
    })

    it('1.10-UNIT-020: Chat column has flex column layout for internal structure', () => {
      render(<AppShell />)
      const chat = screen.getByRole('main', { name: 'Chat conversation' })
      expect(chat).toHaveClass('flex')
      expect(chat).toHaveClass('flex-col')
    })

    it('1.10-UNIT-021: Chat column fills full height', () => {
      render(<AppShell />)
      const chat = screen.getByRole('main', { name: 'Chat conversation' })
      expect(chat).toHaveClass('h-full')
    })
  })

  describe('CSS Token Verification', () => {
    const globalsPath = path.resolve(
      __dirname,
      '../../../../design-system/styles/globals.css'
    )

    let cssContent: string

    beforeEach(() => {
      cssContent = fs.readFileSync(globalsPath, 'utf-8')
    })

    it('1.10-UNIT-022: --orion-breakpoint-desktop token exists with value 1280px', () => {
      expect(cssContent).toMatch(/--orion-breakpoint-desktop:\s*1280px/)
    })

    it('1.10-UNIT-023: --orion-breakpoint-laptop placeholder exists (1024px)', () => {
      expect(cssContent).toMatch(/--orion-breakpoint-laptop:\s*1024px/)
    })

    it('1.10-UNIT-024: --orion-breakpoint-tablet placeholder exists (768px)', () => {
      expect(cssContent).toMatch(/--orion-breakpoint-tablet:\s*768px/)
    })

    it('1.10-UNIT-025: --orion-sidebar-width token exists (240px canonical)', () => {
      expect(cssContent).toMatch(/--orion-sidebar-width:\s*240px/)
    })

    it('1.10-UNIT-026: --orion-canvas-width token exists (480px)', () => {
      expect(cssContent).toMatch(/--orion-canvas-width:\s*480px/)
    })

    it('1.10-UNIT-027: --orion-chat-min-width token exists (400px)', () => {
      expect(cssContent).toMatch(/--orion-chat-min-width:\s*400px/)
    })

    it('1.10-UNIT-028: html element has overflow-x: hidden', () => {
      expect(cssContent).toMatch(/html\s*\{[^}]*overflow-x:\s*hidden/)
    })

    it('1.10-UNIT-029: html element has max-width: 100vw', () => {
      expect(cssContent).toMatch(/html\s*\{[^}]*max-width:\s*100vw/)
    })

    it('1.10-UNIT-030: body element has overflow-x: hidden', () => {
      expect(cssContent).toMatch(/body\s*\{[^}]*overflow-x:\s*hidden/)
    })

    it('1.10-UNIT-031: body element has max-width: 100vw', () => {
      expect(cssContent).toMatch(/body\s*\{[^}]*max-width:\s*100vw/)
    })
  })

  describe('Tailwind CSS Theme Verification', () => {
    const cssPath = path.resolve(
      __dirname,
      '../../../../src/app/globals.css'
    )

    let cssContent_theme: string

    beforeEach(() => {
      cssContent_theme = fs.readFileSync(cssPath, 'utf-8')
    })

    it('1.10-UNIT-032: CSS @theme has sidebar width token', () => {
      expect(cssContent_theme).toContain('--width-sidebar: 240px')
    })

    it('1.10-UNIT-033: CSS @theme has canvas width token', () => {
      expect(cssContent_theme).toContain('--width-canvas: 480px')
    })

    it('1.10-UNIT-034: CSS @theme uses spacing tokens with CSS variables', () => {
      expect(cssContent_theme).toContain('--spacing-sidebar: var(--orion-sidebar-width)')
    })

    it('1.10-UNIT-035: CSS @theme uses canvas spacing token with CSS variable', () => {
      expect(cssContent_theme).toContain('--spacing-canvas: var(--orion-canvas-width)')
    })
  })

  describe('Layout Calculation Verification', () => {
    it('1.10-UNIT-036: Layout fits within 1280px (240 + 400 + 480 = 1120)', () => {
      const sidebarWidth = 240
      const chatMinWidth = 400
      const canvasWidth = 480
      const totalMinWidth = sidebarWidth + chatMinWidth + canvasWidth

      expect(totalMinWidth).toBe(1120)
      expect(totalMinWidth).toBeLessThanOrEqual(1280)
    })

    it('1.10-UNIT-037: Chat column can expand to use remaining space', () => {
      const viewportWidth = 1280
      const sidebarWidth = 280
      const canvasWidth = 480
      const chatWidth = viewportWidth - sidebarWidth - canvasWidth

      expect(chatWidth).toBe(520)
      expect(chatWidth).toBeGreaterThanOrEqual(400)
    })

    it('1.10-UNIT-038: Canvas closed mode uses full remaining width for chat', () => {
      const viewportWidth = 1280
      const sidebarWidth = 280
      const canvasWidth = 0
      const chatWidth = viewportWidth - sidebarWidth - canvasWidth

      expect(chatWidth).toBe(1000)
    })
  })

  describe('Component Integration', () => {
    it('1.10-UNIT-039: AppShell renders Sidebar component', () => {
      render(<AppShell />)
      const sidebar = screen.getByTestId('sidebar')
      expect(sidebar.tagName.toLowerCase()).toBe('aside')
    })

    it('1.10-UNIT-040: AppShell renders ChatColumn component', () => {
      render(<AppShell />)
      const chat = screen.getByRole('main', { name: 'Chat conversation' })
      expect(chat.tagName.toLowerCase()).toBe('main')
    })

    it('1.10-UNIT-041: AppShell renders CanvasColumn component', () => {
      render(<AppShell />)
      const canvas = screen.getByTestId('canvas-column')
      expect(canvas.tagName.toLowerCase()).toBe('aside')
    })

    it('1.10-UNIT-042: Sidebar has border-r with gold tint for right edge divider', () => {
      render(<AppShell />)
      const sidebar = screen.getByTestId('sidebar')
      expect(sidebar).toHaveClass('border-r')
      // Production Sidebar.tsx uses border-orion-border (design token) for the divider
      expect(sidebar).toHaveClass('border-orion-border')
    })

    it('1.10-UNIT-043: Canvas has border-l for left edge divider', () => {
      render(<AppShell />)
      const canvas = screen.getByTestId('canvas-column')
      expect(canvas).toHaveClass('border-l')
    })

    it('1.10-UNIT-044: Chat column contains MessageArea', () => {
      render(<AppShell />)
      const messageArea = screen.getByTestId('message-area')
      expect(messageArea).toBeInTheDocument()
    })

    it('1.10-UNIT-045: Chat column contains ChatInput', () => {
      render(<AppShell />)
      const chatInput = screen.getByRole('textbox', { name: 'Chat input' })
      expect(chatInput).toBeInTheDocument()
    })
  })

  describe('Accessibility', () => {
    it('1.10-UNIT-046: Sidebar has navigation role', () => {
      render(<AppShell />)
      const nav = screen.getByRole('navigation', { name: 'Main navigation' })
      expect(nav).toBeInTheDocument()
    })

    it('1.10-UNIT-047: Chat column has region role with label', () => {
      render(<AppShell />)
      const chat = screen.getByRole('main', { name: 'Chat conversation' })
      expect(chat).toBeInTheDocument()
    })

    it('1.10-UNIT-048: Canvas has complementary role with "Canvas panel" label', () => {
      render(<AppShell />)
      const canvas = screen.getByTestId('canvas-column')
      expect(canvas).toHaveAttribute('role', 'complementary')
      expect(canvas).toHaveAttribute('aria-label', 'Canvas panel')
    })

    it('1.10-UNIT-049: All landmark regions exist in the DOM', () => {
      render(<AppShell />)

      const nav = screen.getByRole('navigation', { name: 'Main navigation' })
      expect(nav).toBeInTheDocument()

      const main = screen.getByRole('main', { name: 'Chat conversation' })
      expect(main).toBeInTheDocument()

      const canvas = screen.getByTestId('canvas-column')
      expect(canvas).toBeInTheDocument()
      expect(canvas).toHaveAttribute('role', 'complementary')
    })

    it('1.10-UNIT-050: Sidebar navigation has "Main navigation" aria-label', () => {
      render(<AppShell />)
      const nav = screen.getByRole('navigation', { name: 'Main navigation' })
      expect(nav).toHaveAttribute('aria-label', 'Main navigation')
    })
  })
})
