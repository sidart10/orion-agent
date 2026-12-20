/**
 * useSessionLoader Cold-Start Handling Tests
 *
 * TIGER-3: When no sessions exist (first-time user), useSessionLoader should
 * auto-create an adhoc session to ensure users have something to work with.
 *
 * TDD RED Phase - Tests written BEFORE implementation.
 * These tests MUST FAIL until cold-start handling is added to useSessionLoader.
 *
 * Current behavior (BROKEN):
 * - useStreamingMachineWrapper.ts:183-200 has mount effect calling getOrCreateConversation('adhoc')
 * - This creates orphaned conversations with wrong IDs
 *
 * Target behavior (FIX):
 * - Remove mount effect from useStreamingMachineWrapper
 * - Add cold-start handling in useSessionLoader: when recent.length === 0, createSession('adhoc')
 *
 * Test ID Convention: TIGER3-COLD-{SEQ}
 */

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { renderHook, waitFor, cleanup } from '@testing-library/react'
import { useSessionLoader } from '@/hooks/useSessionLoader'
import { useSessionStore } from '@/stores/sessionStore'

// =============================================================================
// Mocks
// =============================================================================

// Mock Tauri API
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}))

// Mock DatabaseProvider - database must be "ready" for hook to work
vi.mock('@/components/providers/DatabaseProvider', () => ({
  useDatabaseStatus: vi.fn(() => ({
    state: { status: 'ready' },
  })),
}))

// Mock conversation IPC functions
const mockGetTodaysDailySession = vi.fn()
const mockCreateSession = vi.fn()

vi.mock('@/lib/ipc/conversation', () => ({
  getTodaysDailySession: () => mockGetTodaysDailySession(),
  createSession: (...args: unknown[]) => mockCreateSession(...args),
}))

// Mock request registry
vi.mock('@/lib/ipc/request-registry', () => ({
  requestRegistry: {
    waitForRestore: vi.fn().mockResolvedValue(undefined),
    getAllSessions: vi.fn().mockReturnValue(new Map()),
    unregister: vi.fn(),
  },
}))

import { invoke } from '@tauri-apps/api/core'

// =============================================================================
// Test Setup
// =============================================================================

beforeEach(() => {
  vi.clearAllMocks()
  useSessionStore.setState({
    activeSession: null,
    isLoadingSession: false,
    sessionError: null,
    recentSessions: [],
    isLoadingRecent: false,
  })

  // Default: no daily session exists
  mockGetTodaysDailySession.mockResolvedValue(null)
})

afterEach(() => {
  cleanup()
})

// =============================================================================
// Cold-Start Handling Tests (TIGER-3)
// =============================================================================

describe('useSessionLoader Cold-Start Handling (TIGER-3)', () => {
  // TIGER3-COLD-001: When no sessions exist, createSession should be called
  it('TIGER3-COLD-001: creates adhoc session when recent sessions is empty', async () => {
    // Mock: get_recent_sessions returns empty array (first-time user)
    vi.mocked(invoke).mockResolvedValueOnce([]) // get_recent_sessions returns []

    // Mock: createSession returns new session ID
    mockCreateSession.mockResolvedValueOnce('adhoc_first_session')

    // Mock: load_session for the newly created session
    vi.mocked(invoke).mockResolvedValueOnce({
      id: 'adhoc_first_session',
      displayName: 'New Conversation',
      type: 'adhoc',
      lastActive: '2026-01-29T10:00:00Z',
      messageCount: 0,
      messages: [],
    })

    renderHook(() => useSessionLoader())

    // Wait for async operations
    await waitFor(() => {
      // CRITICAL: createSession('adhoc') should be called when recent is empty
      expect(mockCreateSession).toHaveBeenCalledWith('adhoc')
    }, { timeout: 3000 })
  })

  // TIGER3-COLD-002: The created session should become the active session
  it('TIGER3-COLD-002: sets created adhoc session as active session', async () => {
    // Mock: get_recent_sessions returns empty array
    vi.mocked(invoke).mockResolvedValueOnce([])

    // Mock: createSession returns new session ID
    mockCreateSession.mockResolvedValueOnce('adhoc_new_user')

    // Mock: load_session returns the session details
    const mockNewSession = {
      id: 'adhoc_new_user',
      displayName: 'New Conversation',
      type: 'adhoc' as const,
      lastActive: '2026-01-29T10:00:00Z',
      messageCount: 0,
      messages: [],
    }
    vi.mocked(invoke).mockResolvedValueOnce(mockNewSession)

    renderHook(() => useSessionLoader())

    await waitFor(() => {
      const state = useSessionStore.getState()
      expect(state.activeSession).not.toBeNull()
      expect(state.activeSession?.id).toBe('adhoc_new_user')
      expect(state.activeSession?.type).toBe('adhoc')
    }, { timeout: 3000 })
  })

  // TIGER3-COLD-003: Daily session check should still happen first
  it('TIGER3-COLD-003: checks daily session before creating adhoc', async () => {
    // Mock: get_recent_sessions returns empty array
    vi.mocked(invoke).mockResolvedValueOnce([])

    // Mock: getTodaysDailySession returns null (no daily)
    mockGetTodaysDailySession.mockResolvedValueOnce(null)

    // Mock: createSession for cold-start
    mockCreateSession.mockResolvedValueOnce('adhoc_after_daily_check')
    vi.mocked(invoke).mockResolvedValueOnce({
      id: 'adhoc_after_daily_check',
      displayName: 'New Conversation',
      type: 'adhoc',
      messages: [],
    })

    renderHook(() => useSessionLoader())

    await waitFor(() => {
      // Daily session should be checked first
      expect(mockGetTodaysDailySession).toHaveBeenCalled()
    }, { timeout: 3000 })

    await waitFor(() => {
      // Then createSession should be called since both are empty
      expect(mockCreateSession).toHaveBeenCalledWith('adhoc')
    }, { timeout: 3000 })
  })

  // TIGER3-COLD-004: If daily exists, don't create adhoc (even if recent is empty)
  it('TIGER3-COLD-004: uses daily session instead of creating adhoc when daily exists', async () => {
    // Mock: get_recent_sessions returns empty array
    vi.mocked(invoke).mockResolvedValueOnce([])

    // Mock: getTodaysDailySession returns a session
    mockGetTodaysDailySession.mockResolvedValueOnce('daily-2026-01-29')

    // Mock: load_session for the daily
    vi.mocked(invoke).mockResolvedValueOnce({
      id: 'daily-2026-01-29',
      displayName: 'Daily - January 29, 2026',
      type: 'daily',
      messages: [],
    })

    renderHook(() => useSessionLoader())

    await waitFor(() => {
      // Should load the daily session
      expect(invoke).toHaveBeenCalledWith('load_session', {
        sessionId: 'daily-2026-01-29',
      })
    }, { timeout: 3000 })

    // createSession should NOT be called since daily exists
    expect(mockCreateSession).not.toHaveBeenCalled()
  })

  // TIGER3-COLD-005: Loading state management during cold-start
  it('TIGER3-COLD-005: manages loading states correctly during cold-start', async () => {
    let resolveRecent: (value: unknown) => void
    const recentPromise = new Promise((resolve) => {
      resolveRecent = resolve
    })

    vi.mocked(invoke).mockReturnValueOnce(recentPromise as Promise<unknown>)

    renderHook(() => useSessionLoader())

    // Initially should be loading
    expect(useSessionStore.getState().isLoadingSession).toBe(true)
    expect(useSessionStore.getState().isLoadingRecent).toBe(true)

    // Resolve with empty array (cold-start)
    mockCreateSession.mockResolvedValueOnce('adhoc_loading_test')
    vi.mocked(invoke).mockResolvedValueOnce({
      id: 'adhoc_loading_test',
      displayName: 'New Conversation',
      type: 'adhoc',
      messages: [],
    })

    resolveRecent!([])

    await waitFor(() => {
      expect(useSessionStore.getState().isLoadingSession).toBe(false)
      expect(useSessionStore.getState().isLoadingRecent).toBe(false)
    }, { timeout: 3000 })
  })

  // TIGER3-COLD-006: Handle createSession failure gracefully
  it('TIGER3-COLD-006: handles createSession failure gracefully', async () => {
    // Mock: get_recent_sessions returns empty array
    vi.mocked(invoke).mockResolvedValueOnce([])

    // Mock: createSession fails
    mockCreateSession.mockRejectedValueOnce(new Error('Failed to create session'))

    renderHook(() => useSessionLoader())

    await waitFor(() => {
      const state = useSessionStore.getState()
      // Should have an error but not crash
      expect(state.sessionError).toBeTruthy()
      expect(state.isLoadingSession).toBe(false)
    }, { timeout: 3000 })
  })

  // TIGER3-COLD-007: Don't create adhoc if recent sessions exist
  it('TIGER3-COLD-007: does NOT create adhoc when recent sessions exist', async () => {
    const mockRecentSessions = [
      {
        id: 'existing_session',
        displayName: 'Existing Session',
        type: 'adhoc' as const,
        lastActive: '2026-01-29T10:00:00Z',
        messageCount: 5,
      },
    ]

    // Mock: get_recent_sessions returns existing sessions
    vi.mocked(invoke).mockResolvedValueOnce(mockRecentSessions)
    vi.mocked(invoke).mockResolvedValueOnce({
      id: 'existing_session',
      displayName: 'Existing Session',
      type: 'adhoc',
      messages: [],
    })

    renderHook(() => useSessionLoader())

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('load_session', {
        sessionId: 'existing_session',
      })
    }, { timeout: 3000 })

    // createSession should NOT be called when sessions exist
    expect(mockCreateSession).not.toHaveBeenCalled()
  })

  // TIGER3-COLD-008: Created session should appear in recentSessions
  it('TIGER3-COLD-008: adds created adhoc session to recentSessions', async () => {
    // Mock: Initial get_recent_sessions returns empty array (cold start)
    vi.mocked(invoke).mockResolvedValueOnce([])

    // Mock: createSession returns new session
    mockCreateSession.mockResolvedValueOnce('adhoc_appears_in_recent')

    // Mock: load_session returns session with metadata
    const newSession = {
      id: 'adhoc_appears_in_recent',
      displayName: 'New Conversation',
      type: 'adhoc' as const,
      lastActive: '2026-01-29T12:00:00Z',
      messageCount: 0,
      messages: [],
    }
    vi.mocked(invoke).mockResolvedValueOnce(newSession)

    // Mock: Second get_recent_sessions call (after creating session) returns the new session
    vi.mocked(invoke).mockResolvedValueOnce([
      {
        id: 'adhoc_appears_in_recent',
        displayName: 'New Conversation',
        type: 'adhoc',
        lastActive: '2026-01-29T12:00:00Z',
        messageCount: 0,
      },
    ])

    renderHook(() => useSessionLoader())

    await waitFor(() => {
      const state = useSessionStore.getState()
      // The new session should be in recentSessions
      expect(state.recentSessions).toContainEqual(
        expect.objectContaining({ id: 'adhoc_appears_in_recent' })
      )
    }, { timeout: 3000 })
  })
})
