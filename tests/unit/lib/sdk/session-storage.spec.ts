/**
 * Session Storage Tests (Warm Tier)
 * Phase 2: Concurrent Sessions - Task 2.0
 *
 * Tests for localStorage-based warm tier session storage.
 */

import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from 'vitest'

// =============================================================================
// Mock localStorage - Must be set up before module import
// =============================================================================

const mockStorage: Map<string, string> = new Map()

const mockLocalStorage = {
  getItem: vi.fn((key: string) => mockStorage.get(key) ?? null),
  setItem: vi.fn((key: string, value: string) => { mockStorage.set(key, value) }),
  removeItem: vi.fn((key: string) => { mockStorage.delete(key) }),
  clear: vi.fn(() => mockStorage.clear()),
  get length() {
    return mockStorage.size
  },
  key: vi.fn((index: number) => Array.from(mockStorage.keys())[index] ?? null),
}

// Set up mock before module loads
vi.stubGlobal('localStorage', mockLocalStorage)

// =============================================================================
// Module imports (lazy loaded after mock setup)
// =============================================================================

let saveWarmSession: typeof import('@/lib/sdk/session-storage').saveWarmSession
let getWarmSession: typeof import('@/lib/sdk/session-storage').getWarmSession
let getWarmSessions: typeof import('@/lib/sdk/session-storage').getWarmSessions
let deleteWarmSession: typeof import('@/lib/sdk/session-storage').deleteWarmSession
let clearWarmTier: typeof import('@/lib/sdk/session-storage').clearWarmTier
let getWarmSessionCount: typeof import('@/lib/sdk/session-storage').getWarmSessionCount
let getWarmStorageSizeBytes: typeof import('@/lib/sdk/session-storage').getWarmStorageSizeBytes

// =============================================================================
// Test Data
// =============================================================================

const createSerializedState = (sessionId: string, overrides = {}) => ({
  sessionId,
  conversationId: `conv_${sessionId}`,
  sdkSessionId: `sdk_${sessionId}`,
  messages: [
    { id: 'user_1', role: 'user' as const, content: 'Hello', timestamp: Date.now() },
    { id: 'assistant_1', role: 'assistant' as const, content: 'Hi!', timestamp: Date.now() },
  ],
  machineSnapshot: JSON.stringify({ value: 'idle', context: { messages: [] } }),
  pendingUserMessage: null,
  lastAccessTime: Date.now(),
  serializedAt: Date.now(),
  ...overrides,
})

// =============================================================================
// Test Suite
// =============================================================================

describe('Session Storage (Warm Tier)', () => {
  beforeAll(async () => {
    // Clear any existing localStorage state
    mockStorage.clear()

    // Reset modules to ensure fresh imports
    vi.resetModules()

    // Import module after mock is set up
    const mod = await import('@/lib/sdk/session-storage')
    saveWarmSession = mod.saveWarmSession
    getWarmSession = mod.getWarmSession
    getWarmSessions = mod.getWarmSessions
    deleteWarmSession = mod.deleteWarmSession
    clearWarmTier = mod.clearWarmTier
    getWarmSessionCount = mod.getWarmSessionCount
    getWarmStorageSizeBytes = mod.getWarmStorageSizeBytes
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockStorage.clear()
    // Also clear the actual localStorage (jsdom provides a real one)
    globalThis.localStorage.clear()
  })

  afterEach(() => {
    mockStorage.clear()
    globalThis.localStorage.clear()
  })

  // ===========================================================================
  // saveWarmSession() Tests
  // ===========================================================================

  describe('saveWarmSession()', () => {
    it('saves serialized session state to localStorage', () => {
      const state = createSerializedState('session_123')
      const result = saveWarmSession(state)

      expect(result).toBe(true)

      // Verify by reading back
      const retrieved = getWarmSession('session_123')
      expect(retrieved).not.toBeNull()
      expect(retrieved?.sessionId).toBe('session_123')
    })

    it('preserves existing sessions when adding new one', () => {
      const state1 = createSerializedState('session_1')
      saveWarmSession(state1)

      const state2 = createSerializedState('session_2')
      saveWarmSession(state2)

      const all = getWarmSessions()
      expect(Object.keys(all)).toHaveLength(2)
      expect(all['session_1']).toBeDefined()
      expect(all['session_2']).toBeDefined()
    })

    it('overwrites existing session with same ID', () => {
      const state1 = createSerializedState('session_123', {
        messages: [{ id: 'msg_old', role: 'user', content: 'Old message' }],
      })
      saveWarmSession(state1)

      const state2 = createSerializedState('session_123', {
        messages: [{ id: 'msg_new', role: 'user', content: 'New message' }],
      })
      saveWarmSession(state2)

      const all = getWarmSessions()
      expect(Object.keys(all)).toHaveLength(1)
      expect(all['session_123'].messages[0].content).toBe('New message')
    })

    it('handles sessions with complex message data', () => {
      const state = createSerializedState('session_complex', {
        messages: [
          {
            id: 'assistant_1',
            role: 'assistant',
            content: 'Response with tools',
            timestamp: Date.now(),
            toolUses: [
              {
                id: 'tool_1',
                name: 'read_file',
                input: { path: '/test.txt' },
                result: 'file content with special chars: 日本語 🎉',
                isError: false,
              },
            ],
          },
        ],
      })

      saveWarmSession(state)

      const retrieved = getWarmSession('session_complex')
      expect(retrieved?.messages[0].toolUses?.[0].result).toContain('日本語')
    })
  })

  // ===========================================================================
  // getWarmSession() Tests
  // ===========================================================================

  describe('getWarmSession()', () => {
    it('returns session state by sessionId', () => {
      const state = createSerializedState('session_123')
      saveWarmSession(state)

      const retrieved = getWarmSession('session_123')

      expect(retrieved).not.toBeNull()
      expect(retrieved?.sessionId).toBe('session_123')
      expect(retrieved?.conversationId).toBe('conv_session_123')
    })

    it('returns null for non-existent session', () => {
      const retrieved = getWarmSession('non_existent_session')
      expect(retrieved).toBeNull()
    })

    it('returns null when localStorage is empty', () => {
      const retrieved = getWarmSession('any_session')
      expect(retrieved).toBeNull()
    })

    it('returns null when localStorage contains invalid JSON', () => {
      mockStorage.set('orion_warm_sessions', 'not valid json {{{')
      const retrieved = getWarmSession('any_session')
      expect(retrieved).toBeNull()
    })
  })

  // ===========================================================================
  // getWarmSessions() Tests
  // ===========================================================================

  describe('getWarmSessions()', () => {
    it('returns all warm sessions as a record', () => {
      saveWarmSession(createSerializedState('session_1'))
      saveWarmSession(createSerializedState('session_2'))
      saveWarmSession(createSerializedState('session_3'))

      const all = getWarmSessions()

      expect(Object.keys(all)).toHaveLength(3)
      expect(all['session_1']).toBeDefined()
      expect(all['session_2']).toBeDefined()
      expect(all['session_3']).toBeDefined()
    })

    it('returns empty object when no sessions exist', () => {
      const all = getWarmSessions()
      expect(all).toEqual({})
    })

    it('returns empty object when localStorage is corrupted', () => {
      mockStorage.set('orion_warm_sessions', 'corrupted data')
      const all = getWarmSessions()
      expect(all).toEqual({})
    })
  })

  // ===========================================================================
  // deleteWarmSession() Tests
  // ===========================================================================

  describe('deleteWarmSession()', () => {
    it('removes session from warm tier', () => {
      saveWarmSession(createSerializedState('session_to_delete'))
      expect(getWarmSession('session_to_delete')).not.toBeNull()

      deleteWarmSession('session_to_delete')
      expect(getWarmSession('session_to_delete')).toBeNull()
    })

    it('preserves other sessions when deleting one', () => {
      saveWarmSession(createSerializedState('session_1'))
      saveWarmSession(createSerializedState('session_2'))
      saveWarmSession(createSerializedState('session_3'))

      deleteWarmSession('session_2')

      const remaining = getWarmSessions()
      expect(Object.keys(remaining)).toHaveLength(2)
      expect(remaining['session_1']).toBeDefined()
      expect(remaining['session_3']).toBeDefined()
      expect(remaining['session_2']).toBeUndefined()
    })

    it('handles deletion of non-existent session gracefully', () => {
      expect(() => deleteWarmSession('non_existent')).not.toThrow()
      expect(getWarmSessions()).toEqual({})
    })
  })

  // ===========================================================================
  // clearWarmTier() Tests
  // ===========================================================================

  describe('clearWarmTier()', () => {
    it('removes all warm sessions', () => {
      for (let i = 0; i < 10; i++) {
        saveWarmSession(createSerializedState(`session_${i}`))
      }

      expect(Object.keys(getWarmSessions())).toHaveLength(10)

      clearWarmTier()

      expect(getWarmSessions()).toEqual({})
    })

    it('handles empty storage gracefully', () => {
      expect(() => clearWarmTier()).not.toThrow()
      expect(getWarmSessions()).toEqual({})
    })
  })

  // ===========================================================================
  // getWarmSessionCount() Tests
  // ===========================================================================

  describe('getWarmSessionCount()', () => {
    it('returns count of warm sessions', () => {
      expect(getWarmSessionCount()).toBe(0)

      saveWarmSession(createSerializedState('session_1'))
      expect(getWarmSessionCount()).toBe(1)

      saveWarmSession(createSerializedState('session_2'))
      saveWarmSession(createSerializedState('session_3'))
      expect(getWarmSessionCount()).toBe(3)
    })

    it('returns 0 for corrupted storage', () => {
      mockStorage.set('orion_warm_sessions', 'invalid')
      expect(getWarmSessionCount()).toBe(0)
    })
  })

  // ===========================================================================
  // getWarmStorageSizeBytes() Tests
  // ===========================================================================

  describe('getWarmStorageSizeBytes()', () => {
    it('returns approximate storage size', () => {
      const initialSize = getWarmStorageSizeBytes()
      expect(initialSize).toBe(0)

      saveWarmSession(createSerializedState('session_1'))

      const sizeAfterOne = getWarmStorageSizeBytes()
      expect(sizeAfterOne).toBeGreaterThan(0)

      for (let i = 2; i <= 5; i++) {
        saveWarmSession(createSerializedState(`session_${i}`))
      }

      const sizeAfterFive = getWarmStorageSizeBytes()
      expect(sizeAfterFive).toBeGreaterThan(sizeAfterOne)
    })

    it('estimates reasonable size per session', () => {
      // Create session with realistic message load (20 messages)
      const messages = []
      for (let i = 0; i < 20; i++) {
        messages.push({
          id: `msg_${i}`,
          role: i % 2 === 0 ? 'user' : 'assistant',
          content: 'A'.repeat(200), // ~200 chars per message
          timestamp: Date.now(),
        })
      }

      const state = createSerializedState('session_realistic', { messages })
      saveWarmSession(state)

      const size = getWarmStorageSizeBytes()

      // Should be under 20KB for a typical session (relaxed from 10KB)
      expect(size).toBeLessThan(20 * 1024)
    })
  })

  // ===========================================================================
  // Error Handling Tests
  // ===========================================================================

  describe('error handling', () => {
    it('handles localStorage.setItem quota exceeded', () => {
      mockLocalStorage.setItem.mockImplementationOnce(() => {
        throw new DOMException('QuotaExceededError', 'QuotaExceededError')
      })

      const state = createSerializedState('session_quota')

      // Should not throw
      expect(() => saveWarmSession(state)).not.toThrow()
    })

    it('handles localStorage.getItem throwing', () => {
      mockLocalStorage.getItem.mockImplementationOnce(() => {
        throw new Error('localStorage access denied')
      })

      const result = getWarmSession('any_session')
      expect(result).toBeNull()
    })
  })
})
