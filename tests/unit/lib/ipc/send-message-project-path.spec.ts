/**
 * sendMessage projectPath Threading Tests
 * Project-Session Context Binding (PSB) - TDD RED Phase
 *
 * RED Phase: These tests MUST FAIL because:
 * - SendMessageOptions does NOT have a projectPath field yet
 * - sendMessage() does NOT thread projectPath to invokePayload yet
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const mockInvoke = vi.fn()

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}))

describe('sendMessage projectPath threading (PSB)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.resetModules()
    mockInvoke.mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('PSB-IPC-001: includes projectPath in invoke payload when provided', async () => {
    const { sendMessage } = await import('@/lib/ipc/chat')

    await sendMessage('conv_1', 'req_1', 'hello', {
      projectPath: '/Users/example/Orion/projects/foo',
    })

    expect(mockInvoke).toHaveBeenCalledWith(
      'send_message',
      expect.objectContaining({
        projectPath: '/Users/example/Orion/projects/foo',
      })
    )
  })

  it('PSB-IPC-002: omits projectPath when undefined', async () => {
    const { sendMessage } = await import('@/lib/ipc/chat')

    await sendMessage('conv_1', 'req_1', 'hello', {
      sessionId: 'sdk_123',
    })

    const invokeArgs = mockInvoke.mock.calls[0][1] as Record<string, unknown>
    expect(invokeArgs).not.toHaveProperty('projectPath')
  })

  it('PSB-IPC-003: omits projectPath when options not provided', async () => {
    const { sendMessage } = await import('@/lib/ipc/chat')

    await sendMessage('conv_1', 'req_1', 'hello')

    const invokeArgs = mockInvoke.mock.calls[0][1] as Record<string, unknown>
    expect(invokeArgs).not.toHaveProperty('projectPath')
  })

  it('PSB-IPC-004: projectPath coexists with all other options', async () => {
    const { sendMessage } = await import('@/lib/ipc/chat')

    await sendMessage('conv_1', 'req_1', 'hello', {
      sessionId: 'sdk_123',
      maxThinkingTokens: 10000,
      projectPath: '/Users/example/Orion/projects/finance-tracker',
      timeoutTier: 'agentic',
    })

    expect(mockInvoke).toHaveBeenCalledWith(
      'send_message',
      expect.objectContaining({
        sessionId: 'sdk_123',
        maxThinkingTokens: 10000,
        projectPath: '/Users/example/Orion/projects/finance-tracker',
        timeoutTier: 'agentic',
      })
    )
  })

  it('PSB-IPC-005: projectPath passes through unchanged', async () => {
    const { sendMessage } = await import('@/lib/ipc/chat')

    const testPaths = [
      '/Users/example/Orion/projects/foo',
      '/Users/example/Orion/projects/my project with spaces',
      '/Users/example/Orion/areas/health-fitness',
    ]

    for (const path of testPaths) {
      mockInvoke.mockClear()
      await sendMessage('conv_1', 'req_1', 'test', { projectPath: path })
      const invokeArgs = mockInvoke.mock.calls[0][1] as Record<string, unknown>
      expect(invokeArgs.projectPath).toBe(path)
    }
  })
})
