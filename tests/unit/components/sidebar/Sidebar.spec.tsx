/**
 * Sidebar Component Tests
 * Story 1.4: Sidebar Column
 *
 * Test IDs: 1.4-UNIT-001 through 1.4-UNIT-030
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import React from 'react'

// ---------------------------------------------------------------------------
// vi.hoisted — mock store factory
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

// Mock next/navigation for SidebarProfileBar
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}))

// Mock billing store for SidebarProfileBar tier label
vi.mock('@/stores/billingStore', () => ({
  useBillingStore: _ms({
    data: { subscription: { subscribed: true } },
    fetchUsage: vi.fn(),
  }),
}))

// Mock auth store for SidebarProfileBar
vi.mock('@/stores/authStore', () => ({
  useAuthStore: _ms({
    user: { uid: 'u1', email: 'test@test.com', displayName: 'Test User', photoURL: null },
    loading: false, error: null, idToken: 'tok',
    setUser: vi.fn(), setLoading: vi.fn(), setError: vi.fn(), setIdToken: vi.fn(), signOut: vi.fn(),
  }),
}))

// Mock IPC for ProjectsSection
vi.mock('@/lib/ipc/session', () => ({
  getProjectSessionCounts: vi.fn().mockResolvedValue([
    { projectId: 'proj-1', sessionCount: 5 },
  ]),
}))

// Mock layout store — supports both useLayoutStore() and useLayoutStore.getState()
vi.mock('@/stores/layoutStore', () => ({
  useLayoutStore: _ms({
    viewMode: 'chat' as const,
    setViewMode: vi.fn(),
    isSidebarOverlayOpen: false,
    closeSidebarOverlay: vi.fn(),
    toggleSidebarOverlay: vi.fn(),
    isSidebarManuallyCollapsed: false,
    isContextSidebarCollapsed: true,
    toggleSidebar: vi.fn(), expandSidebar: vi.fn(), collapseSidebar: vi.fn(),
    openSidebarOverlay: vi.fn(),
    toggleContextSidebar: vi.fn(), expandContextSidebar: vi.fn(), collapseContextSidebar: vi.fn(),
    isDailySidebarCollapsed: false, toggleDailySidebar: vi.fn(),
  }),
}))

// Mock command center store
vi.mock('@/stores/commandCenterStore', () => ({
  useCommandCenterStore: _ms({
    pendingAskUsers: [],
    addAskUser: vi.fn(), removeAskUser: vi.fn(), clearAskUsersForSession: vi.fn(),
  }),
}))

// Mock project store — supports both useProjectStore() and useProjectStore.getState()
vi.mock('@/stores/projectStore', () => ({
  useProjectStore: _ms({
    allProjects: [
      {
        id: 'proj-1',
        name: 'Test Project',
        status: 'active',
        priority: 'high',
        path: '/path/to/project',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-02-01T00:00:00Z',
      },
    ],
    isLoading: false,
    currentProjectId: null,
    isViewingProjectLanding: false,
    setCurrentProjectId: vi.fn(),
    enterProjectView: vi.fn(),
    exitProjectView: vi.fn(),
    loadAllProjects: vi.fn(),
  }),
}))

// Mock logger
vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

import { Sidebar } from '@/components/sidebar/Sidebar'

describe('Sidebar Component', () => {
  describe('AC#1: 240px width at desktop', () => {
    it('1.4-UNIT-001: should render sidebar element', () => {
      render(<Sidebar />)
      const sidebar = screen.getByRole('navigation', { name: /main navigation/i })
      expect(sidebar).toBeInTheDocument()
    })

    it('1.4-UNIT-003: should have shrink-0 to prevent shrinking', () => {
      render(<Sidebar />)
      const sidebar = screen.getByTestId('sidebar')
      expect(sidebar).toHaveClass('shrink-0')
    })

    it('1.4-UNIT-004: should have h-screen for full viewport height', () => {
      render(<Sidebar />)
      const sidebar = screen.getByTestId('sidebar')
      expect(sidebar).toHaveClass('h-screen')
    })

    it('1.4-UNIT-006: should have scrollable navigation area', () => {
      render(<Sidebar />)
      const nav = screen.getByTestId('sidebar-nav')
      expect(nav).toBeInTheDocument()
      expect(nav).toHaveClass('flex-1')
      expect(nav).toHaveClass('overflow-y-auto')
    })

    it('1.4-UNIT-007: should have footer area for settings', () => {
      render(<Sidebar />)
      const footer = screen.getByTestId('sidebar-footer')
      expect(footer).toBeInTheDocument()
    })
  })

  describe('AC#3: Border token for right edge divider', () => {
    it('1.4-UNIT-009: should have right border with design token', () => {
      render(<Sidebar />)
      const sidebar = screen.getByTestId('sidebar')
      expect(sidebar).toHaveClass('border-r')
      // Production uses border-orion-border (design token)
      expect(sidebar).toHaveClass('border-orion-border')
    })
  })

  describe('AC#4: Keyboard navigable (NFR-5.1)', () => {
    it('1.4-UNIT-010: should have role=navigation', () => {
      render(<Sidebar />)
      const nav = screen.getByRole('navigation', { name: /main navigation/i })
      expect(nav).toBeInTheDocument()
    })

    it('1.4-UNIT-011: should have aria-label for screen readers', () => {
      render(<Sidebar />)
      const nav = screen.getByRole('navigation', { name: /main navigation/i })
      expect(nav).toBeInTheDocument()
    })

    it('1.4-UNIT-012: should NOT render a Command Center navigation item (merged into the New Session home, 2026-06-10)', () => {
      render(<Sidebar />)
      expect(screen.queryByText('Command Center')).not.toBeInTheDocument()
    })

    it('1.4-UNIT-013: should have focusable nav items', () => {
      render(<Sidebar />)
      const libraryItem = screen.getByTestId('sidebar-nav-item-library')
      expect(libraryItem).toBeInTheDocument()
      expect(libraryItem.tabIndex).not.toBe(-1)
    })

    it('1.4-UNIT-014: should navigate with Tab key between items', async () => {
      const user = userEvent.setup()
      render(<Sidebar />)

      const libraryItem = screen.getByTestId('sidebar-nav-item-library')
      libraryItem.focus()
      expect(document.activeElement).toBe(libraryItem)

      // After Tab, focus moves to Explore (next nav item after Library)
      await user.tab()
      const exploreButton = screen.getByTestId('sidebar-nav-item-explore')
      expect(document.activeElement).toBe(exploreButton)
    })

    it('1.4-UNIT-015: should have visible focus state classes', () => {
      render(<Sidebar />)
      const ccItem = screen.getByTestId('sidebar-nav-item-library')
      // Focus-visible classes should be present
      expect(ccItem.className).toMatch(/focus-visible/)
    })
  })

  describe('Visual hierarchy', () => {
    it('1.4-UNIT-016: should NOT render a section-divider hairline (2026-06-02 no-divider rule)', () => {
      render(<Sidebar />)
      // The h-px section divider was removed — sections separate via whitespace
      // (SYS-5 / bp-002). This guards against the hairline being re-introduced.
      expect(screen.queryByTestId('sidebar-divider')).not.toBeInTheDocument()
    })
  })

  describe('Semantic HTML', () => {
    it('1.4-UNIT-018: should use aside element for sidebar', () => {
      render(<Sidebar />)
      const aside = screen.getByTestId('sidebar')
      expect(aside.tagName.toLowerCase()).toBe('aside')
    })

    it('1.4-UNIT-019: should use nav element inside aside', () => {
      render(<Sidebar />)
      const nav = screen.getByRole('navigation', { name: /main navigation/i })
      expect(nav.tagName.toLowerCase()).toBe('nav')
    })
  })

  describe('Sidebar Simplification (Epic 5 Plan 1)', () => {
    it('5.1-UNIT-001: should NOT render Next, Waiting, Someday items', () => {
      render(<Sidebar />)

      expect(screen.queryByText('Next')).not.toBeInTheDocument()
      expect(screen.queryByText('Waiting')).not.toBeInTheDocument()
      expect(screen.queryByText('Someday')).not.toBeInTheDocument()
    })

    it('5.1-UNIT-002: should not render a Command Center entry (home merge, 2026-06-10)', () => {
      render(<Sidebar />)

      expect(screen.queryByRole('button', { name: /command center/i })).not.toBeInTheDocument()
    })

    it('5.1-UNIT-003: should render Projects section before Recent sessions', async () => {
      render(<Sidebar />)

      const sidebarNav = screen.getByTestId('sidebar-nav')

      // Wait for ProjectsSection to load (it's async)
      const projectsText = await within(sidebarNav).findByText('Projects')
      const sessionsText = within(sidebarNav).getByText('Recent')

      // Projects should appear before Recent in DOM order
      expect(projectsText.compareDocumentPosition(sessionsText)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING
      )
    })

    it('5.1-UNIT-004: should not render GTD items in collapsed mode', () => {
      render(<Sidebar isCollapsed />)

      expect(screen.queryByText('Next')).not.toBeInTheDocument()
      expect(screen.queryByText('Waiting')).not.toBeInTheDocument()
      expect(screen.queryByText('Someday')).not.toBeInTheDocument()
    })

    it('5.1-UNIT-005: should show New Session icon button in collapsed mode', () => {
      render(<Sidebar isCollapsed />)

      // In collapsed mode, New Session button has aria-label
      const newSessionButton = screen.getByRole('button', { name: /new session/i })
      expect(newSessionButton).toBeInTheDocument()
    })

    it('5.1-UNIT-006: should maintain sidebar structure with header, nav, and footer', () => {
      render(<Sidebar />)

      expect(screen.getByTestId('sidebar-header')).toBeInTheDocument()
      expect(screen.getByTestId('sidebar-nav')).toBeInTheDocument()
      expect(screen.getByTestId('sidebar-footer')).toBeInTheDocument()
    })

    it('5.1-UNIT-007: should NOT render section dividers in expanded mode (no-divider rule)', () => {
      render(<Sidebar />)

      // Removed per the broadened 2026-06-02 no-divider rule (SYS-5 / bp-002).
      expect(screen.queryByTestId('sidebar-divider')).not.toBeInTheDocument()
    })
  })

  describe('Sidebar Sizing Consistency (Plan 1B)', () => {
    it('5.1B-UNIT-002: Projects section is hidden in collapsed mode', () => {
      // Phase 4: Projects section no longer has collapsed icon-only mode
      // In collapsed sidebar, ProjectsSection is not rendered at all
      render(<Sidebar isCollapsed />)
      expect(screen.queryByText('Projects', { exact: true })).not.toBeInTheDocument()
    })
  })

  describe('Command Center removal (merged into the New Session home, 2026-06-10)', () => {
    it('does not render a Command Center nav item', () => {
      render(<Sidebar />)
      expect(
        screen.queryByTestId('sidebar-nav-item-command center')
      ).not.toBeInTheDocument()
    })
  })

  describe('Navigation item visibility (Marketplace restored, Gallery hidden per Sid 2026-06-09)', () => {
    it('renders a Marketplace navigation item (restored in 06510d8d8)', () => {
      render(<Sidebar />)
      expect(screen.getByTestId('sidebar-nav-item-marketplace')).toBeInTheDocument()
      expect(screen.getByTestId('sidebar-nav-item-marketplace')).toHaveTextContent('Marketplace')
      expect(screen.queryByTestId('sidebar-nav-item-gallery')).not.toBeInTheDocument()
    })

    it('does not render a Gallery navigation item', () => {
      render(<Sidebar />)
      expect(screen.queryByRole('button', { name: /gallery/i })).not.toBeInTheDocument()
      expect(screen.queryByTestId('sidebar-nav-item-gallery')).not.toBeInTheDocument()
    })
  })

  describe('ORION logo branding', () => {
    it('DM-LOGO-001: expanded sidebar renders gold O with text-orion-gold', () => {
      // Render sidebar in expanded state (default)
      render(<Sidebar />)
      const header = screen.getByTestId('sidebar-header')

      const goldSpan = header.querySelector('span.text-orion-gold')
      expect(goldSpan).toBeInTheDocument()
      expect(goldSpan).toHaveTextContent(/^O$/)
      expect(header).toHaveTextContent('Orion')
    })
  })

})
