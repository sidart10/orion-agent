/**
 * Golden API Contract Test for useStreamingMachineWrapper
 *
 * Tech Debt T2.1: This test snapshots the EXTERNAL API surface of
 * useStreamingMachineWrapper. It must pass with BOTH the monolithic
 * implementation and the decomposed (4-hook) implementation.
 *
 * DO NOT modify this test when extracting sub-hooks.
 * If this test fails, the refactor has broken backward compatibility.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useStreamingMachineWrapper, type UseStreamingMachineReturn } from '@/hooks/useStreamingMachineWrapper'

// Mock all external dependencies
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue(null),
}))

vi.mock('@/lib/sdk/session-manager', () => ({
  SessionManager: vi.fn().mockImplementation(function() { return {
    getOrCreateStreamingSession: vi.fn().mockResolvedValue({
      id: 'test-session',
      sessionId: 'test-session',
      conversationId: 'conv_test',
      subscribe: vi.fn().mockReturnValue(vi.fn()),
      send: vi.fn().mockResolvedValue(undefined),
      cancel: vi.fn().mockResolvedValue(undefined),
      retry: vi.fn(),
      reset: vi.fn(),
      destroy: vi.fn(),
      loadMessages: vi.fn(),
      hasActiveRequest: vi.fn().mockReturnValue(false),
      getCurrentRequestId: vi.fn().mockReturnValue(null),
      setRuntimeSessionId: vi.fn(),
      getRuntimeSessionId: vi.fn().mockReturnValue(null),
      resetSdkSession: vi.fn(),
      setAccessMode: vi.fn(),
      setModel: vi.fn(),
      setEffort: vi.fn(),
      setAgentSlug: vi.fn(),
      setProjectPath: vi.fn(),
      restoreActivityStream: vi.fn(),
      restoreContextTokens: vi.fn(),
      getSnapshot: vi.fn().mockReturnValue({
        value: 'idle',
        context: {
          messages: [],
          error: null,
          toolUses: [],
          session: null,
          currentThinking: '',
          retryAttempt: 0,
          pendingUserMessage: null,
          sdkSessionId: null,
          pendingPermissions: new Map(),
          activityStream: [],
          subAgents: [],
          lastAgentId: null,
          streamingOutputTokens: 0,
          activeQuestion: null,
          pendingMessages: [],
          maxQueueSize: 5,
          queueOverflow: false,
        },
      }),
      getActorSnapshot: vi.fn().mockReturnValue({
        value: 'idle',
        context: { messages: [], sdkSessionId: null, activityStream: [] },
      }),
    }),
  }; }),
}))

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: vi.fn(() => ({
    activeSessionId: 'test-session',
    sessions: {},
    setActiveSession: vi.fn(),
    updateSession: vi.fn(),
    getSession: vi.fn(),
    setRuntimeSessionId: vi.fn(),
    setSessionType: vi.fn(),
    setSessionProjectId: vi.fn(),
  })),
}))

vi.mock('@/stores/projectStore', () => ({
  useProjectStore: vi.fn(() => ({
    activeProjectId: null,
  })),
}))

vi.mock('@/stores/commandStore', () => ({
  useCommandStore: vi.fn(() => ({
    setCommands: vi.fn(),
    clearCommands: vi.fn(),
  })),
}))

vi.mock('@/stores/todoStore', () => {
  const store = {
    setTodos: vi.fn(),
    clearTodos: vi.fn(),
    clear: vi.fn(),
    todos: [],
  }
  const useTodoStore = vi.fn(() => store) as any
  useTodoStore.getState = vi.fn(() => store)
  return { useTodoStore }
})

vi.mock('@/lib/ipc/conversation', () => ({
  updateSdkSessionId: vi.fn().mockResolvedValue(undefined),
  updateConversationTitle: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/ipc/permission', () => ({
  respondToPermission: vi.fn().mockResolvedValue(undefined),
  saveToolMemory: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/ipc/question', () => ({
  respondToQuestion: vi.fn().mockResolvedValue(undefined),
  respondToQuestionBatch: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/sdk/title-generator', () => ({
  extractTitle: vi.fn().mockReturnValue(null),
}))

vi.mock('@/hooks/useSessionLoader', () => ({
  RECENT_SESSIONS_LIMIT: 50,
}))

vi.mock('@/stores/chatSettingsStore', () => ({
  useChatSettingsStore: vi.fn(() => ({
    maxTokens: undefined,
    temperature: undefined,
  })),
}))

vi.mock('@/machines/streaming/actions/activity-stream', () => ({
  normalizeThinkingItems: vi.fn((items: unknown[]) => items),
}))

describe('useStreamingMachineWrapper — Golden API Contract', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // Simulate Tauri environment
    Object.defineProperty(window, '__TAURI__', { value: {}, writable: true, configurable: true })
  })

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI__
  })

  it('exports UseStreamingMachineReturn type with all required properties', () => {
    // This is a compile-time check. If UseStreamingMachineReturn changes,
    // TypeScript will catch it here.
    const _typeCheck: keyof UseStreamingMachineReturn = 'stateValue'
    expect(_typeCheck).toBe('stateValue')
  })

  it('returns all 26 API surface properties', () => {
    const { result } = renderHook(() => useStreamingMachineWrapper())

    const expectedKeys: (keyof UseStreamingMachineReturn)[] = [
      'stateValue',
      'messages',
      'isStreaming',
      'isSending',
      'error',
      'toolUses',
      'session',
      'isSessionReady',
      'saveError',
      'clearSaveError',
      'currentThinking',
      'retryAttempt',
      'send',
      'cancel',
      'retry',
      'reset',
      'loadMessages',
      'pendingPermissions',
      'respondToPermission',
      'activityStream',
      'subAgents',
      'lastAgentId',
      'streamingOutputTokens',
      'activeQuestion',
      'respondToQuestion',
      'pendingMessages',
      'queueSize',
      'isQueueFull',
      'queueOverflow',
      'clearQueue',
      'removeFromQueue',
    ]

    for (const key of expectedKeys) {
      expect(result.current).toHaveProperty(key)
    }
  })

  it('properties have correct types', () => {
    const { result } = renderHook(() => useStreamingMachineWrapper())
    const api = result.current

    // State values
    expect(typeof api.stateValue).toBe('string')
    expect(Array.isArray(api.messages)).toBe(true)
    expect(typeof api.isStreaming).toBe('boolean')
    expect(typeof api.isSending).toBe('boolean')
    expect(typeof api.currentThinking).toBe('string')
    expect(typeof api.retryAttempt).toBe('number')
    expect(typeof api.streamingOutputTokens).toBe('number')

    // Nullable values
    expect(api.error === null || api.error instanceof Error).toBe(true)
    expect(api.session === null || typeof api.session === 'object').toBe(true)
    expect(api.saveError === null || typeof api.saveError === 'string').toBe(true)
    expect(api.lastAgentId === null || typeof api.lastAgentId === 'string').toBe(true)
    expect(api.activeQuestion === null || typeof api.activeQuestion === 'object').toBe(true)

    // Arrays
    expect(Array.isArray(api.toolUses)).toBe(true)
    expect(Array.isArray(api.pendingPermissions)).toBe(true)
    expect(Array.isArray(api.activityStream)).toBe(true)
    expect(Array.isArray(api.subAgents)).toBe(true)
    expect(Array.isArray(api.pendingMessages)).toBe(true)

    // Functions
    expect(typeof api.send).toBe('function')
    expect(typeof api.cancel).toBe('function')
    expect(typeof api.retry).toBe('function')
    expect(typeof api.reset).toBe('function')
    expect(typeof api.loadMessages).toBe('function')
    expect(typeof api.clearSaveError).toBe('function')
    expect(typeof api.respondToPermission).toBe('function')
    expect(typeof api.respondToQuestion).toBe('function')
    expect(typeof api.clearQueue).toBe('function')
    expect(typeof api.removeFromQueue).toBe('function')

    // Queue-derived values
    expect(typeof api.queueSize).toBe('number')
    expect(typeof api.isQueueFull).toBe('boolean')
    expect(typeof api.queueOverflow).toBe('boolean')
  })

  it('initial state values are correct', () => {
    const { result } = renderHook(() => useStreamingMachineWrapper())
    const api = result.current

    expect(api.stateValue).toBe('idle')
    expect(api.messages).toEqual([])
    expect(api.isStreaming).toBe(false)
    expect(api.isSending).toBe(false)
    expect(api.error).toBeNull()
    expect(api.toolUses).toEqual([])
    expect(api.session).toBeNull()
    expect(api.saveError).toBeNull()
    expect(api.currentThinking).toBe('')
    expect(api.retryAttempt).toBe(0)
    expect(api.pendingPermissions).toEqual([])
    expect(api.activityStream).toEqual([])
    expect(api.subAgents).toEqual([])
    expect(api.lastAgentId).toBeNull()
    expect(api.streamingOutputTokens).toBe(0)
    expect(api.activeQuestion).toBeNull()
    expect(api.pendingMessages).toEqual([])
    expect(api.queueSize).toBe(0)
    expect(api.isQueueFull).toBe(false)
    expect(api.queueOverflow).toBe(false)
  })

  it('exports the hook as useStreamingMachineWrapper', () => {
    expect(typeof useStreamingMachineWrapper).toBe('function')
  })
})
