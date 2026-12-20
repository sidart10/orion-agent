/**
 * useSessionIPC - Model Wiring Tests
 *
 * Verifies that send() reads selectedModel from chatSettingsStore
 * and calls session.setModel() before session.send().
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

// =============================================================================
// Mocks
// =============================================================================

let mockSelectedModel = 'claude-opus-4-6'
let mockAccessMode: 'sandboxed' | 'unrestricted' = 'sandboxed'

vi.mock('@/stores/chatSettingsStore', () => ({
  useChatSettingsStore: {
    getState: vi.fn(() => ({
      getAccessMode: () => mockAccessMode,
      selectedModel: mockSelectedModel,
      effort: 'high',
      selectedAgentSlug: null,
    })),
  },
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
  },
}))

vi.mock('@/lib/ipc/permission', () => ({
  respondToPermission: vi.fn(),
  saveToolMemory: vi.fn(),
}))

vi.mock('@/lib/ipc/question', () => ({
  respondToQuestionBatch: vi.fn(),
}))

// =============================================================================
// Import under test
// =============================================================================

import { useSessionIPC } from '@/hooks/useSessionIPC'
import type { SessionIPCRefs, SessionIPCContext } from '@/hooks/useSessionIPC'

// =============================================================================
// Helpers
// =============================================================================

function createMockSession() {
  return {
    setModel: vi.fn(),
    setEffort: vi.fn(),
    setAccessMode: vi.fn(),
    // VAL-A5 agent binding — called on every send (was missing from this
    // mock since the VAL-A5 wiring landed; fixed 2026-06-11).
    setAgentSlug: vi.fn(),
    send: vi.fn().mockResolvedValue('req_mock_123'),
    cancel: vi.fn().mockResolvedValue(undefined),
    retry: vi.fn(),
    reset: vi.fn(),
    clearQueue: vi.fn(),
    removeFromQueue: vi.fn(),
    loadMessages: vi.fn(),
    sendPermissionResponse: vi.fn(),
  }
}

function createRefs(session: ReturnType<typeof createMockSession> | null = null): SessionIPCRefs {
  return {
    sessionRef: { current: session } as React.RefObject<ReturnType<typeof createMockSession> | null>,
    conversationIdRef: { current: 'conv_test_123' } as React.RefObject<string | null>,
    pendingTitleGeneration: { current: null } as React.RefObject<{ prompt: string; conversationId: string } | null>,
  } as unknown as SessionIPCRefs
}

function createCtx(overrides: Partial<SessionIPCContext> = {}): SessionIPCContext {
  return {
    messageCount: 0,
    pendingPermissionsMap: undefined,
    activeQuestion: null,
    ...overrides,
  }
}

// =============================================================================
// Tests
// =============================================================================

describe('useSessionIPC model wiring', () => {
  let mockSession: ReturnType<typeof createMockSession>
  const setSaveError = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    mockSession = createMockSession()
    mockSelectedModel = 'claude-opus-4-6'
    mockAccessMode = 'sandboxed'
  })

  it('calls session.setModel with the store selectedModel value', async () => {
    mockSelectedModel = 'claude-opus-4-6'

    const { result } = renderHook(() =>
      useSessionIPC(createRefs(mockSession), createCtx(), setSaveError),
    )

    await act(async () => {
      await result.current.send('Hello Claude')
    })

    expect(mockSession.setModel).toHaveBeenCalledTimes(1)
    expect(mockSession.setModel).toHaveBeenCalledWith('claude-opus-4-6')
  })

  it('passes sonnet model id when store has sonnet selected', async () => {
    mockSelectedModel = 'claude-sonnet-4-6'

    const { result } = renderHook(() =>
      useSessionIPC(createRefs(mockSession), createCtx(), setSaveError),
    )

    await act(async () => {
      await result.current.send('Write a haiku')
    })

    expect(mockSession.setModel).toHaveBeenCalledWith('claude-sonnet-4-6')
  })

  it('passes opus 1M model id when store has opus 1M selected', async () => {
    mockSelectedModel = 'claude-opus-4-6[1m]'

    const { result } = renderHook(() =>
      useSessionIPC(createRefs(mockSession), createCtx(), setSaveError),
    )

    await act(async () => {
      await result.current.send('Quick question')
    })

    expect(mockSession.setModel).toHaveBeenCalledWith('claude-opus-4-6[1m]')
  })

  it('calls setModel before session.send', async () => {
    const callOrder: string[] = []

    mockSession.setModel.mockImplementation(() => callOrder.push('setModel'))
    mockSession.setAccessMode.mockImplementation(() => callOrder.push('setAccessMode'))
    mockSession.setEffort.mockImplementation(() => callOrder.push('setEffort'))
    mockSession.send.mockImplementation(async () => {
      callOrder.push('send')
      return 'req_mock_123'
    })

    const { result } = renderHook(() =>
      useSessionIPC(createRefs(mockSession), createCtx(), setSaveError),
    )

    await act(async () => {
      await result.current.send('Test ordering')
    })

    const sendIdx = callOrder.indexOf('send')
    const setModelIdx = callOrder.indexOf('setModel')
    const setEffortIdx = callOrder.indexOf('setEffort')
    expect(setModelIdx).toBeGreaterThanOrEqual(0)
    expect(setEffortIdx).toBeGreaterThanOrEqual(0)
    expect(sendIdx).toBeGreaterThan(setModelIdx)
    expect(sendIdx).toBeGreaterThan(setEffortIdx)
  })

  it('reads fresh store state on each send call', async () => {
    mockSelectedModel = 'claude-opus-4-6'

    const { result } = renderHook(() =>
      useSessionIPC(createRefs(mockSession), createCtx({ messageCount: 1 }), setSaveError),
    )

    await act(async () => {
      await result.current.send('First message')
    })
    expect(mockSession.setModel).toHaveBeenLastCalledWith('claude-opus-4-6')

    mockSelectedModel = 'claude-sonnet-4-6'

    await act(async () => {
      await result.current.send('Second message')
    })
    expect(mockSession.setModel).toHaveBeenLastCalledWith('claude-sonnet-4-6')
    expect(mockSession.setModel).toHaveBeenCalledTimes(2)
  })
})

describe('useSessionIPC effort wiring', () => {
  let mockSession: ReturnType<typeof createMockSession>
  const setSaveError = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    mockSession = createMockSession()
    mockSelectedModel = 'claude-opus-4-6'
    mockAccessMode = 'sandboxed'
  })

  it('calls session.setEffort with the store effort value', async () => {
    const { result } = renderHook(() =>
      useSessionIPC(createRefs(mockSession), createCtx(), setSaveError),
    )

    await act(async () => {
      await result.current.send('Hello')
    })

    expect(mockSession.setEffort).toHaveBeenCalledTimes(1)
    expect(mockSession.setEffort).toHaveBeenCalledWith('high')
  })

  it('reads fresh effort value on each send call', async () => {
    const mockGetState = vi.mocked(
      (await import('@/stores/chatSettingsStore')).useChatSettingsStore.getState
    )

    const { result } = renderHook(() =>
      useSessionIPC(createRefs(mockSession), createCtx({ messageCount: 1 }), setSaveError),
    )

    await act(async () => {
      await result.current.send('First message')
    })
    expect(mockSession.setEffort).toHaveBeenLastCalledWith('high')

    // Change effort for next call
    mockGetState.mockReturnValue({
      getAccessMode: () => mockAccessMode,
      selectedModel: mockSelectedModel,
      effort: 'low',
      selectedAgentSlug: null,
    } as unknown as ReturnType<typeof mockGetState>)

    await act(async () => {
      await result.current.send('Second message')
    })
    expect(mockSession.setEffort).toHaveBeenLastCalledWith('low')
    expect(mockSession.setEffort).toHaveBeenCalledTimes(2)
  })

  it('rejects permission responses when no conversation is bound', async () => {
    const refs = createRefs(mockSession)
    refs.conversationIdRef.current = null
    const { result } = renderHook(() =>
      useSessionIPC(refs, createCtx(), setSaveError),
    )

    await expect(result.current.respondToPermission({
      requestId: 'permission-1',
      decision: 'allow',
      persistence: 'once',
    })).rejects.toThrow('Cannot respond to permission without a conversation')
    expect(mockSession.sendPermissionResponse).not.toHaveBeenCalled()
  })
})
