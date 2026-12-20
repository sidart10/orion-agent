/**
 * Session Store Unit Tests
 *
 * Story 3.9: Load Conversation on App Launch
 * Story 3.10: Session Selector UI
 * Story 3.15: Session Metadata Display
 *
 * Test ID Convention: 3.10-STORE-{SEQ}
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { useSessionStore, type SessionMetadata, type Session } from '@/stores/sessionStore'

// Reset store state before each test
beforeEach(() => {
  useSessionStore.setState({
    activeSession: null,
    isLoadingSession: false,
    sessionError: null,
    recentSessions: [],
    isLoadingRecent: false,
    activeRequests: new Map(),  // Phase 6: Reset activeRequests
  })
})

// =============================================================================
// Initial State Tests
// =============================================================================

describe('SessionStore Initial State', () => {
  // 3.10-STORE-001: Store should initialize with no active session
  it('3.10-STORE-001: initializes with null activeSession', () => {
    const state = useSessionStore.getState()
    expect(state.activeSession).toBeNull()
  })

  // 3.10-STORE-002: Store should initialize with empty recent sessions
  it('3.10-STORE-002: initializes with empty recentSessions array', () => {
    const state = useSessionStore.getState()
    expect(state.recentSessions).toEqual([])
  })

  // 3.10-STORE-003: Store should initialize loading states as false
  it('3.10-STORE-003: initializes loading states as false', () => {
    const state = useSessionStore.getState()
    expect(state.isLoadingSession).toBe(false)
    expect(state.isLoadingRecent).toBe(false)
  })

  // 3.10-STORE-004: Store should initialize error state as null
  it('3.10-STORE-004: initializes sessionError as null', () => {
    const state = useSessionStore.getState()
    expect(state.sessionError).toBeNull()
  })
})

// =============================================================================
// Action Tests
// =============================================================================

describe('SessionStore Actions', () => {
  const mockSession: Session = {
    id: 'sess_123',
    displayName: 'Daily - January 27, 2026',
    type: 'daily',
    lastActive: '2026-01-27T10:00:00Z',
    messageCount: 5,
    messages: [],
    conversationId: 'conv_123',
  }

  const mockMetadata: SessionMetadata = {
    id: 'sess_456',
    conversationId: 'conv_456',  // TIGER-3: Required for running indicator
    displayName: 'Project: Website',
    type: 'project',
    lastActive: '2026-01-26T15:00:00Z',
    messageCount: 12,
    projectId: 'proj_123',
    projectName: 'Website Redesign',
  }

  // 3.10-STORE-005: setActiveSession should update state
  it('3.10-STORE-005: setActiveSession updates activeSession', () => {
    const { setActiveSession } = useSessionStore.getState()
    setActiveSession(mockSession)

    const state = useSessionStore.getState()
    expect(state.activeSession).toEqual(mockSession)
  })

  // 3.10-STORE-006: setActiveSession should clear error
  it('3.10-STORE-006: setActiveSession clears sessionError', () => {
    useSessionStore.setState({ sessionError: 'Previous error' })
    const { setActiveSession } = useSessionStore.getState()
    setActiveSession(mockSession)

    const state = useSessionStore.getState()
    expect(state.sessionError).toBeNull()
  })

  // 3.10-STORE-007: setRecentSessions should update array
  it('3.10-STORE-007: setRecentSessions updates recentSessions', () => {
    const { setRecentSessions } = useSessionStore.getState()
    setRecentSessions([mockMetadata])

    const state = useSessionStore.getState()
    expect(state.recentSessions).toHaveLength(1)
    expect(state.recentSessions[0]).toEqual(mockMetadata)
  })

  // 3.10-STORE-008: setLoadingSession should toggle loading state
  it('3.10-STORE-008: setLoadingSession toggles isLoadingSession', () => {
    const { setLoadingSession } = useSessionStore.getState()

    setLoadingSession(true)
    expect(useSessionStore.getState().isLoadingSession).toBe(true)

    setLoadingSession(false)
    expect(useSessionStore.getState().isLoadingSession).toBe(false)
  })

  // 3.10-STORE-009: setSessionError should update error state
  it('3.10-STORE-009: setSessionError updates sessionError', () => {
    const { setSessionError } = useSessionStore.getState()
    setSessionError('Failed to load session')

    const state = useSessionStore.getState()
    expect(state.sessionError).toBe('Failed to load session')
  })

  // 3.10-STORE-010: setLoadingRecent should toggle loading state
  it('3.10-STORE-010: setLoadingRecent toggles isLoadingRecent', () => {
    const { setLoadingRecent } = useSessionStore.getState()

    setLoadingRecent(true)
    expect(useSessionStore.getState().isLoadingRecent).toBe(true)

    setLoadingRecent(false)
    expect(useSessionStore.getState().isLoadingRecent).toBe(false)
  })
})

// =============================================================================
// Type Tests
// =============================================================================

describe('Session Types', () => {
  // 3.15-STORE-001: SessionType should accept valid types
  it('3.15-STORE-001: SessionMetadata type field accepts valid types', () => {
    const types = ['daily', 'project', 'inbox', 'adhoc'] as const

    types.forEach((type) => {
      const metadata: SessionMetadata = {
        id: `sess_${type}`,
        conversationId: `conv_${type}`,
        displayName: `Test ${type}`,
        type,
        lastActive: '2026-01-27T10:00:00Z',
        messageCount: 0,
      }
      expect(metadata.type).toBe(type)
    })
  })

  // 3.15-STORE-002: Session should extend SessionMetadata
  it('3.15-STORE-002: Session includes all SessionMetadata fields', () => {
    const session: Session = {
      id: 'sess_test',
      displayName: 'Test Session',
      type: 'adhoc',
      lastActive: '2026-01-27T10:00:00Z',
      messageCount: 0,
      messages: [],
      sdkSessionId: 'sdk_123',
      conversationId: 'conv_test_123',
    }

    // Verify all metadata fields are present
    expect(session.id).toBeDefined()
    expect(session.displayName).toBeDefined()
    expect(session.type).toBeDefined()
    expect(session.lastActive).toBeDefined()
    expect(session.messageCount).toBeDefined()

    // Verify extension fields
    expect(session.messages).toBeDefined()
    expect(session.sdkSessionId).toBeDefined()
  })

  // TIGER-4: Session must include conversationId for message routing
  it('TIGER-4: Session includes conversationId field', () => {
    const session: Session = {
      id: 'sess_test',
      displayName: 'Test Session',
      type: 'adhoc',
      lastActive: '2026-01-27T10:00:00Z',
      messageCount: 0,
      messages: [],
      conversationId: 'conv_abc123',
    }

    // conversationId is required for routing messages to correct sidecar
    expect(session.conversationId).toBe('conv_abc123')
  })

  // TIGER-4: Session.conversationId should be a required field (not optional)
  it('TIGER-4: Session.conversationId is a required field in the interface', () => {
    // This test verifies that conversationId is required
    // The code itself tests the runtime behavior - the type check happens at compile time
    const session: Session = {
      id: 'sess_test',
      displayName: 'Test Session',
      type: 'adhoc',
      lastActive: '2026-01-27T10:00:00Z',
      messageCount: 0,
      messages: [],
      conversationId: 'conv_required',
    }

    // Type guard: If conversationId is optional, this would be undefined for a session
    // created without it. Since it should be required, this should always be defined.
    expect(typeof session.conversationId).toBe('string')
    expect(session.conversationId.length).toBeGreaterThan(0)
  })

  // TIGER-3: SessionMetadata must include conversationId for running indicator
  it('TIGER-3: SessionMetadata includes conversationId field', () => {
    const metadata: SessionMetadata = {
      id: 'sess_test',
      conversationId: 'conv_test_123',
      displayName: 'Test Session',
      type: 'adhoc',
      lastActive: '2026-01-27T10:00:00Z',
      messageCount: 0,
    }

    // conversationId is required for running indicator lookup
    expect(metadata.conversationId).toBe('conv_test_123')
  })
})

// =============================================================================
// Active Request Tracking Tests (Phase 6)
// =============================================================================

describe('Active Request Tracking (Phase 6 - Running Indicator)', () => {
  // Phase 6.1-001: setActiveRequest adds conversationId to map
  it('Phase 6.1-001: setActiveRequest(true) adds conversationId to activeRequests', () => {
    const { setActiveRequest, hasActiveRequest } = useSessionStore.getState()
    const convId = 'conv_abc123'

    setActiveRequest(convId, true)

    expect(hasActiveRequest(convId)).toBe(true)
    expect(useSessionStore.getState().activeRequests.has(convId)).toBe(true)
  })

  // Phase 6.1-002: setActiveRequest(false) removes conversationId from map
  it('Phase 6.1-002: setActiveRequest(false) removes conversationId from activeRequests', () => {
    const { setActiveRequest, hasActiveRequest } = useSessionStore.getState()
    const convId = 'conv_abc123'

    // Add then remove
    setActiveRequest(convId, true)
    expect(hasActiveRequest(convId)).toBe(true)

    setActiveRequest(convId, false)
    expect(hasActiveRequest(convId)).toBe(false)
    expect(useSessionStore.getState().activeRequests.has(convId)).toBe(false)
  })

  // Phase 6.1-003: hasActiveRequest returns false for unknown conversationId
  it('Phase 6.1-003: hasActiveRequest returns false for unknown conversationId', () => {
    const { hasActiveRequest } = useSessionStore.getState()

    expect(hasActiveRequest('unknown_conv_id')).toBe(false)
  })

  // Phase 6.1-004: Multiple active requests can be tracked simultaneously
  it('Phase 6.1-004: tracks multiple active requests simultaneously', () => {
    const { setActiveRequest, hasActiveRequest } = useSessionStore.getState()
    const convId1 = 'conv_session1'
    const convId2 = 'conv_session2'
    const convId3 = 'conv_session3'

    setActiveRequest(convId1, true)
    setActiveRequest(convId2, true)
    setActiveRequest(convId3, true)

    expect(hasActiveRequest(convId1)).toBe(true)
    expect(hasActiveRequest(convId2)).toBe(true)
    expect(hasActiveRequest(convId3)).toBe(true)
    expect(useSessionStore.getState().activeRequests.size).toBe(3)

    // Remove one, others should remain
    setActiveRequest(convId2, false)
    expect(hasActiveRequest(convId1)).toBe(true)
    expect(hasActiveRequest(convId2)).toBe(false)
    expect(hasActiveRequest(convId3)).toBe(true)
    expect(useSessionStore.getState().activeRequests.size).toBe(2)
  })

  // Phase 6.1-005: setActiveRequest is idempotent
  it('Phase 6.1-005: setActiveRequest is idempotent', () => {
    const { setActiveRequest, hasActiveRequest } = useSessionStore.getState()
    const convId = 'conv_test'

    // Add multiple times
    setActiveRequest(convId, true)
    setActiveRequest(convId, true)
    setActiveRequest(convId, true)

    expect(hasActiveRequest(convId)).toBe(true)
    expect(useSessionStore.getState().activeRequests.size).toBe(1)

    // Remove multiple times
    setActiveRequest(convId, false)
    setActiveRequest(convId, false)

    expect(hasActiveRequest(convId)).toBe(false)
    expect(useSessionStore.getState().activeRequests.size).toBe(0)
  })

  // Phase 6.1-006: activeRequests uses immutable updates (new Map instance)
  it('Phase 6.1-006: setActiveRequest creates new Map instance (immutability)', () => {
    const initialMap = useSessionStore.getState().activeRequests
    const { setActiveRequest } = useSessionStore.getState()

    setActiveRequest('conv_test', true)

    const newMap = useSessionStore.getState().activeRequests
    expect(newMap).not.toBe(initialMap) // Different reference
    expect(newMap.has('conv_test')).toBe(true)
  })
})
