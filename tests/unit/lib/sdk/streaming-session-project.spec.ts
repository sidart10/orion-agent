/**
 * StreamingSession projectPath Tests
 * Project-Session Context Binding (PSB) - TDD RED Phase
 *
 * RED Phase: These tests MUST FAIL because:
 * - StreamingSession does NOT have setProjectPath() method yet
 * - StreamingSession.send() does NOT thread projectPath to sendMessage() yet
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

// =============================================================================
// Mocks — must be before imports
// =============================================================================

const mockSendMessage = vi.fn().mockResolvedValue(undefined)
const mockChatCancel = vi.fn()
const mockSubscribe = vi.fn().mockResolvedValue(() => {})

vi.mock('@/lib/ipc/chat', () => ({
  sendMessage: (...args: unknown[]) => mockSendMessage(...args),
  chatCancel: (...args: unknown[]) => mockChatCancel(...args),
  subscribeToChatEvents: (...args: unknown[]) => mockSubscribe(...args),
}))

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))

vi.mock('@/lib/ipc/request-registry', () => ({
  requestRegistry: { register: vi.fn() },
}))

vi.mock('@/lib/ipc/event-buffer', () => ({
  chatEventBuffer: { setCurrentRequest: vi.fn(), setReady: vi.fn() },
}))

vi.mock('@/lib/ipc/conversation', () => ({
  saveConversationTurn: vi.fn(),
  formatTimestamp: vi.fn(),
  updateSdkSessionId: vi.fn(),
}))

vi.mock('@/lib/ipc/preferences', () => ({
  getPreference: vi.fn(),
  sendPreferenceResponse: vi.fn(),
}))

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: { getState: () => ({ setActiveRequest: vi.fn() }) },
}))

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}))

// =============================================================================
// Test Suite
// =============================================================================

describe('StreamingSession projectPath (PSB)', () => {
  let StreamingSession: typeof import('@/lib/sdk/streaming-session').StreamingSession

  beforeEach(async () => {
    vi.clearAllMocks()
    vi.resetModules()
    mockSendMessage.mockResolvedValue(undefined)
    const mod = await import('@/lib/sdk/streaming-session')
    StreamingSession = mod.StreamingSession
  })

  function createSession() {
    // StreamingSession(sessionId, conversationId)
    return new StreamingSession('session_test', 'conv_test')
  }

  it('PSB-SESSION-001: setProjectPath stores value, visible in send()', async () => {
    const session = createSession()
    session.setProjectPath('/Users/example/Orion/projects/foo')
    await session.send('hello')

    expect(mockSendMessage).toHaveBeenCalledWith(
      'conv_test',
      expect.any(String),
      'hello',
      expect.objectContaining({
        projectPath: '/Users/example/Orion/projects/foo',
      })
    )
  })

  it('PSB-SESSION-002: setProjectPath(null) clears value', async () => {
    const session = createSession()
    session.setProjectPath('/Users/example/Orion/projects/foo')
    session.setProjectPath(null)
    await session.send('hello')

    const opts = mockSendMessage.mock.calls[0][3]
    expect(opts.projectPath).toBeUndefined()
  })

  it('PSB-SESSION-003: send() omits projectPath when never set', async () => {
    const session = createSession()
    await session.send('hello')

    const opts = mockSendMessage.mock.calls[0][3]
    expect(opts.projectPath).toBeUndefined()
  })

  it('PSB-SESSION-004: projectPath persists across multiple sends', async () => {
    const session = createSession()
    session.setProjectPath('/Users/example/Orion/projects/foo')
    await session.send('msg1')
    // Simulate onSessionComplete to clear currentRequestId before second send
    ;(session as any).currentRequestId = null
    await session.send('msg2')

    expect(mockSendMessage).toHaveBeenCalledTimes(2)
    expect(mockSendMessage.mock.calls[0][3]).toEqual(expect.objectContaining({ projectPath: '/Users/example/Orion/projects/foo' }))
    expect(mockSendMessage.mock.calls[1][3]).toEqual(expect.objectContaining({ projectPath: '/Users/example/Orion/projects/foo' }))
  })

  it('PSB-SESSION-005: projectPath can be changed between sends', async () => {
    const session = createSession()
    session.setProjectPath('/path/a')
    await session.send('msg1')
    // Simulate onSessionComplete to clear currentRequestId before second send
    ;(session as any).currentRequestId = null
    session.setProjectPath('/path/b')
    await session.send('msg2')

    expect(mockSendMessage.mock.calls[0][3]).toEqual(expect.objectContaining({ projectPath: '/path/a' }))
    expect(mockSendMessage.mock.calls[1][3]).toEqual(expect.objectContaining({ projectPath: '/path/b' }))
  })

  it('PSB-SESSION-006: projectPath alongside sdkSessionId', async () => {
    const session = createSession()
    session.setRuntimeSessionId('sdk_abc')
    session.setProjectPath('/Users/example/Orion/projects/foo')
    await session.send('hello')

    expect(mockSendMessage).toHaveBeenCalledWith(
      'conv_test',
      expect.any(String),
      'hello',
      expect.objectContaining({
        sessionId: 'sdk_abc',
        projectPath: '/Users/example/Orion/projects/foo',
      })
    )
  })
})
