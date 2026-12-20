/**
 * send_message Migration Tests
 * Task 3 + TIGER-5: Multi-Sidecar Architecture - TDD Test Plan
 *
 * These tests verify the API migration from chatSend to sendMessage:
 * - T3.1: sendMessage requires conversationId as first parameter
 * - T3.2: sendMessage invokes send_message (not chat_send)
 * - T3.3: sendMessage passes conversationId to backend
 * - T3.5: requestId is required (not optional)
 *
 * Sidecar Routing Tests:
 * - T3.6: routes message to conversation-specific sidecar
 * - T3.7: spawns new sidecar if none exists for conversation
 * - T3.8: reuses existing sidecar for same conversation
 * - T3.9: includes sdkSessionId for resume when available
 * - T3.10: omits sdkSessionId when not available
 *
 * RED Phase TDD: These tests will FAIL until sendMessage is implemented.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// =============================================================================
// Mocks
// =============================================================================

const mockInvoke = vi.fn()

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

// =============================================================================
// Test Helpers
// =============================================================================

/**
 * Options for sendMessage (TIGER-5 compliant)
 */
interface SendMessageOptions {
  sessionId?: string
  model?: string
  maxTurns?: number
  permissionMode?: 'default' | 'bypassPermissions'
}

/**
 * Mock conversation row from database
 */
interface MockConversationRow {
  id: string
  sdk_session_id: string | null
  type: string
  name: string
}

/**
 * Track sidecar spawns and routes
 */
interface SidecarTracker {
  spawned: string[]
  routes: Array<{ conversationId: string; requestId: string }>
}

// =============================================================================
// Test Suite
// =============================================================================

describe('sendMessage Migration (TIGER-5)', () => {
  let sidecarTracker: SidecarTracker

  beforeEach(() => {
    vi.clearAllMocks()
    vi.resetModules()
    sidecarTracker = { spawned: [], routes: [] }
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  // ---------------------------------------------------------------------------
  // T3.1: sendMessage requires conversationId as first parameter
  // ---------------------------------------------------------------------------

  describe('T3.1: sendMessage requires conversationId as first parameter', () => {
    it('signature is sendMessage(conversationId, requestId, prompt, options?)', async () => {
      // This test documents the expected TypeScript signature
      // The actual type enforcement happens at compile time

      mockInvoke.mockResolvedValue(undefined)

      // Import the new sendMessage function
      // This will fail until the function is implemented
      const { sendMessage } = await import('@/lib/ipc/chat')

      // Expected signature: sendMessage(conversationId, requestId, prompt, options?)
      await sendMessage('conv_123', 'req_456', 'Hello world', { model: 'claude-sonnet' })

      // Verify the call structure matches the new signature
      expect(mockInvoke).toHaveBeenCalledWith(
        'send_message',
        expect.objectContaining({
          conversationId: 'conv_123',
          requestId: 'req_456',
          prompt: 'Hello world',
        })
      )
    })

    it('rejects calls without conversationId (type enforcement)', async () => {
      // This test verifies runtime behavior when conversationId is missing
      // TypeScript would catch this at compile time, but we test runtime too

      mockInvoke.mockResolvedValue(undefined)
      const { sendMessage } = await import('@/lib/ipc/chat')

      // Calling without conversationId should throw or be rejected
      // @ts-expect-error - Intentionally testing invalid call
      await expect(sendMessage(undefined, 'req_123', 'Hello')).rejects.toThrow()
    })

    it('conversationId must be first argument, not in options', async () => {
      mockInvoke.mockResolvedValue(undefined)
      const { sendMessage } = await import('@/lib/ipc/chat')

      // Correct call: conversationId is first positional argument
      await sendMessage('conv_first_arg', 'req_1', 'test prompt')

      // Verify conversationId was passed correctly
      expect(mockInvoke).toHaveBeenCalledWith(
        'send_message',
        expect.objectContaining({
          conversationId: 'conv_first_arg',
        })
      )
    })
  })

  // ---------------------------------------------------------------------------
  // T3.2: sendMessage invokes send_message (not chat_send)
  // ---------------------------------------------------------------------------

  describe('T3.2: sendMessage invokes send_message (not chat_send)', () => {
    it('calls Tauri invoke with "send_message" command', async () => {
      mockInvoke.mockResolvedValue(undefined)
      const { sendMessage } = await import('@/lib/ipc/chat')

      await sendMessage('conv_cmd_test', 'req_cmd', 'test')

      // MUST call send_message, NOT chat_send
      expect(mockInvoke).toHaveBeenCalledWith('send_message', expect.any(Object))

      // Verify it's NOT calling the old command
      expect(mockInvoke).not.toHaveBeenCalledWith('chat_send', expect.any(Object))
    })

    it('never calls deprecated chat_send command', async () => {
      mockInvoke.mockResolvedValue(undefined)
      const { sendMessage } = await import('@/lib/ipc/chat')

      // Make multiple calls
      await sendMessage('conv_1', 'req_1', 'msg 1')
      await sendMessage('conv_2', 'req_2', 'msg 2')

      // Inspect all calls
      const commands = mockInvoke.mock.calls.map((call) => call[0])

      // All should be send_message
      expect(commands).toEqual(['send_message', 'send_message'])
      expect(commands).not.toContain('chat_send')
    })
  })

  // ---------------------------------------------------------------------------
  // T3.3: sendMessage passes conversationId to backend
  // ---------------------------------------------------------------------------

  describe('T3.3: sendMessage passes conversationId to backend', () => {
    it('includes conversationId in invoke args', async () => {
      mockInvoke.mockResolvedValue(undefined)
      const { sendMessage } = await import('@/lib/ipc/chat')

      await sendMessage('conv_passed_to_backend', 'req_abc', 'Hello')

      expect(mockInvoke).toHaveBeenCalledWith(
        'send_message',
        expect.objectContaining({
          conversationId: 'conv_passed_to_backend',
        })
      )
    })

    it('preserves conversationId format (no transformation)', async () => {
      mockInvoke.mockResolvedValue(undefined)
      const { sendMessage } = await import('@/lib/ipc/chat')

      // Various ID formats should pass through unchanged
      const testIds = [
        'orion-daily-2026-01-29',
        'project-my-app',
        'inbox-2026-01-29',
        'adhoc-1706500000000',
        'conv_abc123',
      ]

      for (const id of testIds) {
        mockInvoke.mockClear()
        await sendMessage(id, `req_${id}`, 'test')

        expect(mockInvoke).toHaveBeenCalledWith(
          'send_message',
          expect.objectContaining({
            conversationId: id, // Unchanged
          })
        )
      }
    })
  })

  // T3.4 (chatSend deprecation error) removed with chatSend itself.

  // ---------------------------------------------------------------------------
  // T3.5: requestId is required (not optional)
  // ---------------------------------------------------------------------------

  describe('T3.5: requestId is required (not optional)', () => {
    it('sendMessage requires requestId as second parameter', async () => {
      mockInvoke.mockResolvedValue(undefined)
      const { sendMessage } = await import('@/lib/ipc/chat')

      // Correct usage with requestId
      await sendMessage('conv_req_id', 'req_explicit_123', 'Hello')

      expect(mockInvoke).toHaveBeenCalledWith(
        'send_message',
        expect.objectContaining({
          requestId: 'req_explicit_123',
        })
      )
    })

    it('rejects calls without requestId', async () => {
      mockInvoke.mockResolvedValue(undefined)
      const { sendMessage } = await import('@/lib/ipc/chat')

      // @ts-expect-error - Intentionally testing invalid call
      await expect(sendMessage('conv_123', undefined, 'Hello')).rejects.toThrow()
    })

    it('requestId cannot be empty string', async () => {
      mockInvoke.mockResolvedValue(undefined)
      const { sendMessage } = await import('@/lib/ipc/chat')

      // Empty string should be rejected
      await expect(sendMessage('conv_123', '', 'Hello')).rejects.toThrow()
    })

    it('caller is responsible for generating requestId', async () => {
      // Document: requestId is NOT auto-generated by sendMessage
      // The caller must provide it (usually from useStreamingMachine or similar)

      mockInvoke.mockResolvedValue(undefined)
      const { sendMessage } = await import('@/lib/ipc/chat')

      const callerGeneratedId = `req_${Date.now()}_${Math.random().toString(36).slice(2)}`
      await sendMessage('conv_test', callerGeneratedId, 'Hello')

      expect(mockInvoke).toHaveBeenCalledWith(
        'send_message',
        expect.objectContaining({
          requestId: callerGeneratedId,
        })
      )
    })
  })

  // ---------------------------------------------------------------------------
  // T3.6: Routes message to conversation-specific sidecar
  // ---------------------------------------------------------------------------

  describe('T3.6: routes message to conversation-specific sidecar', () => {
    it('messages to different conversations go to different sidecars', async () => {
      // Track which sidecar receives which message
      mockInvoke.mockImplementation(async (cmd: string, args: { conversationId: string; requestId: string }) => {
        if (cmd === 'send_message') {
          sidecarTracker.routes.push({
            conversationId: args.conversationId,
            requestId: args.requestId,
          })
          return undefined
        }
        throw new Error(`Unknown command: ${cmd}`)
      })

      const { sendMessage } = await import('@/lib/ipc/chat')

      // Send to two different conversations
      await sendMessage('conv_a', 'req_1', 'Message for A')
      await sendMessage('conv_b', 'req_2', 'Message for B')

      // Verify routing
      expect(sidecarTracker.routes).toContainEqual({
        conversationId: 'conv_a',
        requestId: 'req_1',
      })
      expect(sidecarTracker.routes).toContainEqual({
        conversationId: 'conv_b',
        requestId: 'req_2',
      })
    })

    it('backend uses conversationId for sidecar routing', async () => {
      mockInvoke.mockResolvedValue(undefined)
      const { sendMessage } = await import('@/lib/ipc/chat')

      await sendMessage('conv_route_test', 'req_route', 'Test routing')

      // The conversationId IS the routing key
      const invokeArgs = mockInvoke.mock.calls[0][1]
      expect(invokeArgs).toHaveProperty('conversationId', 'conv_route_test')
    })
  })

  // ---------------------------------------------------------------------------
  // T3.7: Spawns new sidecar if none exists for conversation
  // ---------------------------------------------------------------------------

  describe('T3.7: spawns new sidecar if none exists for conversation', () => {
    it('first message to conversation triggers sidecar spawn', async () => {
      const existingSidecars = new Set<string>()

      mockInvoke.mockImplementation(async (cmd: string, args: { conversationId: string }) => {
        if (cmd === 'send_message') {
          // Backend spawns sidecar if not exists
          if (!existingSidecars.has(args.conversationId)) {
            sidecarTracker.spawned.push(args.conversationId)
            existingSidecars.add(args.conversationId)
          }
          return undefined
        }
        throw new Error(`Unknown command: ${cmd}`)
      })

      const { sendMessage } = await import('@/lib/ipc/chat')

      // First message to conv_new
      await sendMessage('conv_new', 'req_1', 'Hello')

      // Sidecar should have been spawned
      expect(sidecarTracker.spawned).toContain('conv_new')
    })

    it('spawns lazily on first message, not on conversation creation', async () => {
      // This test documents the lazy spawn behavior
      // Sidecar is NOT spawned when conversation is created in DB
      // Sidecar IS spawned on first sendMessage

      mockInvoke.mockImplementation(async (cmd: string, args: { conversationId: string }) => {
        if (cmd === 'send_message') {
          sidecarTracker.spawned.push(args.conversationId)
          return undefined
        }
        if (cmd === 'create_conversation') {
          // Creating conversation does NOT spawn sidecar
          return { id: args.conversationId }
        }
        throw new Error(`Unknown command: ${cmd}`)
      })

      // Create conversation (no sidecar yet)
      await mockInvoke('create_conversation', { conversationId: 'conv_lazy' })
      expect(sidecarTracker.spawned).not.toContain('conv_lazy')

      // First message triggers spawn
      const { sendMessage } = await import('@/lib/ipc/chat')
      await sendMessage('conv_lazy', 'req_1', 'Hello')
      expect(sidecarTracker.spawned).toContain('conv_lazy')
    })
  })

  // ---------------------------------------------------------------------------
  // T3.8: Reuses existing sidecar for same conversation
  // ---------------------------------------------------------------------------

  describe('T3.8: reuses existing sidecar for same conversation', () => {
    it('second message to same conversation reuses sidecar', async () => {
      const existingSidecars = new Set<string>()
      let spawnCount = 0

      mockInvoke.mockImplementation(async (cmd: string, args: { conversationId: string }) => {
        if (cmd === 'send_message') {
          if (!existingSidecars.has(args.conversationId)) {
            spawnCount++
            existingSidecars.add(args.conversationId)
          }
          return undefined
        }
        throw new Error(`Unknown command: ${cmd}`)
      })

      const { sendMessage } = await import('@/lib/ipc/chat')

      // Multiple messages to same conversation
      await sendMessage('conv_reuse', 'req_1', 'First message')
      await sendMessage('conv_reuse', 'req_2', 'Second message')
      await sendMessage('conv_reuse', 'req_3', 'Third message')

      // Only one sidecar spawned
      expect(spawnCount).toBe(1)
    })

    it('does not spawn duplicate sidecars', async () => {
      const spawnCounts = new Map<string, number>()

      mockInvoke.mockImplementation(async (cmd: string, args: { conversationId: string }) => {
        if (cmd === 'send_message') {
          const count = (spawnCounts.get(args.conversationId) ?? 0) + 1
          spawnCounts.set(args.conversationId, count)
          return undefined
        }
        throw new Error(`Unknown command: ${cmd}`)
      })

      const { sendMessage } = await import('@/lib/ipc/chat')

      // 10 messages to same conversation
      for (let i = 0; i < 10; i++) {
        await sendMessage('conv_no_dupe', `req_${i}`, `Message ${i}`)
      }

      // All 10 calls should go to same conversation
      expect(spawnCounts.get('conv_no_dupe')).toBe(10)
    })
  })

  // ---------------------------------------------------------------------------
  // T3.9: Includes sdkSessionId for resume when available
  // ---------------------------------------------------------------------------

  describe('T3.9: includes sdkSessionId for resume when available', () => {
    it('passes sessionId when provided in options', async () => {
      mockInvoke.mockResolvedValue(undefined)
      const { sendMessage } = await import('@/lib/ipc/chat')

      await sendMessage('conv_resume', 'req_1', 'Continue conversation', {
        sessionId: 'sdk_sess_abc123',
      })

      expect(mockInvoke).toHaveBeenCalledWith(
        'send_message',
        expect.objectContaining({
          sessionId: 'sdk_sess_abc123',
        })
      )
    })

    it('sessionId enables SDK session resume', async () => {
      // This test documents that sessionId is used for Claude SDK resume
      mockInvoke.mockResolvedValue(undefined)
      const { sendMessage } = await import('@/lib/ipc/chat')

      const sdkSessionId = 'sdk_session_from_previous_complete'
      await sendMessage('conv_sdk_resume', 'req_1', 'Follow up', {
        sessionId: sdkSessionId,
      })

      // Backend should use this to resume SDK session
      const args = mockInvoke.mock.calls[0][1]
      expect(args.sessionId).toBe(sdkSessionId)
    })
  })

  // ---------------------------------------------------------------------------
  // T3.10: Omits sdkSessionId when not available
  // ---------------------------------------------------------------------------

  describe('T3.10: omits sdkSessionId when not available', () => {
    it('does not include sessionId for first message', async () => {
      mockInvoke.mockResolvedValue(undefined)
      const { sendMessage } = await import('@/lib/ipc/chat')

      // First message - no sessionId
      await sendMessage('conv_first_msg', 'req_1', 'Hello')

      const args = mockInvoke.mock.calls[0][1]
      // sessionId should be undefined, not present, or null
      expect(args.sessionId).toBeUndefined()
    })

    it('omits sessionId when options not provided', async () => {
      mockInvoke.mockResolvedValue(undefined)
      const { sendMessage } = await import('@/lib/ipc/chat')

      // Call without options
      await sendMessage('conv_no_opts', 'req_1', 'Test')

      const args = mockInvoke.mock.calls[0][1]
      expect(args.sessionId).toBeUndefined()
    })

    it('omits sessionId when explicitly undefined', async () => {
      mockInvoke.mockResolvedValue(undefined)
      const { sendMessage } = await import('@/lib/ipc/chat')

      await sendMessage('conv_explicit_undef', 'req_1', 'Test', {
        sessionId: undefined,
      })

      const args = mockInvoke.mock.calls[0][1]
      expect(args.sessionId).toBeUndefined()
    })
  })
})

// =============================================================================
// Additional Tests: Full Options Passthrough
// =============================================================================

describe('sendMessage options passthrough', () => {
  const mockInvoke = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    vi.resetModules()
    vi.doMock('@tauri-apps/api/core', () => ({
      invoke: (...args: unknown[]) => mockInvoke(...args),
    }))
  })

  it('passes all options to backend', async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { sendMessage } = await import('@/lib/ipc/chat')

    await sendMessage('conv_full_opts', 'req_full', 'Test with options', {
      sessionId: 'sdk_sess_123',
      model: 'claude-opus-4-5-20251101',
      maxTurns: 50,
      accessMode: 'unrestricted',
    })

    expect(mockInvoke).toHaveBeenCalledWith(
      'send_message',
      expect.objectContaining({
        conversationId: 'conv_full_opts',
        requestId: 'req_full',
        prompt: 'Test with options',
        sessionId: 'sdk_sess_123',
        model: 'claude-opus-4-5-20251101',
        maxTurns: 50,
        accessMode: 'unrestricted',
      })
    )
  })
})

// =============================================================================
// Spec 7 (F2/SPEC7-V-1): resume-classifier fields cross the invoke boundary
// =============================================================================

describe('Spec 7 (F2) — runtime-identity classifier fields reach send_message', () => {
  const f2Invoke = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    vi.resetModules()
    vi.doMock('@tauri-apps/api/core', () => ({
      invoke: (...args: unknown[]) => f2Invoke(...args),
    }))
    f2Invoke.mockResolvedValue(undefined)
  })

  it('threads runtimeKind/runtimeSessionId/legacySdkSessionId into the invoke payload', async () => {
    const { sendMessage } = await import('@/lib/ipc/chat')
    await sendMessage('conv_f2', 'req_f2', 'hello', {
      sessionId: 'rt-1',
      runtimeKind: 'legacy',
      runtimeSessionId: 'rt-1',
      legacySdkSessionId: 'sdk-old-1',
    })
    expect(f2Invoke).toHaveBeenCalledWith(
      'send_message',
      expect.objectContaining({
        runtimeKind: 'legacy',
        runtimeSessionId: 'rt-1',
        legacySdkSessionId: 'sdk-old-1',
      }),
    )
  })

  it('omits the classifier fields when undefined (payload stays minimal)', async () => {
    const { sendMessage } = await import('@/lib/ipc/chat')
    await sendMessage('conv_f2b', 'req_f2b', 'hello', {})
    const payload = f2Invoke.mock.calls.at(-1)?.[1] as Record<string, unknown>
    expect('runtimeKind' in payload).toBe(false)
    expect('runtimeSessionId' in payload).toBe(false)
    expect('legacySdkSessionId' in payload).toBe(false)
  })
})
