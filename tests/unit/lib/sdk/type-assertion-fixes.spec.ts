/**
 * Tests for removing unsafe `as unknown as` type assertions
 *
 * Fix 1: useSessionIPC.ts - loadMessages should accept ChatMessage[] directly
 * Fix 2: session-store.ts - InMemoryDatabase.select should return OrionSession[]
 * Fix 3: session-manager.ts - StreamingSession should have createdAt property
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

// =============================================================================
// Fix 2: session-store.ts - InMemoryDatabase.select returns OrionSession[]
// =============================================================================

describe('SessionStore InMemoryDatabase type safety', () => {
  it('InMemoryDatabase.select returns OrionSession[] without generic cast', async () => {
    // The InMemoryDatabase always stores OrionSession objects,
    // so its select() method should return OrionSession[] not T[]
    const { SessionStore } = await import('@/lib/sdk/session-store')
    const store = new SessionStore()
    // init without SQLite (will use in-memory)
    await store.init()

    // Save a session
    await store.save({
      id: 'test-1',
      type: 'daily',
      displayName: 'Test Session',
      projectId: null,
      isActive: true,
      createdAt: new Date().toISOString(),
      lastActivity: new Date().toISOString(),
      tokenCount: 0,
      costUsd: 0,
    })

    // list() should return properly typed OrionSession[]
    const sessions = await store.list()
    expect(sessions).toHaveLength(1)
    expect(sessions[0].id).toBe('test-1')
    expect(sessions[0].type).toBe('daily')
    // Verify it has OrionSession shape, not generic T
    expect(sessions[0]).toHaveProperty('displayName')
    expect(sessions[0]).toHaveProperty('isActive')
    expect(sessions[0]).toHaveProperty('createdAt')
  })
})

// =============================================================================
// Fix 3: session-manager.ts - StreamingSession.createdAt property
// =============================================================================

// Mock StreamingSession class
const MockStreamingSessionClass = vi.fn().mockImplementation(function() { return {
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
}; })

vi.mock('@/lib/sdk/streaming-session', () => ({
  StreamingSession: MockStreamingSessionClass,
}))

// Mock SessionLimits to enforce Phase 1 limit of 2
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

describe('SessionManager cleanupExcessStreamingSessions type safety', () => {
  let mockSessionStore: Record<string, unknown>

  beforeEach(() => {
    mockSessionStore = {
      init: vi.fn().mockResolvedValue(undefined),
      save: vi.fn().mockResolvedValue(undefined),
      get: vi.fn().mockResolvedValue(null),
      list: vi.fn().mockResolvedValue([]),
      listActive: vi.fn().mockResolvedValue([]),
      update: vi.fn().mockResolvedValue(undefined),
      findSessionToResume: vi.fn().mockResolvedValue(null),
      delete: vi.fn().mockResolvedValue(undefined),
      findByProjectId: vi.fn().mockResolvedValue(null),
      getTotalUsage: vi.fn().mockResolvedValue({ tokenCount: 0, costUsd: 0 }),
    }
  })

  it('cleanupExcessStreamingSessions accesses createdAt without unsafe cast', async () => {
    const { SessionManager } = await import('@/lib/sdk/session-manager')
    const manager = new SessionManager(mockSessionStore as never)

    // Create mock sessions WITH createdAt as a typed property
    // After Fix 3, StreamingSession should support createdAt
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

    // Inject sessions
    ;(manager as unknown as { streamingSessions: Map<string, unknown> }).streamingSessions = sessions

    const removed = await manager.cleanupExcessStreamingSessions()

    // Should remove the oldest session (limit is 2, 3 sessions = 1 excess)
    expect(removed).toBe(1)
    expect(sessions.has('session_1')).toBe(false) // oldest removed
    expect(sessions.has('session_2')).toBe(true)
    expect(sessions.has('session_3')).toBe(true)
  })

  it('cleanupExcessStreamingSessions defaults createdAt to 0 when not set', async () => {
    const { SessionManager } = await import('@/lib/sdk/session-manager')
    const manager = new SessionManager(mockSessionStore as never)

    // Sessions without createdAt should default to 0 (treated as oldest)
    const sessions = new Map<string, { destroy: ReturnType<typeof vi.fn>, hasActiveRequest: () => boolean, createdAt?: number }>()
    sessions.set('no_created_at', {
      destroy: vi.fn(),
      hasActiveRequest: () => false,
      // No createdAt set - should default to 0
    })
    sessions.set('with_created_at', {
      destroy: vi.fn(),
      hasActiveRequest: () => false,
      createdAt: Date.now(),
    })
    sessions.set('also_with_created_at', {
      destroy: vi.fn(),
      hasActiveRequest: () => false,
      createdAt: Date.now() - 500,
    })

    ;(manager as unknown as { streamingSessions: Map<string, unknown> }).streamingSessions = sessions

    const removed = await manager.cleanupExcessStreamingSessions()

    expect(removed).toBe(1)
    // The one without createdAt (defaults to 0) should be removed first
    expect(sessions.has('no_created_at')).toBe(false)
    expect(sessions.has('with_created_at')).toBe(true)
    expect(sessions.has('also_with_created_at')).toBe(true)
  })
})
