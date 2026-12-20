/**
 * SessionManager Streaming Tests
 * Phase 1: Concurrent Sessions - Task 1.3
 *
 * TDD RED Phase - Tests written BEFORE implementation.
 * These tests MUST FAIL until SessionManager streaming methods are implemented.
 *
 * SessionManager must be updated to manage StreamingSession instances:
 * - getOrCreateSession(sessionId, conversationId) - creates/retrieves StreamingSession
 * - Hard limit at 2 sessions (MAX_SESSIONS_PHASE1)
 * - destroySession(sessionId) - cleans up resources with atomic lock
 * - cleanupExcessSessions() - removes sessions beyond limit (ELEPHANT-E)
 * - sendMessage(sessionId, content) - delegates to StreamingSession.send()
 *
 * Pre-Mortem Mitigations Tested:
 * - TIGER-F: Atomic lock prevents race in destroySession
 * - ELEPHANT-E: cleanupExcessSessions() removes sessions beyond limit
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// =============================================================================
// Mocks
// =============================================================================

// Mock StreamingSession class
const mockStreamingSession = {
  send: vi.fn().mockResolvedValue('request_123'),
  destroy: vi.fn(),
  hasActiveRequest: vi.fn().mockReturnValue(false),
  getSnapshot: vi.fn().mockReturnValue({ value: 'idle' }),
  subscribe: vi.fn().mockReturnValue(() => {}),
  getCurrentRequestId: vi.fn().mockReturnValue(null),
  serialize: vi.fn().mockReturnValue({
    sessionId: 'test',
    conversationId: 'conv_test',
    sdkSessionId: null,
    messages: [],
    machineSnapshot: '{}',
    pendingUserMessage: null,
    lastAccessTime: Date.now(),
    serializedAt: Date.now(),
  }),
  setSessionType: vi.fn(),
  setActiveProjectName: vi.fn(),
  setOnboardingDisplayName: vi.fn(),
}

const MockStreamingSessionClass = vi.fn().mockImplementation(function() { return {
  ...mockStreamingSession,
  // Reset methods for each instance
  destroy: vi.fn(),
  hasActiveRequest: vi.fn().mockReturnValue(false),
  serialize: vi.fn().mockReturnValue({
    sessionId: 'test',
    conversationId: 'conv_test',
    sdkSessionId: null,
    messages: [],
    machineSnapshot: '{}',
    pendingUserMessage: null,
    lastAccessTime: Date.now(),
    serializedAt: Date.now(),
  }),
}; })

vi.mock('@/lib/sdk/streaming-session', () => ({
  StreamingSession: MockStreamingSessionClass,
}))

// Mock SessionLimits to enforce Phase 1 limit
vi.mock('@/lib/sdk/session-limits', () => ({
  sessionLimits: {
    getLimits: vi.fn().mockResolvedValue({ hot: 2, warm: 10, total: Infinity }),
    getMemoryPressure: vi.fn().mockResolvedValue('low'),
  },
  SessionLimits: vi.fn(),
}))

// Mock session storage
vi.mock('@/lib/sdk/session-storage', () => ({
  saveWarmSession: vi.fn(),
  getWarmSession: vi.fn().mockReturnValue(null),
  deleteWarmSession: vi.fn(),
  clearWarmTier: vi.fn(),
  getWarmSessionCount: vi.fn().mockReturnValue(0),
}))

// Mock SessionStore
const mockSessionStore = {
  get: vi.fn(),
  save: vi.fn(),
  list: vi.fn().mockResolvedValue([]),
  listActive: vi.fn().mockResolvedValue([]),
  findTodaysDailySession: vi.fn().mockResolvedValue(null),
  findSessionToResume: vi.fn().mockResolvedValue(null),
  findByProjectId: vi.fn().mockResolvedValue(null),
  updateActivity: vi.fn(),
  setActive: vi.fn(),
}

vi.mock('@/lib/sdk/session-store', () => ({
  SessionStore: vi.fn().mockImplementation(() => mockSessionStore),
  getSessionStore: vi.fn().mockReturnValue(mockSessionStore),
  resetSessionStore: vi.fn(),
}))

// =============================================================================
// Test Suite
// =============================================================================

describe('SessionManager - Streaming Methods', () => {
  let SessionManager: typeof import('@/lib/sdk/session-manager').SessionManager

  beforeEach(async () => {
    vi.clearAllMocks()
    MockStreamingSessionClass.mockClear()

    // Reset mock implementations
    mockStreamingSession.send.mockResolvedValue('request_123')
    mockStreamingSession.hasActiveRequest.mockReturnValue(false)

    // Dynamic import to get fresh module
    const module = await import('@/lib/sdk/session-manager')
    SessionManager = module.SessionManager
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  // ===========================================================================
  // getOrCreateSession() Tests
  // ===========================================================================

  describe('getOrCreateSession()', () => {
    it('creates new StreamingSession if not exists', async () => {
      const manager = new SessionManager(mockSessionStore as never)

      const session = await manager.getOrCreateStreamingSession('session_123', 'conv_456')

      // Should have created a new StreamingSession
      expect(MockStreamingSessionClass).toHaveBeenCalledWith('session_123', 'conv_456')
      expect(session).toBeDefined()
    })

    it('returns existing session if already created', async () => {
      const manager = new SessionManager(mockSessionStore as never)

      // Create session first time
      const session1 = await manager.getOrCreateStreamingSession('session_123', 'conv_456')

      // Get session second time
      const session2 = await manager.getOrCreateStreamingSession('session_123', 'conv_456')

      // Should return the same instance (only 1 constructor call)
      expect(MockStreamingSessionClass).toHaveBeenCalledTimes(1)
      expect(session1).toBe(session2)
    })

    it('demotes LRU session when creating 3rd session (Phase 2 tiered storage)', async () => {
      const manager = new SessionManager(mockSessionStore as never)

      // Create 2 sessions (at the hot tier limit)
      await manager.getOrCreateStreamingSession('session_1', 'conv_1')
      await manager.getOrCreateStreamingSession('session_2', 'conv_2')

      expect(manager.getStreamingSessionCount()).toBe(2)

      // Create 3rd session - should demote LRU to warm tier
      const session3 = await manager.getOrCreateStreamingSession('session_3', 'conv_3')

      // Should succeed (LRU demoted, new session created)
      expect(session3).toBeDefined()
      // Hot tier still at limit
      expect(manager.getStreamingSessionCount()).toBe(2)
      // session_3 and session_2 should be hot (session_1 demoted)
      expect(manager.hasStreamingSession('session_3')).toBe(true)
    })

    it('throws error when all sessions have active requests at limit', async () => {
      const manager = new SessionManager(mockSessionStore as never)

      // Create 2 sessions with active requests
      const session1 = await manager.getOrCreateStreamingSession('session_1', 'conv_1')
      const session2 = await manager.getOrCreateStreamingSession('session_2', 'conv_2')

      // Mark both as having active requests
      ;(session1 as { hasActiveRequest: () => boolean }).hasActiveRequest = () => true
      ;(session2 as { hasActiveRequest: () => boolean }).hasActiveRequest = () => true

      // Attempt to create 3rd session should throw (can't demote any)
      await expect(
        manager.getOrCreateStreamingSession('session_3', 'conv_3')
      ).rejects.toThrow(/all hot sessions have active requests/i)
    })

    it('tracks session count correctly', async () => {
      const manager = new SessionManager(mockSessionStore as never)

      expect(manager.getStreamingSessionCount()).toBe(0)

      await manager.getOrCreateStreamingSession('session_1', 'conv_1')
      expect(manager.getStreamingSessionCount()).toBe(1)

      await manager.getOrCreateStreamingSession('session_2', 'conv_2')
      expect(manager.getStreamingSessionCount()).toBe(2)

      // Same session doesn't increase count
      await manager.getOrCreateStreamingSession('session_1', 'conv_1')
      expect(manager.getStreamingSessionCount()).toBe(2)
    })

    it('allows creating session after one is destroyed', async () => {
      const manager = new SessionManager(mockSessionStore as never)

      // Create 2 sessions
      await manager.getOrCreateStreamingSession('session_1', 'conv_1')
      await manager.getOrCreateStreamingSession('session_2', 'conv_2')

      // Destroy one
      await manager.destroyStreamingSession('session_1')

      // Now should be able to create a new one
      await expect(
        manager.getOrCreateStreamingSession('session_3', 'conv_3')
      ).resolves.toBeDefined()

      expect(manager.getStreamingSessionCount()).toBe(2)
    })
  })

  // ===========================================================================
  // sendMessage() Tests
  // ===========================================================================

  describe('sendMessage()', () => {
    it('delegates to StreamingSession.send()', async () => {
      const manager = new SessionManager(mockSessionStore as never)
      await manager.getOrCreateStreamingSession('session_123', 'conv_456')

      const mockSend = vi.fn().mockResolvedValue('request_abc')
      MockStreamingSessionClass.mock.results[0].value.send = mockSend

      const requestId = await manager.sendStreamingMessage('session_123', 'Hello world')

      expect(mockSend).toHaveBeenCalledWith('Hello world')
      expect(requestId).toBe('request_abc')
    })

    it('throws error if session not found', async () => {
      const manager = new SessionManager(mockSessionStore as never)

      await expect(
        manager.sendStreamingMessage('nonexistent_session', 'Hello')
      ).rejects.toThrow(/session.*not.*found|no.*session/i)
    })

    it('returns requestId from session.send()', async () => {
      const manager = new SessionManager(mockSessionStore as never)
      await manager.getOrCreateStreamingSession('session_123', 'conv_456')

      const expectedRequestId = 'unique_request_id_789'
      MockStreamingSessionClass.mock.results[0].value.send = vi.fn().mockResolvedValue(expectedRequestId)

      const requestId = await manager.sendStreamingMessage('session_123', 'Test message')

      expect(requestId).toBe(expectedRequestId)
    })

    it('propagates errors from StreamingSession.send()', async () => {
      const manager = new SessionManager(mockSessionStore as never)
      await manager.getOrCreateStreamingSession('session_123', 'conv_456')

      MockStreamingSessionClass.mock.results[0].value.send = vi.fn().mockRejectedValue(
        new Error('IPC failed')
      )

      await expect(
        manager.sendStreamingMessage('session_123', 'Hello')
      ).rejects.toThrow('IPC failed')
    })
  })

  // ===========================================================================
  // destroySession() Tests
  // ===========================================================================

  describe('destroySession()', () => {
    it('destroys session and removes from map', async () => {
      const manager = new SessionManager(mockSessionStore as never)
      await manager.getOrCreateStreamingSession('session_123', 'conv_456')

      expect(manager.getStreamingSessionCount()).toBe(1)
      expect(manager.hasStreamingSession('session_123')).toBe(true)

      await manager.destroyStreamingSession('session_123')

      expect(manager.getStreamingSessionCount()).toBe(0)
      expect(manager.hasStreamingSession('session_123')).toBe(false)

      // Verify StreamingSession.destroy() was called
      expect(MockStreamingSessionClass.mock.results[0].value.destroy).toHaveBeenCalled()
    })

    it('throws error if session has in-flight request', async () => {
      const manager = new SessionManager(mockSessionStore as never)
      await manager.getOrCreateStreamingSession('session_123', 'conv_456')

      // Mock active request
      MockStreamingSessionClass.mock.results[0].value.hasActiveRequest = vi.fn().mockReturnValue(true)

      await expect(
        manager.destroyStreamingSession('session_123')
      ).rejects.toThrow(/active.*request|in.*flight|cannot.*destroy/i)
    })

    it('is idempotent (calling twice is safe)', async () => {
      const manager = new SessionManager(mockSessionStore as never)
      await manager.getOrCreateStreamingSession('session_123', 'conv_456')

      // Destroy twice
      await manager.destroyStreamingSession('session_123')
      await manager.destroyStreamingSession('session_123') // Should not throw

      expect(manager.getStreamingSessionCount()).toBe(0)
      // StreamingSession.destroy() should only be called once
      expect(MockStreamingSessionClass.mock.results[0].value.destroy).toHaveBeenCalledTimes(1)
    })

    it('prevents concurrent destroy calls (TIGER-F atomic lock)', async () => {
      const manager = new SessionManager(mockSessionStore as never)
      await manager.getOrCreateStreamingSession('session_123', 'conv_456')

      // Slow down destroy to simulate race condition
      let destroyResolve: () => void
      const destroyPromise = new Promise<void>(resolve => {
        destroyResolve = resolve
      })

      MockStreamingSessionClass.mock.results[0].value.destroy = vi.fn().mockImplementation(() => {
        return destroyPromise
      })

      // Start two concurrent destroy calls
      const destroy1 = manager.destroyStreamingSession('session_123')
      const destroy2 = manager.destroyStreamingSession('session_123')

      // Resolve the slow destroy
      destroyResolve!()

      // Both should complete without error
      await Promise.all([destroy1, destroy2])

      // Session.destroy() should only be called ONCE (atomic lock)
      expect(MockStreamingSessionClass.mock.results[0].value.destroy).toHaveBeenCalledTimes(1)
    })

    it('force option destroys even with active request', async () => {
      const manager = new SessionManager(mockSessionStore as never)
      await manager.getOrCreateStreamingSession('session_123', 'conv_456')

      // Mock active request
      MockStreamingSessionClass.mock.results[0].value.hasActiveRequest = vi.fn().mockReturnValue(true)

      // With force=true, should succeed
      await manager.destroyStreamingSession('session_123', { force: true })

      expect(manager.hasStreamingSession('session_123')).toBe(false)
    })
  })

  // ===========================================================================
  // cleanupExcessSessions() Tests - ELEPHANT-E
  // ===========================================================================

  describe('cleanupExcessSessions() - ELEPHANT-E', () => {
    it('removes sessions beyond MAX_SESSIONS_PHASE1 limit', async () => {
      const manager = new SessionManager(mockSessionStore as never)

      // Manually inject 3 sessions to simulate overflow (bypassing the limit check for test setup)
      // This tests the cleanup function itself
      const sessions = new Map<string, { destroy: ReturnType<typeof vi.fn>, hasActiveRequest: () => boolean, createdAt: number }>()
      sessions.set('session_1', {
        destroy: vi.fn(),
        hasActiveRequest: () => false,
        createdAt: Date.now() - 3000,
      })
      sessions.set('session_2', {
        destroy: vi.fn(),
        hasActiveRequest: () => false,
        createdAt: Date.now() - 2000,
      })
      sessions.set('session_3', {
        destroy: vi.fn(),
        hasActiveRequest: () => false,
        createdAt: Date.now() - 1000,
      })

      // Inject sessions into manager (implementation detail)
      ;(manager as unknown as { streamingSessions: Map<string, unknown> }).streamingSessions = sessions

      // Cleanup should remove the oldest session (session_1)
      const removed = await manager.cleanupExcessStreamingSessions()

      expect(removed).toBe(1)
      expect(sessions.has('session_1')).toBe(false)
      expect(sessions.has('session_2')).toBe(true)
      expect(sessions.has('session_3')).toBe(true)
    })

    it('preserves sessions with in-flight requests', async () => {
      const manager = new SessionManager(mockSessionStore as never)

      // Setup 3 sessions, oldest has active request
      const sessions = new Map<string, { destroy: ReturnType<typeof vi.fn>, hasActiveRequest: () => boolean, createdAt: number }>()
      sessions.set('session_1', {
        destroy: vi.fn(),
        hasActiveRequest: () => true, // Active request - should be preserved
        createdAt: Date.now() - 3000,
      })
      sessions.set('session_2', {
        destroy: vi.fn(),
        hasActiveRequest: () => false,
        createdAt: Date.now() - 2000,
      })
      sessions.set('session_3', {
        destroy: vi.fn(),
        hasActiveRequest: () => false,
        createdAt: Date.now() - 1000,
      })

      ;(manager as unknown as { streamingSessions: Map<string, unknown> }).streamingSessions = sessions

      // Cleanup should remove session_2 (oldest without active request)
      const removed = await manager.cleanupExcessStreamingSessions()

      expect(removed).toBe(1)
      expect(sessions.has('session_1')).toBe(true) // Preserved due to active request
      expect(sessions.has('session_2')).toBe(false) // Removed
      expect(sessions.has('session_3')).toBe(true)
    })

    it('cleans oldest sessions first', async () => {
      const manager = new SessionManager(mockSessionStore as never)

      // Setup 4 sessions (2 over limit)
      const sessions = new Map<string, { destroy: ReturnType<typeof vi.fn>, hasActiveRequest: () => boolean, createdAt: number }>()
      sessions.set('oldest', {
        destroy: vi.fn(),
        hasActiveRequest: () => false,
        createdAt: Date.now() - 4000,
      })
      sessions.set('older', {
        destroy: vi.fn(),
        hasActiveRequest: () => false,
        createdAt: Date.now() - 3000,
      })
      sessions.set('newer', {
        destroy: vi.fn(),
        hasActiveRequest: () => false,
        createdAt: Date.now() - 2000,
      })
      sessions.set('newest', {
        destroy: vi.fn(),
        hasActiveRequest: () => false,
        createdAt: Date.now() - 1000,
      })

      ;(manager as unknown as { streamingSessions: Map<string, unknown> }).streamingSessions = sessions

      // Cleanup should remove 2 oldest (oldest, older)
      const removed = await manager.cleanupExcessStreamingSessions()

      expect(removed).toBe(2)
      expect(sessions.has('oldest')).toBe(false)
      expect(sessions.has('older')).toBe(false)
      expect(sessions.has('newer')).toBe(true)
      expect(sessions.has('newest')).toBe(true)
    })

    it('returns 0 when under limit', async () => {
      const manager = new SessionManager(mockSessionStore as never)

      // Only 1 session (under limit of 2)
      await manager.getOrCreateStreamingSession('session_1', 'conv_1')

      const removed = await manager.cleanupExcessStreamingSessions()

      expect(removed).toBe(0)
      expect(manager.getStreamingSessionCount()).toBe(1)
    })

    it('handles empty session map', async () => {
      const manager = new SessionManager(mockSessionStore as never)

      // No sessions
      const removed = await manager.cleanupExcessStreamingSessions()

      expect(removed).toBe(0)
    })
  })

  // ===========================================================================
  // Helper Methods Tests
  // ===========================================================================

  describe('helper methods', () => {
    it('getStreamingSessionCount() returns correct count', async () => {
      const manager = new SessionManager(mockSessionStore as never)

      expect(manager.getStreamingSessionCount()).toBe(0)

      await manager.getOrCreateStreamingSession('s1', 'c1')
      expect(manager.getStreamingSessionCount()).toBe(1)

      await manager.getOrCreateStreamingSession('s2', 'c2')
      expect(manager.getStreamingSessionCount()).toBe(2)

      await manager.destroyStreamingSession('s1')
      expect(manager.getStreamingSessionCount()).toBe(1)
    })

    it('hasStreamingSession() checks existence correctly', async () => {
      const manager = new SessionManager(mockSessionStore as never)

      expect(manager.hasStreamingSession('nonexistent')).toBe(false)

      await manager.getOrCreateStreamingSession('session_123', 'conv_456')
      expect(manager.hasStreamingSession('session_123')).toBe(true)
      expect(manager.hasStreamingSession('other_session')).toBe(false)

      await manager.destroyStreamingSession('session_123')
      expect(manager.hasStreamingSession('session_123')).toBe(false)
    })

    it('getStreamingSessionIds() returns all session IDs', async () => {
      const manager = new SessionManager(mockSessionStore as never)

      expect(manager.getStreamingSessionIds()).toEqual([])

      await manager.getOrCreateStreamingSession('session_1', 'conv_1')
      await manager.getOrCreateStreamingSession('session_2', 'conv_2')

      const ids = manager.getStreamingSessionIds()
      expect(ids).toHaveLength(2)
      expect(ids).toContain('session_1')
      expect(ids).toContain('session_2')
    })

    it('getStreamingSession() returns session or undefined', async () => {
      const manager = new SessionManager(mockSessionStore as never)

      expect(manager.getStreamingSession('nonexistent')).toBeUndefined()

      await manager.getOrCreateStreamingSession('session_123', 'conv_456')
      const session = manager.getStreamingSession('session_123')
      expect(session).toBeDefined()
    })
  })

  // ===========================================================================
  // Edge Cases Tests
  // ===========================================================================

  describe('edge cases', () => {
    it('handles destroy during active request gracefully', async () => {
      const manager = new SessionManager(mockSessionStore as never)
      await manager.getOrCreateStreamingSession('session_123', 'conv_456')

      // Start a "send" that takes time
      let sendResolve: (value: string) => void
      MockStreamingSessionClass.mock.results[0].value.send = vi.fn().mockImplementation(
        () => new Promise(resolve => { sendResolve = resolve })
      )
      MockStreamingSessionClass.mock.results[0].value.hasActiveRequest = vi.fn().mockReturnValue(true)

      // Start sending message
      const sendPromise = manager.sendStreamingMessage('session_123', 'Hello')

      // Try to destroy while send is in flight (should throw without force)
      await expect(
        manager.destroyStreamingSession('session_123')
      ).rejects.toThrow(/active.*request/i)

      // Complete the send
      sendResolve!('request_id')
      await sendPromise

      // Now destroy should work (after marking hasActiveRequest = false)
      MockStreamingSessionClass.mock.results[0].value.hasActiveRequest = vi.fn().mockReturnValue(false)
      await manager.destroyStreamingSession('session_123')
      expect(manager.hasStreamingSession('session_123')).toBe(false)
    })

    it('handles concurrent destroy attempts (TIGER-F)', async () => {
      const manager = new SessionManager(mockSessionStore as never)
      await manager.getOrCreateStreamingSession('session_123', 'conv_456')

      // Add artificial delay to destroy
      let destroyCallCount = 0
      MockStreamingSessionClass.mock.results[0].value.destroy = vi.fn().mockImplementation(
        async () => {
          destroyCallCount++
          await new Promise(resolve => setTimeout(resolve, 50))
        }
      )

      // Launch 5 concurrent destroy calls
      const destroyPromises = [
        manager.destroyStreamingSession('session_123'),
        manager.destroyStreamingSession('session_123'),
        manager.destroyStreamingSession('session_123'),
        manager.destroyStreamingSession('session_123'),
        manager.destroyStreamingSession('session_123'),
      ]

      // All should complete without errors
      await Promise.all(destroyPromises)

      // But destroy should only be called ONCE
      expect(destroyCallCount).toBe(1)
    })

    it('getOrCreateStreamingSession is safe during concurrent calls for same session', async () => {
      const manager = new SessionManager(mockSessionStore as never)

      // Launch multiple concurrent calls for the same session
      const [s1, s2, s3] = await Promise.all([
        manager.getOrCreateStreamingSession('session_123', 'conv_456'),
        manager.getOrCreateStreamingSession('session_123', 'conv_456'),
        manager.getOrCreateStreamingSession('session_123', 'conv_456'),
      ])

      // Should all return the same session
      expect(s1).toBe(s2)
      expect(s2).toBe(s3)

      // Should only create one StreamingSession
      expect(MockStreamingSessionClass).toHaveBeenCalledTimes(1)
    })

    it('getOrCreateStreamingSession handles concurrent calls for different sessions', async () => {
      const manager = new SessionManager(mockSessionStore as never)

      // Launch concurrent calls for different sessions
      const [s1, s2] = await Promise.all([
        manager.getOrCreateStreamingSession('session_1', 'conv_1'),
        manager.getOrCreateStreamingSession('session_2', 'conv_2'),
      ])

      // Should create 2 different sessions
      expect(s1).not.toBe(s2)
      expect(MockStreamingSessionClass).toHaveBeenCalledTimes(2)
      expect(manager.getStreamingSessionCount()).toBe(2)
    })
  })

  // ===========================================================================
  // Constants Tests
  // ===========================================================================

  describe('constants', () => {
    it('exports MAX_SESSIONS_PHASE1 constant', async () => {
      const module = await import('@/lib/sdk/session-manager')
      expect(module.MAX_SESSIONS_PHASE1).toBe(2)
    })
  })
})
