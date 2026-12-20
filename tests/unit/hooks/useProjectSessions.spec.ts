/**
 * useProjectSessions Hook Tests
 *
 * Tests for the project session listing hook:
 * - deriveDuration utility function
 * - Returns empty data when projectId is null
 * - Fetches sessions and counts on mount
 * - Enriches sessions with durationLabel and isActive
 * - Active session detection via activeRequests + recentSessions
 * - Pagination: loadMore increments offset, appends results
 * - loadMore guard prevents double-fetch
 * - hasMore is false when fewer results than PAGE_SIZE
 * - Refresh resets offset and re-fetches
 * - Re-fetches when projectId changes
 * - Error handling
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, waitFor, act, cleanup } from '@testing-library/react'

// =============================================================================
// Mocks — must be declared before importing the hook
// =============================================================================

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))

const mockGetSessionsByProject = vi.fn()
const mockGetProjectSessionCounts = vi.fn()

vi.mock('@/lib/ipc/session', () => ({
  getSessionsByProject: (...args: unknown[]) => mockGetSessionsByProject(...args),
  getProjectSessionCounts: (...args: unknown[]) => mockGetProjectSessionCounts(...args),
}))

// Mock sessionStore with configurable activeRequests and recentSessions
let mockActiveRequests = new Map<string, boolean>()
let mockRecentSessions: SessionMetadata[] = []

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: vi.fn((selector: (state: unknown) => unknown) => {
    if (typeof selector === 'function') {
      return selector({
        activeRequests: mockActiveRequests,
        recentSessions: mockRecentSessions,
      })
    }
    return {
      activeRequests: mockActiveRequests,
      recentSessions: mockRecentSessions,
    }
  }),
}))

// ---------------------------------------------------------------------------
// Import under test (after mocks)
// ---------------------------------------------------------------------------

import { useProjectSessions, deriveDuration } from '@/hooks/useProjectSessions'
import type { EnrichedSession } from '@/hooks/useProjectSessions'
import type { SessionMetadata } from '@/stores/sessionStore'

// =============================================================================
// Test Data
// =============================================================================

function makeSession(overrides: Partial<SessionMetadata> = {}): SessionMetadata {
  return {
    id: 'session_1',
    conversationId: 'conv_1',
    displayName: 'Project Session',
    type: 'project',
    lastActive: '2026-03-13T14:30:00.000Z',
    messageCount: 10,
    projectId: 'proj_alpha',
    ...overrides,
  }
}

// =============================================================================
// deriveDuration Tests
// =============================================================================

describe('deriveDuration', () => {
  it('returns null when startedAt is undefined', () => {
    expect(deriveDuration(undefined, '2026-03-13T14:30:00.000Z')).toBeNull()
  })

  it('returns null when lastActive is undefined', () => {
    expect(deriveDuration('2026-03-13T14:00:00.000Z', undefined)).toBeNull()
  })

  it('returns null when both are undefined', () => {
    expect(deriveDuration(undefined, undefined)).toBeNull()
  })

  it('returns null for negative duration (invalid timestamps)', () => {
    expect(deriveDuration(
      '2026-03-13T15:00:00.000Z',
      '2026-03-13T14:00:00.000Z'
    )).toBeNull()
  })

  it('returns null for NaN dates', () => {
    expect(deriveDuration('not-a-date', '2026-03-13T14:00:00.000Z')).toBeNull()
  })

  it('returns "<1m" for durations under 1 minute', () => {
    expect(deriveDuration(
      '2026-03-13T14:00:00.000Z',
      '2026-03-13T14:00:30.000Z'
    )).toBe('<1m')
  })

  it('returns "1m" for exactly 1 minute', () => {
    expect(deriveDuration(
      '2026-03-13T14:00:00.000Z',
      '2026-03-13T14:01:00.000Z'
    )).toBe('1m')
  })

  it('returns "23m" for 23 minutes', () => {
    expect(deriveDuration(
      '2026-03-13T14:00:00.000Z',
      '2026-03-13T14:23:00.000Z'
    )).toBe('23m')
  })

  it('returns "59m" for 59 minutes', () => {
    expect(deriveDuration(
      '2026-03-13T14:00:00.000Z',
      '2026-03-13T14:59:00.000Z'
    )).toBe('59m')
  })

  it('returns "1h" for exactly 60 minutes', () => {
    expect(deriveDuration(
      '2026-03-13T14:00:00.000Z',
      '2026-03-13T15:00:00.000Z'
    )).toBe('1h')
  })

  it('returns "1h 15m" for 75 minutes', () => {
    expect(deriveDuration(
      '2026-03-13T14:00:00.000Z',
      '2026-03-13T15:15:00.000Z'
    )).toBe('1h 15m')
  })

  it('returns "2h" for exactly 120 minutes', () => {
    expect(deriveDuration(
      '2026-03-13T14:00:00.000Z',
      '2026-03-13T16:00:00.000Z'
    )).toBe('2h')
  })

  it('returns "2h 30m" for 150 minutes', () => {
    expect(deriveDuration(
      '2026-03-13T14:00:00.000Z',
      '2026-03-13T16:30:00.000Z'
    )).toBe('2h 30m')
  })
})

// =============================================================================
// useProjectSessions Hook Tests
// =============================================================================

describe('useProjectSessions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetSessionsByProject.mockResolvedValue([])
    mockGetProjectSessionCounts.mockResolvedValue([])
    mockActiveRequests = new Map<string, boolean>()
    mockRecentSessions = []
  })

  afterEach(() => {
    cleanup()
  })

  // ===========================================================================
  // Null projectId
  // ===========================================================================

  describe('when projectId is null', () => {
    it('returns empty sessions array', () => {
      const { result } = renderHook(() => useProjectSessions(null))

      expect(result.current.sessions).toEqual([])
    })

    it('returns totalCount of 0', () => {
      const { result } = renderHook(() => useProjectSessions(null))

      expect(result.current.totalCount).toBe(0)
    })

    it('returns null activeSession', () => {
      const { result } = renderHook(() => useProjectSessions(null))

      expect(result.current.activeSession).toBeNull()
    })

    it('does not call IPC functions', () => {
      renderHook(() => useProjectSessions(null))

      expect(mockGetSessionsByProject).not.toHaveBeenCalled()
      expect(mockGetProjectSessionCounts).not.toHaveBeenCalled()
    })

    it('is not loading', () => {
      const { result } = renderHook(() => useProjectSessions(null))

      expect(result.current.isLoading).toBe(false)
    })

    it('has hasMore as false', () => {
      const { result } = renderHook(() => useProjectSessions(null))

      expect(result.current.hasMore).toBe(false)
    })
  })

  // ===========================================================================
  // Initial fetch
  // ===========================================================================

  describe('initial fetch', () => {
    it('calls getSessionsByProject with projectId, PAGE_SIZE, and offset 0', async () => {
      mockGetSessionsByProject.mockResolvedValue([])
      mockGetProjectSessionCounts.mockResolvedValue([])

      renderHook(() => useProjectSessions('proj_alpha'))

      await waitFor(() => {
        expect(mockGetSessionsByProject).toHaveBeenCalledWith('proj_alpha', 10, 0)
      })
    })

    it('calls getProjectSessionCounts', async () => {
      mockGetSessionsByProject.mockResolvedValue([])
      mockGetProjectSessionCounts.mockResolvedValue([])

      renderHook(() => useProjectSessions('proj_alpha'))

      await waitFor(() => {
        expect(mockGetProjectSessionCounts).toHaveBeenCalled()
      })
    })

    it('populates sessions from IPC response', async () => {
      const sessions = [
        makeSession({ id: 's1', conversationId: 'c1' }),
        makeSession({ id: 's2', conversationId: 'c2' }),
      ]
      mockGetSessionsByProject.mockResolvedValue(sessions)
      mockGetProjectSessionCounts.mockResolvedValue([
        { projectId: 'proj_alpha', sessionCount: 2 },
      ])

      const { result } = renderHook(() => useProjectSessions('proj_alpha'))

      await waitFor(() => {
        expect(result.current.sessions).toHaveLength(2)
      })
    })

    it('sets totalCount from session counts endpoint', async () => {
      mockGetSessionsByProject.mockResolvedValue([makeSession()])
      mockGetProjectSessionCounts.mockResolvedValue([
        { projectId: 'proj_alpha', sessionCount: 25 },
      ])

      const { result } = renderHook(() => useProjectSessions('proj_alpha'))

      await waitFor(() => {
        expect(result.current.totalCount).toBe(25)
      })
    })

    it('falls back to sessions.length when project not in counts', async () => {
      const sessions = [makeSession(), makeSession({ id: 's2', conversationId: 'c2' })]
      mockGetSessionsByProject.mockResolvedValue(sessions)
      mockGetProjectSessionCounts.mockResolvedValue([
        { projectId: 'proj_other', sessionCount: 10 },
      ])

      const { result } = renderHook(() => useProjectSessions('proj_alpha'))

      await waitFor(() => {
        expect(result.current.totalCount).toBe(2)
      })
    })
  })

  // ===========================================================================
  // Enrichment
  // ===========================================================================

  describe('session enrichment', () => {
    it('adds durationLabel to sessions with startedAt and lastActive', async () => {
      const session = makeSession({
        startedAt: '2026-03-13T14:00:00.000Z',
        lastActive: '2026-03-13T14:23:00.000Z',
      })
      mockGetSessionsByProject.mockResolvedValue([session])
      mockGetProjectSessionCounts.mockResolvedValue([])

      const { result } = renderHook(() => useProjectSessions('proj_alpha'))

      await waitFor(() => {
        expect(result.current.sessions).toHaveLength(1)
      })

      expect(result.current.sessions[0].durationLabel).toBe('23m')
    })

    it('sets durationLabel to null when startedAt is missing', async () => {
      const session = makeSession({
        startedAt: undefined,
        lastActive: '2026-03-13T14:23:00.000Z',
      })
      mockGetSessionsByProject.mockResolvedValue([session])
      mockGetProjectSessionCounts.mockResolvedValue([])

      const { result } = renderHook(() => useProjectSessions('proj_alpha'))

      await waitFor(() => {
        expect(result.current.sessions).toHaveLength(1)
      })

      expect(result.current.sessions[0].durationLabel).toBeNull()
    })

    it('marks session as active when conversationId is in activeRequests', async () => {
      const session = makeSession({ conversationId: 'conv_active' })
      mockActiveRequests = new Map([['conv_active', true]])
      mockGetSessionsByProject.mockResolvedValue([session])
      mockGetProjectSessionCounts.mockResolvedValue([])

      const { result } = renderHook(() => useProjectSessions('proj_alpha'))

      await waitFor(() => {
        expect(result.current.sessions).toHaveLength(1)
      })

      expect(result.current.sessions[0].isActive).toBe(true)
    })

    it('marks session as inactive when conversationId not in activeRequests', async () => {
      const session = makeSession({ conversationId: 'conv_idle' })
      mockActiveRequests = new Map<string, boolean>()
      mockGetSessionsByProject.mockResolvedValue([session])
      mockGetProjectSessionCounts.mockResolvedValue([])

      const { result } = renderHook(() => useProjectSessions('proj_alpha'))

      await waitFor(() => {
        expect(result.current.sessions).toHaveLength(1)
      })

      expect(result.current.sessions[0].isActive).toBe(false)
    })
  })

  // ===========================================================================
  // Active session detection
  // ===========================================================================

  describe('activeSession', () => {
    it('returns the first active session from fetched list', async () => {
      const sessions = [
        makeSession({ id: 's1', conversationId: 'conv_1' }),
        makeSession({ id: 's2', conversationId: 'conv_2' }),
      ]
      mockActiveRequests = new Map([['conv_2', true]])
      mockGetSessionsByProject.mockResolvedValue(sessions)
      mockGetProjectSessionCounts.mockResolvedValue([])

      const { result } = renderHook(() => useProjectSessions('proj_alpha'))

      await waitFor(() => {
        expect(result.current.activeSession).not.toBeNull()
      })

      expect(result.current.activeSession?.id).toBe('s2')
    })

    it('detects active session from recentSessions fallback', async () => {
      // Fetched sessions don't include the active one
      mockGetSessionsByProject.mockResolvedValue([
        makeSession({ id: 's1', conversationId: 'conv_1' }),
      ])
      mockGetProjectSessionCounts.mockResolvedValue([])

      // But recentSessions has a brand-new session for this project
      mockRecentSessions = [
        makeSession({ id: 's_new', conversationId: 'conv_new', projectId: 'proj_alpha' }),
      ]
      mockActiveRequests = new Map([['conv_new', true]])

      const { result } = renderHook(() => useProjectSessions('proj_alpha'))

      await waitFor(() => {
        expect(result.current.activeSession).not.toBeNull()
      })

      expect(result.current.activeSession?.id).toBe('s_new')
    })

    it('returns null when no sessions are active', async () => {
      const sessions = [makeSession({ id: 's1', conversationId: 'conv_1' })]
      mockActiveRequests = new Map<string, boolean>()
      mockGetSessionsByProject.mockResolvedValue(sessions)
      mockGetProjectSessionCounts.mockResolvedValue([])

      const { result } = renderHook(() => useProjectSessions('proj_alpha'))

      await waitFor(() => {
        expect(result.current.sessions).toHaveLength(1)
      })

      expect(result.current.activeSession).toBeNull()
    })
  })

  // ===========================================================================
  // Pagination
  // ===========================================================================

  describe('pagination', () => {
    it('sets hasMore to true when PAGE_SIZE results returned', async () => {
      // Return exactly 10 sessions (PAGE_SIZE)
      const tenSessions = Array.from({ length: 10 }, (_, i) =>
        makeSession({ id: `s${i}`, conversationId: `c${i}` })
      )
      mockGetSessionsByProject.mockResolvedValue(tenSessions)
      mockGetProjectSessionCounts.mockResolvedValue([
        { projectId: 'proj_alpha', sessionCount: 25 },
      ])

      const { result } = renderHook(() => useProjectSessions('proj_alpha'))

      await waitFor(() => {
        expect(result.current.sessions).toHaveLength(10)
      })

      expect(result.current.hasMore).toBe(true)
    })

    it('sets hasMore to false when fewer than PAGE_SIZE results returned', async () => {
      const fiveSessions = Array.from({ length: 5 }, (_, i) =>
        makeSession({ id: `s${i}`, conversationId: `c${i}` })
      )
      mockGetSessionsByProject.mockResolvedValue(fiveSessions)
      mockGetProjectSessionCounts.mockResolvedValue([])

      const { result } = renderHook(() => useProjectSessions('proj_alpha'))

      await waitFor(() => {
        expect(result.current.sessions).toHaveLength(5)
      })

      expect(result.current.hasMore).toBe(false)
    })

    it('loadMore appends next page of sessions', async () => {
      const firstPage = Array.from({ length: 10 }, (_, i) =>
        makeSession({ id: `s${i}`, conversationId: `c${i}` })
      )
      const secondPage = Array.from({ length: 5 }, (_, i) =>
        makeSession({ id: `s${i + 10}`, conversationId: `c${i + 10}` })
      )

      mockGetSessionsByProject.mockResolvedValue(firstPage)
      mockGetProjectSessionCounts.mockResolvedValue([
        { projectId: 'proj_alpha', sessionCount: 15 },
      ])

      const { result } = renderHook(() => useProjectSessions('proj_alpha'))

      await waitFor(() => {
        expect(result.current.sessions).toHaveLength(10)
      })

      // Now load more
      mockGetSessionsByProject.mockResolvedValue(secondPage)

      act(() => {
        result.current.loadMore()
      })

      await waitFor(() => {
        expect(result.current.sessions).toHaveLength(15)
      })

      // Verify it was called with offset 10
      expect(mockGetSessionsByProject).toHaveBeenCalledWith('proj_alpha', 10, 10)
    })

    it('loadMore does nothing when hasMore is false', async () => {
      const fiveSessions = Array.from({ length: 5 }, (_, i) =>
        makeSession({ id: `s${i}`, conversationId: `c${i}` })
      )
      mockGetSessionsByProject.mockResolvedValue(fiveSessions)
      mockGetProjectSessionCounts.mockResolvedValue([])

      const { result } = renderHook(() => useProjectSessions('proj_alpha'))

      await waitFor(() => {
        expect(result.current.hasMore).toBe(false)
      })

      mockGetSessionsByProject.mockClear()

      act(() => {
        result.current.loadMore()
      })

      // Should not have called IPC again
      expect(mockGetSessionsByProject).not.toHaveBeenCalled()
    })

    it('loadMore does not double-fetch while loading', async () => {
      const firstPage = Array.from({ length: 10 }, (_, i) =>
        makeSession({ id: `s${i}`, conversationId: `c${i}` })
      )

      mockGetSessionsByProject.mockResolvedValue(firstPage)
      mockGetProjectSessionCounts.mockResolvedValue([
        { projectId: 'proj_alpha', sessionCount: 30 },
      ])

      const { result } = renderHook(() => useProjectSessions('proj_alpha'))

      await waitFor(() => {
        expect(result.current.sessions).toHaveLength(10)
      })

      // Create a slow response for loadMore
      let resolveLoadMore!: (value: SessionMetadata[]) => void
      mockGetSessionsByProject.mockClear()
      mockGetSessionsByProject.mockImplementation(
        () => new Promise<SessionMetadata[]>((resolve) => { resolveLoadMore = resolve })
      )

      // Call loadMore twice
      act(() => {
        result.current.loadMore()
      })
      act(() => {
        result.current.loadMore() // should be ignored
      })

      // Only one call should have been made (for the loadMore)
      expect(mockGetSessionsByProject).toHaveBeenCalledTimes(1)

      // Resolve so the test can clean up
      await act(async () => {
        resolveLoadMore([])
      })
    })

    it('sets isLoadingMore during loadMore', async () => {
      const firstPage = Array.from({ length: 10 }, (_, i) =>
        makeSession({ id: `s${i}`, conversationId: `c${i}` })
      )

      mockGetSessionsByProject.mockResolvedValue(firstPage)
      mockGetProjectSessionCounts.mockResolvedValue([
        { projectId: 'proj_alpha', sessionCount: 20 },
      ])

      const { result } = renderHook(() => useProjectSessions('proj_alpha'))

      await waitFor(() => {
        expect(result.current.sessions).toHaveLength(10)
      })

      let resolveLoadMore!: (value: SessionMetadata[]) => void
      mockGetSessionsByProject.mockImplementation(
        () => new Promise<SessionMetadata[]>((resolve) => { resolveLoadMore = resolve })
      )

      act(() => {
        result.current.loadMore()
      })

      // Should be loading more
      expect(result.current.isLoadingMore).toBe(true)

      await act(async () => {
        resolveLoadMore([makeSession({ id: 's10', conversationId: 'c10' })])
      })

      await waitFor(() => {
        expect(result.current.isLoadingMore).toBe(false)
      })
    })
  })

  // ===========================================================================
  // Refresh
  // ===========================================================================

  describe('refresh', () => {
    it('resets offset and re-fetches from beginning', async () => {
      const firstPage = Array.from({ length: 10 }, (_, i) =>
        makeSession({ id: `s${i}`, conversationId: `c${i}` })
      )
      const secondPage = Array.from({ length: 3 }, (_, i) =>
        makeSession({ id: `s${i + 10}`, conversationId: `c${i + 10}` })
      )

      mockGetSessionsByProject.mockResolvedValue(firstPage)
      mockGetProjectSessionCounts.mockResolvedValue([
        { projectId: 'proj_alpha', sessionCount: 13 },
      ])

      const { result } = renderHook(() => useProjectSessions('proj_alpha'))

      await waitFor(() => {
        expect(result.current.sessions).toHaveLength(10)
      })

      // Load more
      mockGetSessionsByProject.mockResolvedValue(secondPage)
      await act(async () => {
        result.current.loadMore()
      })

      await waitFor(() => {
        expect(result.current.sessions).toHaveLength(13)
      })

      // Now refresh — should reset to offset 0
      const refreshedSessions = [
        makeSession({ id: 'refreshed_1', conversationId: 'cr1' }),
        makeSession({ id: 'refreshed_2', conversationId: 'cr2' }),
      ]
      mockGetSessionsByProject.mockResolvedValue(refreshedSessions)
      mockGetProjectSessionCounts.mockResolvedValue([
        { projectId: 'proj_alpha', sessionCount: 2 },
      ])

      await act(async () => {
        result.current.refresh()
      })

      await waitFor(() => {
        expect(result.current.sessions).toHaveLength(2)
      })

      // Verify offset was reset (called with offset 0)
      expect(mockGetSessionsByProject).toHaveBeenCalledWith('proj_alpha', 10, 0)
    })
  })

  // ===========================================================================
  // Re-fetch on projectId change
  // ===========================================================================

  describe('re-fetches when projectId changes', () => {
    it('resets sessions and fetches for new project', async () => {
      const alphaSessions = [makeSession({ id: 's1', projectId: 'proj_alpha' })]
      const betaSessions = [
        makeSession({ id: 's3', conversationId: 'c3', projectId: 'proj_beta' }),
        makeSession({ id: 's4', conversationId: 'c4', projectId: 'proj_beta' }),
      ]

      mockGetSessionsByProject.mockResolvedValue(alphaSessions)
      mockGetProjectSessionCounts.mockResolvedValue([])

      const { result, rerender } = renderHook(
        ({ projectId }) => useProjectSessions(projectId),
        { initialProps: { projectId: 'proj_alpha' as string | null } }
      )

      await waitFor(() => {
        expect(result.current.sessions).toHaveLength(1)
      })

      // Switch to beta
      mockGetSessionsByProject.mockResolvedValue(betaSessions)

      rerender({ projectId: 'proj_beta' })

      await waitFor(() => {
        expect(result.current.sessions).toHaveLength(2)
      })
      expect(result.current.sessions[0].id).toBe('s3')
    })

    it('calls IPC with offset 0 for new project', async () => {
      mockGetSessionsByProject.mockResolvedValue([])
      mockGetProjectSessionCounts.mockResolvedValue([])

      const { rerender } = renderHook(
        ({ projectId }) => useProjectSessions(projectId),
        { initialProps: { projectId: 'proj_alpha' as string | null } }
      )

      await waitFor(() => {
        expect(mockGetSessionsByProject).toHaveBeenCalledWith('proj_alpha', 10, 0)
      })

      mockGetSessionsByProject.mockClear()

      rerender({ projectId: 'proj_beta' })

      await waitFor(() => {
        expect(mockGetSessionsByProject).toHaveBeenCalledWith('proj_beta', 10, 0)
      })
    })
  })

  // ===========================================================================
  // isLoading transitions
  // ===========================================================================

  describe('isLoading transitions', () => {
    it('starts as false when projectId is null', () => {
      const { result } = renderHook(() => useProjectSessions(null))

      expect(result.current.isLoading).toBe(false)
    })

    it('transitions to true then false during initial fetch', async () => {
      let resolvePromise!: (value: SessionMetadata[]) => void
      mockGetSessionsByProject.mockImplementation(
        () => new Promise<SessionMetadata[]>((resolve) => { resolvePromise = resolve })
      )
      mockGetProjectSessionCounts.mockResolvedValue([])

      const { result } = renderHook(() => useProjectSessions('proj_alpha'))

      // Should be loading
      await waitFor(() => {
        expect(result.current.isLoading).toBe(true)
      })

      // Resolve
      await act(async () => {
        resolvePromise([])
      })

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })
    })
  })

  // ===========================================================================
  // Error handling
  // ===========================================================================

  describe('error handling', () => {
    it('returns empty sessions on fetch error', async () => {
      mockGetSessionsByProject.mockRejectedValue(new Error('Network error'))
      mockGetProjectSessionCounts.mockResolvedValue([])

      const { result } = renderHook(() => useProjectSessions('proj_alpha'))

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      expect(result.current.sessions).toEqual([])
    })

    it('sets isLoading to false after error', async () => {
      mockGetSessionsByProject.mockRejectedValue(new Error('DB down'))
      mockGetProjectSessionCounts.mockRejectedValue(new Error('DB down'))

      const { result } = renderHook(() => useProjectSessions('proj_alpha'))

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })
    })
  })

  // ===========================================================================
  // Stable references
  // ===========================================================================

  describe('stable references', () => {
    it('loadMore reference is stable across re-renders', async () => {
      mockGetSessionsByProject.mockResolvedValue([])
      mockGetProjectSessionCounts.mockResolvedValue([])

      const { result, rerender } = renderHook(() => useProjectSessions('proj_alpha'))

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      const firstLoadMore = result.current.loadMore

      rerender()

      expect(result.current.loadMore).toBe(firstLoadMore)
    })

    it('refresh reference is stable across re-renders', async () => {
      mockGetSessionsByProject.mockResolvedValue([])
      mockGetProjectSessionCounts.mockResolvedValue([])

      const { result, rerender } = renderHook(() => useProjectSessions('proj_alpha'))

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      const firstRefresh = result.current.refresh

      rerender()

      expect(result.current.refresh).toBe(firstRefresh)
    })
  })
})
