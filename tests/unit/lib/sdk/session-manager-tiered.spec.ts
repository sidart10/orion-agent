/**
 * Session Manager Tiered Storage Tests
 * Phase 2: Concurrent Sessions - Task 2.3
 *
 * TDD RED Phase - Tests written BEFORE implementation.
 * These tests MUST FAIL until SessionManager is updated with tiered storage.
 *
 * Tiered Storage Architecture:
 * - Hot: Full StreamingSession in memory (XState actor running)
 * - Warm: Serialized state in localStorage (quick restore ~50ms)
 * - Cold: Session ID only, full reload from SQLite (~200ms)
 *
 * Key behaviors:
 * - Automatic tier promotion (cold → warm → hot) on access
 * - LRU demotion (hot → warm → cold) when at limit
 * - Active requests block demotion (TIGER-2)
 * - Dynamic limits based on RAM
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// =============================================================================
// Mocks
// =============================================================================

// Mock StreamingSession
const mockStreamingSessions: Map<string, {
  sessionId: string
  conversationId: string
  hasActiveRequest: ReturnType<typeof vi.fn>
  serialize: ReturnType<typeof vi.fn>
  destroy: ReturnType<typeof vi.fn>
  getRuntimeSessionId: ReturnType<typeof vi.fn>
  send: ReturnType<typeof vi.fn>
}> = new Map()

const createMockStreamingSession = (sessionId: string, conversationId: string) => {
  const session = {
    sessionId,
    conversationId,
    hasActiveRequest: vi.fn().mockReturnValue(false),
    serialize: vi.fn().mockReturnValue({
      sessionId,
      conversationId,
      sdkSessionId: null,
      messages: [],
      machineSnapshot: JSON.stringify({ value: 'idle', context: { messages: [] } }),
      pendingUserMessage: null,
      lastAccessTime: Date.now(),
      serializedAt: Date.now(),
    }),
    destroy: vi.fn(),
    getRuntimeSessionId: vi.fn().mockReturnValue(null),
    send: vi.fn().mockResolvedValue('request_123'),
    setSessionType: vi.fn(),
    setActiveProjectName: vi.fn(),
    setOnboardingDisplayName: vi.fn(),
  }
  mockStreamingSessions.set(sessionId, session)
  return session
}

// Mock StreamingSession as a real class so `new StreamingSession(...)` works.
// vi.fn().mockImplementation() produces an arrow function which cannot be
// called with `new` — causing "is not a constructor" errors.
class MockStreamingSessionClass {
  sessionId: string
  conversationId: string
  hasActiveRequest: ReturnType<typeof vi.fn>
  serialize: ReturnType<typeof vi.fn>
  destroy: ReturnType<typeof vi.fn>
  getRuntimeSessionId: ReturnType<typeof vi.fn>
  send: ReturnType<typeof vi.fn>
  setSessionType: ReturnType<typeof vi.fn>
  setActiveProjectName: ReturnType<typeof vi.fn>
  setOnboardingDisplayName: ReturnType<typeof vi.fn>

  constructor(sessionId: string, conversationId: string) {
    const mock = createMockStreamingSession(sessionId, conversationId)
    this.sessionId = mock.sessionId
    this.conversationId = mock.conversationId
    this.hasActiveRequest = mock.hasActiveRequest
    this.serialize = mock.serialize
    this.destroy = mock.destroy
    this.getRuntimeSessionId = mock.getRuntimeSessionId
    this.send = mock.send
    this.setSessionType = mock.setSessionType
    this.setActiveProjectName = mock.setActiveProjectName
    this.setOnboardingDisplayName = mock.setOnboardingDisplayName
  }

  static restore = vi.fn().mockImplementation((state: { sessionId: string; conversationId: string }) => {
    return createMockStreamingSession(state.sessionId, state.conversationId)
  })
}

vi.mock('@/lib/sdk/streaming-session', () => ({
  StreamingSession: MockStreamingSessionClass,
}))

// Mock SessionLimits
const mockGetLimits = vi.fn()
const mockGetMemoryPressure = vi.fn()

vi.mock('@/lib/sdk/session-limits', () => ({
  sessionLimits: {
    getLimits: () => mockGetLimits(),
    getMemoryPressure: () => mockGetMemoryPressure(),
  },
  SessionLimits: vi.fn(),
}))

// Mock session storage (warm tier)
const mockWarmStorage: Map<string, unknown> = new Map()

vi.mock('@/lib/sdk/session-storage', () => ({
  saveWarmSession: vi.fn((state: { sessionId: string }) => {
    mockWarmStorage.set(state.sessionId, state)
  }),
  getWarmSession: vi.fn((sessionId: string) => mockWarmStorage.get(sessionId) ?? null),
  getWarmSessions: vi.fn(() => Object.fromEntries(mockWarmStorage)),
  deleteWarmSession: vi.fn((sessionId: string) => mockWarmStorage.delete(sessionId)),
  clearWarmTier: vi.fn(() => mockWarmStorage.clear()),
  getWarmSessionCount: vi.fn(() => mockWarmStorage.size),
}))

// Mock SessionStore (for cold tier DB access)
const mockSessionStore = {
  initialize: vi.fn().mockResolvedValue(undefined),
  getSession: vi.fn().mockResolvedValue(null),
  createSession: vi.fn().mockResolvedValue({ id: 'session_new' }),
  updateSession: vi.fn().mockResolvedValue(undefined),
}

// =============================================================================
// Test Data
// =============================================================================

const createSerializedState = (sessionId: string) => ({
  sessionId,
  conversationId: `conv_${sessionId}`,
  sdkSessionId: `sdk_${sessionId}`,
  messages: [{ id: 'msg_1', role: 'user', content: 'test' }],
  machineSnapshot: JSON.stringify({ value: 'idle', context: { messages: [] } }),
  pendingUserMessage: null,
  lastAccessTime: Date.now(),
  serializedAt: Date.now(),
})

// =============================================================================
// Test Suite
// =============================================================================

describe('SessionManager Tiered Storage (Phase 2)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockStreamingSessions.clear()
    mockWarmStorage.clear()

    // Default: 67 hot sessions (8GB machine)
    mockGetLimits.mockResolvedValue({ hot: 67, warm: 335, total: Infinity })
    mockGetMemoryPressure.mockResolvedValue('low')
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  // ===========================================================================
  // Hot Tier Tests
  // ===========================================================================

  describe('hot tier', () => {
    it('creates session in hot tier by default', async () => {
      const { SessionManager } = await import('@/lib/sdk/session-manager')
      const { SessionStore } = await import('@/lib/sdk/session-store')

      const manager = new SessionManager(new SessionStore())
      const session = await manager.getOrCreateStreamingSession('session_1', 'conv_1')

      expect(session).toBeDefined()

      // Should be in hot tier
      const stats = manager.getSessionStats()
      expect(stats.hot).toBe(1)
      expect(stats.warm).toBe(0)
      expect(stats.cold).toBe(0)
    })

    it('returns existing hot session on subsequent calls', async () => {
      const { SessionManager } = await import('@/lib/sdk/session-manager')
      const { SessionStore } = await import('@/lib/sdk/session-store')

      const manager = new SessionManager(new SessionStore())

      const session1 = await manager.getOrCreateStreamingSession('session_1', 'conv_1')
      const session2 = await manager.getOrCreateStreamingSession('session_1', 'conv_1')

      expect(session1).toBe(session2)

      // Still only 1 hot session
      const stats = manager.getSessionStats()
      expect(stats.hot).toBe(1)
    })

    it('tracks access time for LRU ordering', async () => {
      const { SessionManager } = await import('@/lib/sdk/session-manager')
      const { SessionStore } = await import('@/lib/sdk/session-store')

      const manager = new SessionManager(new SessionStore())

      // Create sessions in order
      await manager.getOrCreateStreamingSession('session_1', 'conv_1')
      await manager.getOrCreateStreamingSession('session_2', 'conv_2')

      // Wait a bit, then access session_1 (makes it more recent)
      await new Promise(resolve => setTimeout(resolve, 10))
      await manager.getOrCreateStreamingSession('session_1', 'conv_1')

      // session_2 should now be LRU (oldest accessed)
      const lru = manager.getLRUSession()
      expect(lru?.sessionId).toBe('session_2')
    })
  })

  // ===========================================================================
  // Warm Tier Tests
  // ===========================================================================

  describe('warm tier', () => {
    it('demotes LRU session to warm when hot limit reached', async () => {
      const { SessionManager } = await import('@/lib/sdk/session-manager')
      const { SessionStore } = await import('@/lib/sdk/session-store')

      // Set very low hot limit for testing
      mockGetLimits.mockResolvedValue({ hot: 2, warm: 10, total: Infinity })

      const manager = new SessionManager(new SessionStore())

      // Create 2 sessions (at limit)
      await manager.getOrCreateStreamingSession('session_1', 'conv_1')
      await manager.getOrCreateStreamingSession('session_2', 'conv_2')

      // Create third session - should demote LRU
      await manager.getOrCreateStreamingSession('session_3', 'conv_3')

      const stats = manager.getSessionStats()
      expect(stats.hot).toBe(2) // Still at limit
      expect(stats.warm).toBe(1) // One demoted
    })

    it('promotes warm session to hot on access', async () => {
      const { SessionManager } = await import('@/lib/sdk/session-manager')
      const { SessionStore } = await import('@/lib/sdk/session-store')

      mockGetLimits.mockResolvedValue({ hot: 2, warm: 10, total: Infinity })

      const manager = new SessionManager(new SessionStore())

      // Create 3 sessions (session_1 gets demoted to warm)
      await manager.getOrCreateStreamingSession('session_1', 'conv_1')
      await manager.getOrCreateStreamingSession('session_2', 'conv_2')
      await manager.getOrCreateStreamingSession('session_3', 'conv_3')

      // Verify session_1 is in warm tier
      let stats = manager.getSessionStats()
      expect(stats.warm).toBe(1)

      // Access session_1 - should promote to hot
      await manager.getOrCreateStreamingSession('session_1', 'conv_1')

      stats = manager.getSessionStats()
      // session_1 should be hot now, another session demoted to warm
      expect(stats.hot).toBe(2)
      expect(stats.warm).toBe(1)
    })

    it('preserves session state through warm tier demotion/promotion', async () => {
      const { SessionManager } = await import('@/lib/sdk/session-manager')
      const { SessionStore } = await import('@/lib/sdk/session-store')
      const { saveWarmSession, getWarmSession } = await import('@/lib/sdk/session-storage')

      mockGetLimits.mockResolvedValue({ hot: 1, warm: 10, total: Infinity })

      const manager = new SessionManager(new SessionStore())

      // Create session and set some state
      const original = await manager.getOrCreateStreamingSession('session_1', 'conv_1')

      // Create second session (demotes session_1 to warm)
      await manager.getOrCreateStreamingSession('session_2', 'conv_2')

      // Verify serialize was called on demotion
      expect(original.serialize).toHaveBeenCalled()
      expect(saveWarmSession).toHaveBeenCalled()

      // Access session_1 again (promotes from warm)
      await manager.getOrCreateStreamingSession('session_1', 'conv_1')

      // Should have retrieved from warm storage
      expect(getWarmSession).toHaveBeenCalledWith('session_1')
    })

    it('demotes warm sessions to cold when warm limit reached', async () => {
      const { SessionManager } = await import('@/lib/sdk/session-manager')
      const { SessionStore } = await import('@/lib/sdk/session-store')

      // Very low limits for testing
      mockGetLimits.mockResolvedValue({ hot: 1, warm: 2, total: Infinity })

      const manager = new SessionManager(new SessionStore())

      // Create 4 sessions: 1 hot, 2 warm, 1 should go to cold
      await manager.getOrCreateStreamingSession('session_1', 'conv_1')
      await manager.getOrCreateStreamingSession('session_2', 'conv_2')
      await manager.getOrCreateStreamingSession('session_3', 'conv_3')
      await manager.getOrCreateStreamingSession('session_4', 'conv_4')

      const stats = manager.getSessionStats()
      expect(stats.hot).toBe(1)
      expect(stats.warm).toBeLessThanOrEqual(2)
      expect(stats.cold).toBeGreaterThanOrEqual(1)
    })
  })

  // ===========================================================================
  // Cold Tier Tests
  // ===========================================================================

  describe('cold tier', () => {
    it('promotes cold session to hot on access (loads from DB)', async () => {
      const { SessionManager } = await import('@/lib/sdk/session-manager')
      const { SessionStore } = await import('@/lib/sdk/session-store')

      mockGetLimits.mockResolvedValue({ hot: 1, warm: 1, total: Infinity })

      const manager = new SessionManager(new SessionStore())

      // Pre-populate cold tier
      manager.registerColdSession('session_cold')

      // Access cold session - should promote to hot
      const session = await manager.getOrCreateStreamingSession('session_cold', 'conv_cold')

      expect(session).toBeDefined()

      const stats = manager.getSessionStats()
      expect(stats.hot).toBe(1)
    })

    it('cold tier has unlimited capacity', async () => {
      const { SessionManager } = await import('@/lib/sdk/session-manager')
      const { SessionStore } = await import('@/lib/sdk/session-store')

      mockGetLimits.mockResolvedValue({ hot: 1, warm: 1, total: Infinity })

      const manager = new SessionManager(new SessionStore())

      // Register many cold sessions
      for (let i = 0; i < 1000; i++) {
        manager.registerColdSession(`session_${i}`)
      }

      const stats = manager.getSessionStats()
      expect(stats.cold).toBe(1000)
    })
  })

  // ===========================================================================
  // TIGER-2: Active Request Protection Tests
  // ===========================================================================

  describe('TIGER-2: active request protection', () => {
    it('does NOT demote session with active request', async () => {
      const { SessionManager } = await import('@/lib/sdk/session-manager')
      const { SessionStore } = await import('@/lib/sdk/session-store')

      mockGetLimits.mockResolvedValue({ hot: 2, warm: 10, total: Infinity })

      const manager = new SessionManager(new SessionStore())

      // Create 2 sessions
      await manager.getOrCreateStreamingSession('session_1', 'conv_1')
      await manager.getOrCreateStreamingSession('session_2', 'conv_2')

      // Mark session_1 as having active request
      const session1 = mockStreamingSessions.get('session_1')
      session1!.hasActiveRequest.mockReturnValue(true)

      // Create third session - should NOT demote session_1
      await manager.getOrCreateStreamingSession('session_3', 'conv_3')

      // session_1 should still be in hot tier (not destroyed)
      expect(session1!.destroy).not.toHaveBeenCalled()

      // session_2 should have been demoted instead
      const session2 = mockStreamingSessions.get('session_2')
      expect(session2!.serialize).toHaveBeenCalled()
    })

    it('throws error when all hot sessions have active requests', async () => {
      const { SessionManager } = await import('@/lib/sdk/session-manager')
      const { SessionStore } = await import('@/lib/sdk/session-store')

      mockGetLimits.mockResolvedValue({ hot: 2, warm: 10, total: Infinity })

      const manager = new SessionManager(new SessionStore())

      // Create 2 sessions with active requests
      await manager.getOrCreateStreamingSession('session_1', 'conv_1')
      await manager.getOrCreateStreamingSession('session_2', 'conv_2')

      mockStreamingSessions.get('session_1')!.hasActiveRequest.mockReturnValue(true)
      mockStreamingSessions.get('session_2')!.hasActiveRequest.mockReturnValue(true)

      // Trying to create third should throw
      await expect(
        manager.getOrCreateStreamingSession('session_3', 'conv_3')
      ).rejects.toThrow(/all hot sessions have active requests/i)
    })
  })

  // ===========================================================================
  // getSessionStats() Tests
  // ===========================================================================

  describe('getSessionStats()', () => {
    it('returns accurate tier counts', async () => {
      const { SessionManager } = await import('@/lib/sdk/session-manager')
      const { SessionStore } = await import('@/lib/sdk/session-store')

      mockGetLimits.mockResolvedValue({ hot: 2, warm: 3, total: Infinity })

      const manager = new SessionManager(new SessionStore())

      // Create various sessions
      await manager.getOrCreateStreamingSession('session_1', 'conv_1')
      await manager.getOrCreateStreamingSession('session_2', 'conv_2')
      await manager.getOrCreateStreamingSession('session_3', 'conv_3') // Demotes one

      manager.registerColdSession('session_cold_1')
      manager.registerColdSession('session_cold_2')

      const stats = manager.getSessionStats()

      expect(stats).toHaveProperty('hot')
      expect(stats).toHaveProperty('warm')
      expect(stats).toHaveProperty('cold')
      expect(stats).toHaveProperty('maxHot')
      expect(stats).toHaveProperty('memoryPressure')

      expect(stats.hot + stats.warm + stats.cold).toBeGreaterThanOrEqual(5)
    })

    it('includes maxHot from SessionLimits', async () => {
      const { SessionManager } = await import('@/lib/sdk/session-manager')
      const { SessionStore } = await import('@/lib/sdk/session-store')

      mockGetLimits.mockResolvedValue({ hot: 67, warm: 335, total: Infinity })

      const manager = new SessionManager(new SessionStore())
      // Use async version to get fresh limits from mock
      const stats = await manager.getSessionStatsAsync()

      expect(stats.maxHot).toBe(67)
    })

    it('includes memory pressure level', async () => {
      const { SessionManager } = await import('@/lib/sdk/session-manager')
      const { SessionStore } = await import('@/lib/sdk/session-store')

      mockGetMemoryPressure.mockResolvedValue('medium')

      const manager = new SessionManager(new SessionStore())
      // Use async version to get fresh memory pressure from mock
      const stats = await manager.getSessionStatsAsync()

      expect(stats.memoryPressure).toBe('medium')
    })
  })

  // ===========================================================================
  // demoteIdleSessions() Tests
  // ===========================================================================

  describe('demoteIdleSessions()', () => {
    it('demotes specified number of idle sessions', async () => {
      const { SessionManager } = await import('@/lib/sdk/session-manager')
      const { SessionStore } = await import('@/lib/sdk/session-store')

      mockGetLimits.mockResolvedValue({ hot: 10, warm: 50, total: Infinity })

      const manager = new SessionManager(new SessionStore())

      // Create 5 sessions
      for (let i = 1; i <= 5; i++) {
        await manager.getOrCreateStreamingSession(`session_${i}`, `conv_${i}`)
      }

      expect(manager.getSessionStats().hot).toBe(5)

      // Demote 3
      await manager.demoteIdleSessions(3)

      const stats = manager.getSessionStats()
      expect(stats.hot).toBe(2)
      expect(stats.warm).toBe(3)
    })

    it('skips sessions with active requests', async () => {
      const { SessionManager } = await import('@/lib/sdk/session-manager')
      const { SessionStore } = await import('@/lib/sdk/session-store')

      mockGetLimits.mockResolvedValue({ hot: 10, warm: 50, total: Infinity })

      const manager = new SessionManager(new SessionStore())

      // Create 3 sessions
      await manager.getOrCreateStreamingSession('session_1', 'conv_1')
      await manager.getOrCreateStreamingSession('session_2', 'conv_2')
      await manager.getOrCreateStreamingSession('session_3', 'conv_3')

      // Mark session_2 as active
      mockStreamingSessions.get('session_2')!.hasActiveRequest.mockReturnValue(true)

      // Try to demote 2
      await manager.demoteIdleSessions(2)

      // session_2 should NOT be demoted
      expect(mockStreamingSessions.get('session_2')!.destroy).not.toHaveBeenCalled()
    })
  })

  // ===========================================================================
  // demoteAllExceptActive() Tests
  // ===========================================================================

  describe('demoteAllExceptActive()', () => {
    it('demotes all idle sessions, keeps only active ones', async () => {
      const { SessionManager } = await import('@/lib/sdk/session-manager')
      const { SessionStore } = await import('@/lib/sdk/session-store')

      mockGetLimits.mockResolvedValue({ hot: 10, warm: 50, total: Infinity })

      const manager = new SessionManager(new SessionStore())

      // Create 5 sessions, mark 2 as active
      for (let i = 1; i <= 5; i++) {
        await manager.getOrCreateStreamingSession(`session_${i}`, `conv_${i}`)
      }

      mockStreamingSessions.get('session_2')!.hasActiveRequest.mockReturnValue(true)
      mockStreamingSessions.get('session_4')!.hasActiveRequest.mockReturnValue(true)

      await manager.demoteAllExceptActive()

      const stats = manager.getSessionStats()
      expect(stats.hot).toBe(2) // Only active sessions remain hot
      expect(stats.warm).toBe(3)
    })
  })

  // ===========================================================================
  // clearWarmTier() Tests
  // ===========================================================================

  describe('clearWarmTier()', () => {
    it('clears all warm sessions to cold', async () => {
      const { SessionManager } = await import('@/lib/sdk/session-manager')
      const { SessionStore } = await import('@/lib/sdk/session-store')
      const { clearWarmTier } = await import('@/lib/sdk/session-storage')

      mockGetLimits.mockResolvedValue({ hot: 1, warm: 10, total: Infinity })

      const manager = new SessionManager(new SessionStore())

      // Create sessions to populate warm tier
      await manager.getOrCreateStreamingSession('session_1', 'conv_1')
      await manager.getOrCreateStreamingSession('session_2', 'conv_2')
      await manager.getOrCreateStreamingSession('session_3', 'conv_3')

      // Should have sessions in warm tier now
      let stats = manager.getSessionStats()
      expect(stats.warm).toBeGreaterThan(0)

      // Clear warm tier
      manager.clearWarmTier()

      expect(clearWarmTier).toHaveBeenCalled()

      stats = manager.getSessionStats()
      expect(stats.warm).toBe(0)
    })
  })

  // ===========================================================================
  // Backward Compatibility Tests
  // ===========================================================================

  describe('backward compatibility', () => {
    it('destroyStreamingSession still works', async () => {
      const { SessionManager } = await import('@/lib/sdk/session-manager')
      const { SessionStore } = await import('@/lib/sdk/session-store')

      const manager = new SessionManager(new SessionStore())

      await manager.getOrCreateStreamingSession('session_1', 'conv_1')

      expect(manager.getSessionStats().hot).toBe(1)

      await manager.destroyStreamingSession('session_1')

      expect(manager.getSessionStats().hot).toBe(0)
    })

    it('sendStreamingMessage still works', async () => {
      const { SessionManager } = await import('@/lib/sdk/session-manager')
      const { SessionStore } = await import('@/lib/sdk/session-store')

      const manager = new SessionManager(new SessionStore())

      await manager.getOrCreateStreamingSession('session_1', 'conv_1')

      // sendStreamingMessage should delegate to StreamingSession.send()
      // We're testing that it doesn't throw, actual send is mocked
      await expect(
        manager.sendStreamingMessage('session_1', 'Hello')
      ).resolves.not.toThrow()
    })
  })
})
