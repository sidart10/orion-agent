/**
 * SessionsTabView Component Tests
 *
 * Tests for the project Sessions tab:
 * - Renders "New Session" button
 * - Session rows: title, relative time (or "Active"), message count, duration, outcome dot
 * - Empty state with "No sessions yet" and start link
 * - Loading state
 * - Pagination footer with "Load more" button
 * - Interactions: row click, new session button, load more
 * - Design token compliance (no raw Tailwind colors)
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'

// ---------------------------------------------------------------------------
// Mocks — must be declared before importing the component
// ---------------------------------------------------------------------------

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}))

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

// ---------------------------------------------------------------------------
// useProjectSessions mock — configurable per test
// ---------------------------------------------------------------------------

interface EnrichedSession {
  id: string
  title: string
  lastActive: string
  messageCount: number
  durationLabel: string | null
  isActive: boolean
}

let mockHookReturn: {
  sessions: EnrichedSession[]
  totalCount: number
  isLoading: boolean
  isLoadingMore: boolean
  hasMore: boolean
  loadMore: () => void
}

vi.mock('@/hooks/useProjectSessions', () => ({
  useProjectSessions: () => mockHookReturn,
}))

// Mock formatRelativeTime to return predictable output
vi.mock('@/lib/cron-helpers', () => ({
  formatRelativeTime: (iso: string | null | undefined) => {
    if (!iso) return 'Never'
    return '2h ago'
  },
}))

// ---------------------------------------------------------------------------
// Import under test (after mocks)
// ---------------------------------------------------------------------------

import { SessionsTabView } from '@/components/project/SessionsTabView'

// ---------------------------------------------------------------------------
// Mock data factories
// ---------------------------------------------------------------------------

function makeSession(overrides: Partial<EnrichedSession> = {}): EnrichedSession {
  return {
    id: 'sess_1',
    title: 'Implement dashboard feature',
    lastActive: '2026-03-13T10:00:00Z',
    messageCount: 12,
    durationLabel: '23m',
    isActive: false,
    ...overrides,
  }
}

const recentSession = makeSession({
  id: 'sess_recent',
  title: 'Latest coding session',
  messageCount: 15,
  durationLabel: '45m',
  isActive: true,
})

const olderSession = makeSession({
  id: 'sess_older',
  title: 'Architecture review',
  messageCount: 8,
  durationLabel: '1h 15m',
  isActive: false,
})

const emptySession = makeSession({
  id: 'sess_empty',
  title: 'Quick question',
  messageCount: 0,
  durationLabel: null,
  isActive: false,
})

// ---------------------------------------------------------------------------
// Default props
// ---------------------------------------------------------------------------

const defaultProps = {
  projectId: 'proj_alpha',
  onSelectSession: vi.fn(),
  onNewSession: vi.fn(),
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('SessionsTabView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockHookReturn = {
      sessions: [recentSession, olderSession],
      totalCount: 24,
      isLoading: false,
      isLoadingMore: false,
      hasMore: true,
      loadMore: vi.fn(),
    }
  })

  // -------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------

  describe('rendering', () => {
    it('renders the New Session button', () => {
      render(<SessionsTabView {...defaultProps} />)

      const btn = screen.getByRole('button', { name: /new session/i })
      expect(btn).toBeInTheDocument()
    })

    it('renders session titles', () => {
      render(<SessionsTabView {...defaultProps} />)

      expect(screen.getByText('Latest coding session')).toBeInTheDocument()
      expect(screen.getByText('Architecture review')).toBeInTheDocument()
    })

    it('renders "Active" for active sessions and relative time for the rest', () => {
      render(<SessionsTabView {...defaultProps} />)

      const rows = screen.getAllByTestId('session-row')
      // recentSession is active -> "Active" label instead of a timestamp
      expect(within(rows[0]).getByText('Active')).toBeInTheDocument()
      expect(within(rows[0]).queryByText('2h ago')).not.toBeInTheDocument()
      // olderSession is inactive -> formatRelativeTime (mocked to '2h ago')
      expect(within(rows[1]).getByText('2h ago')).toBeInTheDocument()
      expect(within(rows[1]).queryByText('Active')).not.toBeInTheDocument()
    })

    it('renders message count for each session', () => {
      render(<SessionsTabView {...defaultProps} />)

      expect(screen.getByText(/15 messages/)).toBeInTheDocument()
      expect(screen.getByText(/8 messages/)).toBeInTheDocument()
    })

    it('renders duration badge with formatted time', () => {
      render(<SessionsTabView {...defaultProps} />)

      // 45 minutes → "45m"
      expect(screen.getByText('45m')).toBeInTheDocument()
      // 75 minutes → "1h 15m"
      expect(screen.getByText('1h 15m')).toBeInTheDocument()
    })

    it('does not render duration badge when durationLabel is null', () => {
      mockHookReturn = {
        ...mockHookReturn,
        sessions: [emptySession],
        totalCount: 1,
        hasMore: false,
      }
      render(<SessionsTabView {...defaultProps} />)

      // No duration badge for null durationLabel
      expect(screen.queryByText(/\dm$/)).not.toBeInTheDocument()
    })
  })

  // -------------------------------------------------------------------------
  // Visual indicators
  // -------------------------------------------------------------------------

  describe('visual indicators', () => {
    it('shows pulsing gold dot for active sessions', () => {
      render(<SessionsTabView {...defaultProps} />)

      // recentSession is active
      const rows = screen.getAllByTestId('session-row')
      const activeDot = rows[0].querySelector('.animate-pulse')
      expect(activeDot).toBeTruthy()
    })

    it('shows green dot for completed sessions with messages', () => {
      render(<SessionsTabView {...defaultProps} />)

      // olderSession is not active but has messageCount > 0
      const rows = screen.getAllByTestId('session-row')
      const dot = rows[1].querySelector('.bg-orion-success')
      expect(dot).toBeTruthy()
    })

    it('shows no outcome dot for empty sessions', () => {
      mockHookReturn = {
        ...mockHookReturn,
        sessions: [emptySession],
        totalCount: 1,
        hasMore: false,
      }
      render(<SessionsTabView {...defaultProps} />)

      const row = screen.getByTestId('session-row')
      // No gold dot, no green dot
      expect(row.querySelector('.bg-orion-gold')).toBeFalsy()
      expect(row.querySelector('.bg-orion-success')).toBeFalsy()
    })
  })

  // -------------------------------------------------------------------------
  // States
  // -------------------------------------------------------------------------

  describe('states', () => {
    it('shows loading state when isLoading is true', () => {
      mockHookReturn = {
        ...mockHookReturn,
        isLoading: true,
        sessions: [],
      }
      render(<SessionsTabView {...defaultProps} />)

      expect(screen.getByText(/loading/i)).toBeInTheDocument()
      expect(screen.queryAllByTestId('session-row')).toHaveLength(0)
    })

    it('shows empty state when no sessions exist', () => {
      mockHookReturn = {
        ...mockHookReturn,
        sessions: [],
        totalCount: 0,
        hasMore: false,
        isLoading: false,
      }
      render(<SessionsTabView {...defaultProps} />)

      expect(screen.getByText(/^No sessions yet\.?$/)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /start your first session/i })).toBeInTheDocument()
    })
  })

  // -------------------------------------------------------------------------
  // Pagination
  // -------------------------------------------------------------------------

  describe('pagination', () => {
    it('shows pagination footer with session count', () => {
      render(<SessionsTabView {...defaultProps} />)

      expect(screen.getByText(/showing 2 of 24 sessions/i)).toBeInTheDocument()
    })

    it('shows Load more button when hasMore is true', () => {
      render(<SessionsTabView {...defaultProps} />)

      expect(screen.getByText('Load more')).toBeInTheDocument()
    })

    it('hides Load more button when hasMore is false', () => {
      mockHookReturn = {
        ...mockHookReturn,
        hasMore: false,
      }
      render(<SessionsTabView {...defaultProps} />)

      expect(screen.queryByText('Load more')).not.toBeInTheDocument()
    })

    it('shows Loading… text when isLoadingMore is true', () => {
      mockHookReturn = {
        ...mockHookReturn,
        isLoadingMore: true,
      }
      render(<SessionsTabView {...defaultProps} />)

      expect(screen.getByText(/^Loading…$/)).toBeInTheDocument()
    })

    it('does not show pagination when no sessions', () => {
      mockHookReturn = {
        ...mockHookReturn,
        sessions: [],
        totalCount: 0,
        hasMore: false,
      }
      render(<SessionsTabView {...defaultProps} />)

      expect(screen.queryByText(/showing/i)).not.toBeInTheDocument()
    })
  })

  // -------------------------------------------------------------------------
  // Interactions
  // -------------------------------------------------------------------------

  describe('interactions', () => {
    it('calls onSelectSession when a session row is clicked', () => {
      const onSelectSession = vi.fn()
      render(<SessionsTabView {...defaultProps} onSelectSession={onSelectSession} />)

      const rows = screen.getAllByTestId('session-row')
      fireEvent.click(rows[0])

      expect(onSelectSession).toHaveBeenCalledWith('sess_recent')
    })

    it('calls onNewSession when New Session button is clicked', () => {
      const onNewSession = vi.fn()
      render(<SessionsTabView {...defaultProps} onNewSession={onNewSession} />)

      fireEvent.click(screen.getByRole('button', { name: /new session/i }))
      expect(onNewSession).toHaveBeenCalledOnce()
    })

    it('calls onNewSession from empty state link', () => {
      const onNewSession = vi.fn()
      mockHookReturn = {
        ...mockHookReturn,
        sessions: [],
        totalCount: 0,
        hasMore: false,
        isLoading: false,
      }
      render(<SessionsTabView {...defaultProps} onNewSession={onNewSession} />)

      fireEvent.click(screen.getByText(/start your first session/i))
      expect(onNewSession).toHaveBeenCalledOnce()
    })

    it('calls loadMore when Load more is clicked', () => {
      const loadMore = vi.fn()
      mockHookReturn = {
        ...mockHookReturn,
        loadMore,
      }
      render(<SessionsTabView {...defaultProps} />)

      fireEvent.click(screen.getByText('Load more'))
      expect(loadMore).toHaveBeenCalledOnce()
    })
  })

  // -------------------------------------------------------------------------
  // Design token compliance
  // -------------------------------------------------------------------------

  describe('design tokens', () => {
    it('uses orion-gold for New Session button background', () => {
      render(<SessionsTabView {...defaultProps} />)

      const btn = screen.getByRole('button', { name: /new session/i })
      expect(btn.className).toContain('bg-orion-gold')
    })

    it('uses dark text on gold button for contrast', () => {
      render(<SessionsTabView {...defaultProps} />)

      const btn = screen.getByRole('button', { name: /new session/i })
      expect(btn.className).toContain('text-[#1A1A1A]')
    })

    it('uses orion-fg for session titles', () => {
      render(<SessionsTabView {...defaultProps} />)

      const title = screen.getByText('Latest coding session')
      expect(title.className).toContain('text-orion-fg')
    })

    it('does not contain raw Tailwind gray classes', () => {
      const { container } = render(<SessionsTabView {...defaultProps} />)
      const html = container.innerHTML

      // No raw Tailwind colors should appear
      expect(html).not.toMatch(/text-gray-\d/)
      expect(html).not.toMatch(/bg-gray-\d/)
      expect(html).not.toMatch(/border-gray-\d/)
      expect(html).not.toMatch(/text-red-\d/)
      expect(html).not.toMatch(/text-green-\d/)
      expect(html).not.toMatch(/text-blue-\d/)
    })

    it('does not use dark: variants', () => {
      const { container } = render(<SessionsTabView {...defaultProps} />)
      const html = container.innerHTML

      expect(html).not.toMatch(/dark:/)
    })
  })
})
