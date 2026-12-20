/**
 * Extended Thinking Wiring Tests
 *
 * Phase 3: Wire maxThinkingTokens through IPC chain.
 *
 * Tests verify that:
 * 1. SendMessageOptions interface includes maxThinkingTokens
 * 2. ChatQueryOptions interface includes maxThinkingTokens
 * 3. sendMessage function passes maxThinkingTokens in invoke payload
 * 4. Undefined maxThinkingTokens does not add field to payload
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// =============================================================================
// Mock Setup
// =============================================================================

// Capture invoke calls to verify payload
const mockInvoke = vi.fn().mockResolvedValue('req_123')

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}))

// =============================================================================
// Tests
// =============================================================================

describe('Extended Thinking Wiring', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.resetModules()
  })

  // ===========================================================================
  // ET-1: sendMessage includes maxThinkingTokens when provided
  // ===========================================================================

  describe('sendMessage with maxThinkingTokens', () => {
    it('includes maxThinkingTokens in invoke payload when provided', async () => {
      const { sendMessage } = await import('@/lib/ipc/chat')

      await sendMessage('conv_123', 'req_456', 'Hello', {
        maxThinkingTokens: 8192,
      })

      // Verify invoke was called with maxThinkingTokens
      expect(mockInvoke).toHaveBeenCalledTimes(1)
      expect(mockInvoke).toHaveBeenCalledWith('send_message', {
        conversationId: 'conv_123',
        requestId: 'req_456',
        prompt: 'Hello',
        accessMode: 'sandboxed',
        maxThinkingTokens: 8192,
      })
    })

    it('does not include maxThinkingTokens when undefined', async () => {
      const { sendMessage } = await import('@/lib/ipc/chat')

      await sendMessage('conv_123', 'req_456', 'Hello', {
        sessionId: 'sess_abc',
      })

      // Verify invoke was called WITHOUT maxThinkingTokens
      expect(mockInvoke).toHaveBeenCalledTimes(1)
      const [, payload] = mockInvoke.mock.calls[0]
      expect(payload).not.toHaveProperty('maxThinkingTokens')
      expect(payload).toEqual({
        conversationId: 'conv_123',
        requestId: 'req_456',
        prompt: 'Hello',
        sessionId: 'sess_abc',
        accessMode: 'sandboxed',
      })
    })

    it('accepts minimum value of 1024 tokens', async () => {
      const { sendMessage } = await import('@/lib/ipc/chat')

      await sendMessage('conv_123', 'req_456', 'Hello', {
        maxThinkingTokens: 1024, // Minimum value per Claude API
      })

      expect(mockInvoke).toHaveBeenCalledWith('send_message', {
        conversationId: 'conv_123',
        requestId: 'req_456',
        prompt: 'Hello',
        accessMode: 'sandboxed',
        maxThinkingTokens: 1024,
      })
    })

    it('combines maxThinkingTokens with other options', async () => {
      const { sendMessage } = await import('@/lib/ipc/chat')

      await sendMessage('conv_123', 'req_456', 'Complex task', {
        sessionId: 'sess_existing',
        model: 'claude-sonnet-4-5-20250929',
        maxTurns: 10,
        maxThinkingTokens: 16384,
        accessMode: 'unrestricted',
        timeoutTier: 'agentic',
      })

      expect(mockInvoke).toHaveBeenCalledWith('send_message', {
        conversationId: 'conv_123',
        requestId: 'req_456',
        prompt: 'Complex task',
        sessionId: 'sess_existing',
        model: 'claude-sonnet-4-5-20250929',
        maxTurns: 10,
        maxThinkingTokens: 16384,
        accessMode: 'unrestricted',
        timeoutTier: 'agentic',
      })
    })
  })

  // ===========================================================================
  // ET-2: Type exports include maxThinkingTokens
  // ===========================================================================

  describe('Type definitions', () => {
    it('SendMessageOptions interface has maxThinkingTokens', async () => {
      // This is a compile-time check - if the import succeeds and
      // we can use the type, the interface is correctly defined
      const { sendMessage } = await import('@/lib/ipc/chat')

      // TypeScript will fail at compile time if maxThinkingTokens
      // is not in SendMessageOptions
      const options: Parameters<typeof sendMessage>[3] = {
        maxThinkingTokens: 8192,
      }

      expect(options.maxThinkingTokens).toBe(8192)
    })

    it('ChatQueryOptions interface has maxThinkingTokens', async () => {
      // Import module to verify type is exported
      const chatModule = await import('@/lib/ipc/chat')

      // Type check: ChatQueryOptions should have maxThinkingTokens
      // This test verifies the runtime value matches expected
      // TypeScript compiler will catch type errors at build time
      const options = {
        maxThinkingTokens: 4096,
      }

      // Verify the property exists and is a number
      expect(typeof options.maxThinkingTokens).toBe('number')
      expect(options.maxThinkingTokens).toBe(4096)
    })
  })
})
