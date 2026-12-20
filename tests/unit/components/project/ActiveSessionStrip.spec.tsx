/**
 * ActiveSessionStrip Component Tests
 *
 * Tests for the thin persistent indicator that appears between
 * the project header and tab bar when a session is actively streaming.
 *
 * - Renders nothing when no active session matches the project
 * - Renders the strip when an active session matches projectId
 * - Shows session title (prefers title over displayName)
 * - Shows "Running" badge with orion-gold styling
 * - Shows message count
 * - Navigate arrow calls onNavigateToSession with session id
 * - Design token compliance (no raw Tailwind colors)
 * - Breathing gold dot indicator
 * - Strip height and background styling
 */

import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { ActiveSessionStrip } from '@/components/project/ActiveSessionStrip'
import { useSessionStore } from '@/stores/sessionStore'

// ---------------------------------------------------------------------------
// Mock sessionStore
// ---------------------------------------------------------------------------

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: vi.fn(),
}))

const mockUseSessionStore = useSessionStore as unknown as Mock

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeSession(overrides: Record<string, unknown> = {}) {
  return {
    id: 'session-1',
    conversationId: 'conv-1',
    displayName: 'Daily - March 13',
    title: 'Implementing ActiveSessionStrip',
    type: 'project' as const,
    lastActive: '2026-03-13T10:00:00Z',
    messageCount: 5,
    projectId: 'proj_alpha',
    projectName: 'Alpha Project',
    ...overrides,
  }
}

function setupStore(
  sessions: ReturnType<typeof makeSession>[] = [],
  activeConversationIds: string[] = []
) {
  const activeRequests = new Map<string, boolean>()
  for (const id of activeConversationIds) {
    activeRequests.set(id, true)
  }

  mockUseSessionStore.mockImplementation((selector: (state: unknown) => unknown) => {
    const state = {
      recentSessions: sessions,
      activeRequests,
    }
    return selector(state)
  })
}

describe('ActiveSessionStrip', () => {
  let onNavigateToSession: Mock<(sessionId: string) => void>

  beforeEach(() => {
    vi.clearAllMocks()
    onNavigateToSession = vi.fn<(sessionId: string) => void>()
  })

  // =========================================================================
  // Rendering conditions
  // =========================================================================

  describe('visibility', () => {
    it('renders nothing when there are no recent sessions', () => {
      setupStore([], [])
      const { container } = render(
        <ActiveSessionStrip
          projectId="proj_alpha"
          onNavigateToSession={onNavigateToSession}
        />
      )
      expect(container.innerHTML).toBe('')
    })

    it('renders nothing when no session matches the projectId', () => {
      const session = makeSession({ projectId: 'proj_beta' })
      setupStore([session], ['conv-1'])
      const { container } = render(
        <ActiveSessionStrip
          projectId="proj_alpha"
          onNavigateToSession={onNavigateToSession}
        />
      )
      expect(container.innerHTML).toBe('')
    })

    it('renders nothing when session matches projectId but is not active', () => {
      const session = makeSession({ projectId: 'proj_alpha' })
      setupStore([session], []) // no active requests
      const { container } = render(
        <ActiveSessionStrip
          projectId="proj_alpha"
          onNavigateToSession={onNavigateToSession}
        />
      )
      expect(container.innerHTML).toBe('')
    })

    it('renders the strip when session matches projectId and is active', () => {
      const session = makeSession({ projectId: 'proj_alpha', conversationId: 'conv-1' })
      setupStore([session], ['conv-1'])
      const { container } = render(
        <ActiveSessionStrip
          projectId="proj_alpha"
          onNavigateToSession={onNavigateToSession}
        />
      )
      expect(container.innerHTML).not.toBe('')
    })
  })

  // =========================================================================
  // Content display
  // =========================================================================

  describe('content', () => {
    beforeEach(() => {
      const session = makeSession({
        projectId: 'proj_alpha',
        conversationId: 'conv-1',
        title: 'Building the strip',
        displayName: 'Daily - March 13',
        messageCount: 9,
      })
      setupStore([session], ['conv-1'])
    })

    it('shows the session title when available', () => {
      render(
        <ActiveSessionStrip
          projectId="proj_alpha"
          onNavigateToSession={onNavigateToSession}
        />
      )
      expect(screen.getByText('Building the strip')).toBeTruthy()
    })

    it('shows "Running" badge', () => {
      render(
        <ActiveSessionStrip
          projectId="proj_alpha"
          onNavigateToSession={onNavigateToSession}
        />
      )
      expect(screen.getByText('Running')).toBeTruthy()
    })

    it('shows message count', () => {
      render(
        <ActiveSessionStrip
          projectId="proj_alpha"
          onNavigateToSession={onNavigateToSession}
        />
      )
      // The message count includes a middot separator
      expect(screen.getByText(/9 msgs/)).toBeTruthy()
    })

    it('falls back to displayName when title is absent', () => {
      const session = makeSession({
        projectId: 'proj_alpha',
        conversationId: 'conv-2',
        title: undefined,
        displayName: 'Fallback Name',
      })
      setupStore([session], ['conv-2'])
      render(
        <ActiveSessionStrip
          projectId="proj_alpha"
          onNavigateToSession={onNavigateToSession}
        />
      )
      expect(screen.getByText('Fallback Name')).toBeTruthy()
    })
  })

  // =========================================================================
  // Navigation
  // =========================================================================

  describe('navigation', () => {
    it('calls onNavigateToSession with session id when arrow is clicked', () => {
      const session = makeSession({
        id: 'sess-nav-test',
        projectId: 'proj_alpha',
        conversationId: 'conv-1',
      })
      setupStore([session], ['conv-1'])
      render(
        <ActiveSessionStrip
          projectId="proj_alpha"
          onNavigateToSession={onNavigateToSession}
        />
      )
      const button = screen.getByRole('button', { name: /go to active session/i })
      fireEvent.click(button)
      expect(onNavigateToSession).toHaveBeenCalledWith('sess-nav-test')
    })
  })

  // =========================================================================
  // Design token compliance
  // =========================================================================

  describe('design tokens', () => {
    beforeEach(() => {
      const session = makeSession({ projectId: 'proj_alpha', conversationId: 'conv-1' })
      setupStore([session], ['conv-1'])
    })

    it('uses orion-gold background with low opacity', () => {
      const { container } = render(
        <ActiveSessionStrip
          projectId="proj_alpha"
          onNavigateToSession={onNavigateToSession}
        />
      )
      const strip = container.firstElementChild as HTMLElement
      expect(strip.className).toContain('bg-orion-gold')
    })

    it('has border-y with orion-gold border', () => {
      const { container } = render(
        <ActiveSessionStrip
          projectId="proj_alpha"
          onNavigateToSession={onNavigateToSession}
        />
      )
      const strip = container.firstElementChild as HTMLElement
      expect(strip.className).toContain('border-y')
      expect(strip.className).toContain('border-orion-gold')
    })

    it('has h-11 height (44px)', () => {
      const { container } = render(
        <ActiveSessionStrip
          projectId="proj_alpha"
          onNavigateToSession={onNavigateToSession}
        />
      )
      const strip = container.firstElementChild as HTMLElement
      expect(strip.className).toContain('h-11')
    })

    it('contains a breathing gold dot with animate-pulse', () => {
      const { container } = render(
        <ActiveSessionStrip
          projectId="proj_alpha"
          onNavigateToSession={onNavigateToSession}
        />
      )
      const dot = container.querySelector('.bg-orion-gold.animate-pulse')
      expect(dot).toBeTruthy()
    })

    it('Running badge uses orion-gold text', () => {
      render(
        <ActiveSessionStrip
          projectId="proj_alpha"
          onNavigateToSession={onNavigateToSession}
        />
      )
      const badge = screen.getByText('Running')
      expect(badge.className).toContain('text-orion-gold')
    })

    it('does not contain any raw Tailwind color classes', () => {
      const { container } = render(
        <ActiveSessionStrip
          projectId="proj_alpha"
          onNavigateToSession={onNavigateToSession}
        />
      )
      const html = container.innerHTML
      // Should not have raw gray, red, blue, green, amber, zinc colors
      expect(html).not.toMatch(/text-gray-|bg-gray-|text-red-|bg-red-|text-blue-|bg-blue-|text-green-|bg-green-|text-amber-|bg-amber-|text-zinc-|bg-zinc-/)
    })

    it('does not contain rounded-* classes', () => {
      const { container } = render(
        <ActiveSessionStrip
          projectId="proj_alpha"
          onNavigateToSession={onNavigateToSession}
        />
      )
      const html = container.innerHTML
      expect(html).not.toMatch(/rounded-/)
    })

    it('does not contain dark: variant classes', () => {
      const { container } = render(
        <ActiveSessionStrip
          projectId="proj_alpha"
          onNavigateToSession={onNavigateToSession}
        />
      )
      const html = container.innerHTML
      expect(html).not.toMatch(/dark:/)
    })
  })

  // =========================================================================
  // Multiple sessions
  // =========================================================================

  describe('multiple sessions', () => {
    it('picks the first matching active session for the project', () => {
      const session1 = makeSession({
        id: 'sess-first',
        conversationId: 'conv-1',
        projectId: 'proj_alpha',
        title: 'First Session',
      })
      const session2 = makeSession({
        id: 'sess-second',
        conversationId: 'conv-2',
        projectId: 'proj_alpha',
        title: 'Second Session',
      })
      setupStore([session1, session2], ['conv-1', 'conv-2'])
      render(
        <ActiveSessionStrip
          projectId="proj_alpha"
          onNavigateToSession={onNavigateToSession}
        />
      )
      // Should render the first match
      expect(screen.getByText('First Session')).toBeTruthy()
    })
  })
})
