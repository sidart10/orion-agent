/**
 * Session Store: renameSession + removeSession actions
 * Phase 5+6: Smart Session Titles Backend
 *
 * Tests the two new Zustand actions that support session rename,
 * archive, and delete operations from the UI.
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { useSessionStore, type SessionMetadata, type Session } from '@/stores/sessionStore'

// Helper: create a minimal SessionMetadata
function makeMeta(overrides: Partial<SessionMetadata> = {}): SessionMetadata {
  return {
    id: 'sess_1',
    conversationId: 'conv_1',
    displayName: 'Original Title',
    type: 'adhoc',
    lastActive: '2026-02-26T12:00:00Z',
    messageCount: 3,
    ...overrides,
  }
}

// Helper: create a minimal Session (extends SessionMetadata with messages)
function makeSession(overrides: Partial<Session> = {}): Session {
  return {
    ...makeMeta(),
    messages: [],
    sdkSessionId: 'sdk_1',
    ...overrides,
  }
}

beforeEach(() => {
  useSessionStore.setState({
    activeSession: null,
    isLoadingSession: false,
    sessionError: null,
    recentSessions: [],
    isLoadingRecent: false,
    activeRequests: new Map(),
  })
})

// =============================================================================
// renameSession
// =============================================================================

describe('sessionStore.renameSession', () => {
  it('updates title and displayName in recentSessions for matching conversationId', () => {
    const sessions = [
      makeMeta({ conversationId: 'conv_1', displayName: 'Old Name' }),
      makeMeta({ conversationId: 'conv_2', displayName: 'Other Session' }),
    ]
    useSessionStore.setState({ recentSessions: sessions })

    useSessionStore.getState().renameSession('conv_1', 'New Title')

    const state = useSessionStore.getState()
    const renamed = state.recentSessions.find((s) => s.conversationId === 'conv_1')
    expect(renamed?.title).toBe('New Title')
    expect(renamed?.displayName).toBe('New Title')

    // Other session untouched
    const other = state.recentSessions.find((s) => s.conversationId === 'conv_2')
    expect(other?.displayName).toBe('Other Session')
  })

  it('updates activeSession title and displayName when it matches', () => {
    useSessionStore.setState({
      activeSession: makeSession({ conversationId: 'conv_1', displayName: 'Old' }),
    })

    useSessionStore.getState().renameSession('conv_1', 'Renamed')

    const active = useSessionStore.getState().activeSession
    expect(active?.title).toBe('Renamed')
    expect(active?.displayName).toBe('Renamed')
  })

  it('does NOT update activeSession when conversationId does not match', () => {
    useSessionStore.setState({
      activeSession: makeSession({ conversationId: 'conv_99', displayName: 'Untouched' }),
    })

    useSessionStore.getState().renameSession('conv_1', 'Renamed')

    const active = useSessionStore.getState().activeSession
    expect(active?.displayName).toBe('Untouched')
    expect(active?.title).toBeUndefined()
  })

  it('handles rename when no sessions exist (no-op)', () => {
    useSessionStore.getState().renameSession('conv_1', 'New Title')

    const state = useSessionStore.getState()
    expect(state.recentSessions).toEqual([])
    expect(state.activeSession).toBeNull()
  })
})

// =============================================================================
// removeSession
// =============================================================================

describe('sessionStore.removeSession', () => {
  it('removes session from recentSessions by conversationId', () => {
    const sessions = [
      makeMeta({ conversationId: 'conv_1' }),
      makeMeta({ conversationId: 'conv_2' }),
      makeMeta({ conversationId: 'conv_3' }),
    ]
    useSessionStore.setState({ recentSessions: sessions })

    useSessionStore.getState().removeSession('conv_2')

    const remaining = useSessionStore.getState().recentSessions
    expect(remaining).toHaveLength(2)
    expect(remaining.map((s) => s.conversationId)).toEqual(['conv_1', 'conv_3'])
  })

  it('clears activeSession when it matches the removed conversationId', () => {
    useSessionStore.setState({
      activeSession: makeSession({ conversationId: 'conv_1' }),
      recentSessions: [makeMeta({ conversationId: 'conv_1' })],
    })

    useSessionStore.getState().removeSession('conv_1')

    const state = useSessionStore.getState()
    expect(state.activeSession).toBeNull()
    expect(state.recentSessions).toHaveLength(0)
  })

  it('does NOT clear activeSession when a different session is removed', () => {
    useSessionStore.setState({
      activeSession: makeSession({ conversationId: 'conv_1' }),
      recentSessions: [
        makeMeta({ conversationId: 'conv_1' }),
        makeMeta({ conversationId: 'conv_2' }),
      ],
    })

    useSessionStore.getState().removeSession('conv_2')

    const state = useSessionStore.getState()
    expect(state.activeSession).not.toBeNull()
    expect(state.activeSession?.conversationId).toBe('conv_1')
    expect(state.recentSessions).toHaveLength(1)
  })

  it('handles removal of non-existent conversationId (no-op)', () => {
    const sessions = [makeMeta({ conversationId: 'conv_1' })]
    useSessionStore.setState({ recentSessions: sessions })

    useSessionStore.getState().removeSession('conv_nonexistent')

    expect(useSessionStore.getState().recentSessions).toHaveLength(1)
  })
})
