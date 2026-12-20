/**
 * Characterization Tests for subscribeToChatEvents
 *
 * CRITICAL: These tests document the CURRENT behavior.
 * If these tests fail after changes, it indicates a breaking behavior change.
 *
 * Purpose: Document singleton subscription pattern with event buffering.
 *
 * Current behavior (as of 2026-05-18, post-PR-#85 Pi-parity events):
 * - Always registers all listeners regardless of handlers provided (singleton)
 * - Singleton pattern ensures single subscription to Tauri events
 * - Returns a cleanup function that calls all unlisten functions
 * - Event names follow orion:// namespace
 *
 * Event Types (41 total — keep TOTAL_EVENT_LISTENERS below in sync):
 * - 11 core: message/start, message/chunk, tool/starting, tool/start, tool/complete,
 *            tool/progress, usage/update, context/tokens, session/complete, session/cancelled, session/error
 * - 1 permission: request
 * - 1 hook: hook/event
 * - 2 subagent: subagent/start, subagent/complete
 * - 1 question: question/request
 * - 1 project: project/context-change
 * - 1 path-invalidated: project/path-invalidated
 * - 1 title: session/title-generated
 * - 1 plugin: plugin/skills-discovered
 * - 1 rate-limited: session/rate-limited
 * - 1 balance-warning: billing/balance-warning
 * - 1 model-change: model/change
 * - 1 delegation: delegation/complete
 * - 3 ccw: ccw/flow-update, ccw/queue-update, ccw/loop-update
 *          (F-003 IMPL-006: ccw/cli-output channel RETIRED; output now flows
 *           through orion://cli/output via the Rust serde alias)
 *          (F-003b IMPL-004 / clarification #4: Tauri channel names UNCHANGED;
 *           only the dispatcher handler keys renamed to onOrion*Update, and
 *           the JSON wire tags renamed via serde rename+alias —
 *           `ccw{Flow,Queue,Loop}Update` → `orion{Flow,Queue,Loop}Update`)
 * - 8 orion-cli (F-003 IMPL-004): cli/agent-message, cli/thought, cli/tool-call,
 *                                  cli/tool-result, cli/progress, cli/metadata,
 *                                  cli/stdout, cli/output
 * - 4 task: task/started, task/progress, task/notification, task/para-progress
 * - 1 task-pipeline: task/pipeline-update
 * - 1 queue: queue/update
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Total number of event listeners registered. Must equal Object.keys(CHAT_EVENT_NAMES).length
// in src/lib/ipc/chat-subscription.ts. If you add or remove an entry from CHAT_EVENT_NAMES,
// update this constant AND the breakdown comment above.
//   12 core (incl. tool/input-delta, IMPL-033) + 1 permission + 1 hook + 2 subagent
// + 1 question + 1 project/context-change
// + 1 path-invalidated + 1 title-generated + 1 plugin/skills-discovered + 1 rate-limited
// + 1 balance-warning + 1 model-change + 1 delegation + 3 ccw + 8 orion-cli + 4 task
// + 1 task-pipeline + 1 queue/update
// + 1 agent-bind (agent/bind-result, Stage D PLAN-agent-picker-selection-fix) = 43
const TOTAL_EVENT_LISTENERS = 43

// We need to use vi.doMock for dynamic module mocking
// This allows us to reset the mock between tests

describe('subscribeToChatEvents - CURRENT behavior (characterization)', () => {
  let mockListen: ReturnType<typeof vi.fn>
  let mockUnlisten: ReturnType<typeof vi.fn>

  beforeEach(() => {
    // Reset modules before each test to ensure clean state
    vi.resetModules()

    // Create fresh mocks
    mockUnlisten = vi.fn()
    mockListen = vi.fn().mockResolvedValue(mockUnlisten)

    // Mock Tauri event module
    vi.doMock('@tauri-apps/api/event', () => ({
      listen: mockListen,
    }))
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('should register all event listeners when all handlers provided', async () => {
    // Import after mock is set up
    const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

    await subscribeToChatEvents({
      onMessageStart: vi.fn(),
      onMessageChunk: vi.fn(),
      onToolStart: vi.fn(),
      onToolComplete: vi.fn(),
      onSessionComplete: vi.fn(),
      onError: vi.fn(),
    })

    // CURRENT behavior: 13 listeners (6 core + 4 permission + 1 hook + 2 subagent)
    expect(mockListen).toHaveBeenCalledTimes(TOTAL_EVENT_LISTENERS)

    // Verify exact event names (orion:// namespace)
    expect(mockListen).toHaveBeenCalledWith(
      'orion://message/start',
      expect.any(Function)
    )
    expect(mockListen).toHaveBeenCalledWith(
      'orion://message/chunk',
      expect.any(Function)
    )
    expect(mockListen).toHaveBeenCalledWith(
      'orion://tool/start',
      expect.any(Function)
    )
    expect(mockListen).toHaveBeenCalledWith(
      'orion://tool/complete',
      expect.any(Function)
    )
    expect(mockListen).toHaveBeenCalledWith(
      'orion://session/complete',
      expect.any(Function)
    )
    expect(mockListen).toHaveBeenCalledWith(
      'orion://session/error',
      expect.any(Function)
    )
    // Permission events
    expect(mockListen).toHaveBeenCalledWith(
      'orion://permission/request',
      expect.any(Function)
    )
    // Hook event
    expect(mockListen).toHaveBeenCalledWith(
      'orion://hook/event',
      expect.any(Function)
    )
  })

  it('should return cleanup function that unregisters all listeners', async () => {
    const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

    const cleanup = await subscribeToChatEvents({
      onMessageStart: vi.fn(),
      onMessageChunk: vi.fn(),
      onToolStart: vi.fn(),
      onToolComplete: vi.fn(),
      onSessionComplete: vi.fn(),
      onError: vi.fn(),
    })

    // Cleanup not called yet
    expect(mockUnlisten).not.toHaveBeenCalled()

    // Call cleanup
    cleanup()

    // CURRENT behavior: cleanup calls all 9 unlisten functions
    expect(mockUnlisten).toHaveBeenCalledTimes(TOTAL_EVENT_LISTENERS)
  })

  it('should register all listeners even when partial handlers provided (singleton pattern)', async () => {
    const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

    await subscribeToChatEvents({
      onMessageStart: vi.fn(),
      onMessageChunk: vi.fn(),
      // Omit other handlers - but singleton always registers all
    })

    // CURRENT behavior (post-singleton): always registers all listeners
    // This ensures the singleton can dispatch to any handler when added later
    expect(mockListen).toHaveBeenCalledTimes(TOTAL_EVENT_LISTENERS)
    expect(mockListen).toHaveBeenCalledWith(
      'orion://message/start',
      expect.any(Function)
    )
    expect(mockListen).toHaveBeenCalledWith(
      'orion://message/chunk',
      expect.any(Function)
    )
    expect(mockListen).toHaveBeenCalledWith(
      'orion://tool/start',
      expect.any(Function)
    )
  })

  it('should cleanup all listeners when partial handlers provided (singleton pattern)', async () => {
    const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

    const cleanup = await subscribeToChatEvents({
      onMessageStart: vi.fn(),
      onMessageChunk: vi.fn(),
    })

    cleanup()

    // CURRENT behavior (post-singleton): cleans up all listeners
    // Singleton manages all listeners regardless of which handlers were provided
    expect(mockUnlisten).toHaveBeenCalledTimes(TOTAL_EVENT_LISTENERS)
  })

  it('should register all listeners even when empty handlers object provided (singleton pattern)', async () => {
    const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

    const cleanup = await subscribeToChatEvents({})

    // CURRENT behavior (post-singleton): always registers all listeners
    // Singleton sets up infrastructure regardless of initial handlers
    expect(mockListen).toHaveBeenCalledTimes(TOTAL_EVENT_LISTENERS)

    // Cleanup unregisters all
    cleanup()
    expect(mockUnlisten).toHaveBeenCalledTimes(TOTAL_EVENT_LISTENERS)
  })

  it('should pass event payload to handler (not raw event)', async () => {
    const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

    const onMessageStart = vi.fn()
    let capturedCallback: ((event: unknown) => void) | undefined

    // Capture the callback passed to listen
    mockListen.mockImplementation(
      async (
        eventName: string,
        callback: (event: unknown) => void
      ) => {
        if (eventName === 'orion://message/start') {
          capturedCallback = callback
        }
        return mockUnlisten
      }
    )

    await subscribeToChatEvents({ onMessageStart })

    // Simulate Tauri event (raw event has payload wrapper)
    const rawEvent = {
      event: 'orion://message/start',
      windowLabel: 'main',
      payload: {
        requestId: 'req_123',
        messageId: 'msg_456',
      },
    }

    capturedCallback?.(rawEvent)

    // CURRENT behavior: handler receives payload, not raw event
    expect(onMessageStart).toHaveBeenCalledWith({
      requestId: 'req_123',
      messageId: 'msg_456',
    })
  })

  it('should handle MessageChunk events with correct payload structure', async () => {
    const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

    const onMessageChunk = vi.fn()
    let capturedCallback: ((event: unknown) => void) | undefined

    mockListen.mockImplementation(
      async (
        eventName: string,
        callback: (event: unknown) => void
      ) => {
        if (eventName === 'orion://message/chunk') {
          capturedCallback = callback
        }
        return mockUnlisten
      }
    )

    await subscribeToChatEvents({ onMessageChunk })

    const rawEvent = {
      event: 'orion://message/chunk',
      payload: {
        requestId: 'req_123',
        type: 'text',
        content: 'Hello world',
        isPartial: true,
      },
    }

    capturedCallback?.(rawEvent)

    expect(onMessageChunk).toHaveBeenCalledWith({
      requestId: 'req_123',
      type: 'text',
      content: 'Hello world',
      isPartial: true,
    })
  })

  it('should handle ToolStart events with correct payload structure', async () => {
    const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

    const onToolStart = vi.fn()
    let capturedCallback: ((event: unknown) => void) | undefined

    mockListen.mockImplementation(
      async (
        eventName: string,
        callback: (event: unknown) => void
      ) => {
        if (eventName === 'orion://tool/start') {
          capturedCallback = callback
        }
        return mockUnlisten
      }
    )

    await subscribeToChatEvents({ onToolStart })

    const rawEvent = {
      event: 'orion://tool/start',
      payload: {
        requestId: 'req_123',
        toolId: 'tool_789',
        name: 'Bash',
        input: { command: 'ls -la' },
      },
    }

    capturedCallback?.(rawEvent)

    expect(onToolStart).toHaveBeenCalledWith({
      requestId: 'req_123',
      toolId: 'tool_789',
      name: 'Bash',
      input: { command: 'ls -la' },
    })
  })

  it('should handle ToolComplete events with isError field', async () => {
    const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

    const onToolComplete = vi.fn()
    let capturedCallback: ((event: unknown) => void) | undefined

    mockListen.mockImplementation(
      async (
        eventName: string,
        callback: (event: unknown) => void
      ) => {
        if (eventName === 'orion://tool/complete') {
          capturedCallback = callback
        }
        return mockUnlisten
      }
    )

    await subscribeToChatEvents({ onToolComplete })

    const rawEvent = {
      event: 'orion://tool/complete',
      payload: {
        requestId: 'req_123',
        toolId: 'tool_789',
        result: { output: 'file.txt' },
        isError: false,
      },
    }

    capturedCallback?.(rawEvent)

    expect(onToolComplete).toHaveBeenCalledWith({
      requestId: 'req_123',
      toolId: 'tool_789',
      result: { output: 'file.txt' },
      isError: false,
    })
  })

  it('should handle SessionComplete events with metrics', async () => {
    const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

    const onSessionComplete = vi.fn()
    let capturedCallback: ((event: unknown) => void) | undefined

    mockListen.mockImplementation(
      async (
        eventName: string,
        callback: (event: unknown) => void
      ) => {
        if (eventName === 'orion://session/complete') {
          capturedCallback = callback
        }
        return mockUnlisten
      }
    )

    await subscribeToChatEvents({ onSessionComplete })

    const rawEvent = {
      event: 'orion://session/complete',
      payload: {
        requestId: 'req_123',
        sessionId: 'sess_456',
        costUsd: 0.0025,
        tokenCount: 1500,
        durationMs: 3200,
      },
    }

    capturedCallback?.(rawEvent)

    expect(onSessionComplete).toHaveBeenCalledWith({
      requestId: 'req_123',
      sessionId: 'sess_456',
      costUsd: 0.0025,
      tokenCount: 1500,
      durationMs: 3200,
    })
  })

  it('should handle SessionError events with recoverable flag', async () => {
    const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

    const onError = vi.fn()
    let capturedCallback: ((event: unknown) => void) | undefined

    mockListen.mockImplementation(
      async (
        eventName: string,
        callback: (event: unknown) => void
      ) => {
        if (eventName === 'orion://session/error') {
          capturedCallback = callback
        }
        return mockUnlisten
      }
    )

    await subscribeToChatEvents({ onError })

    const rawEvent = {
      event: 'orion://session/error',
      payload: {
        requestId: 'req_123',
        code: 'RATE_LIMITED',
        message: 'Too many requests',
        recoverable: true,
        retryAfterMs: 5000,
      },
    }

    capturedCallback?.(rawEvent)

    expect(onError).toHaveBeenCalledWith({
      requestId: 'req_123',
      code: 'RATE_LIMITED',
      message: 'Too many requests',
      recoverable: true,
      retryAfterMs: 5000,
    })
  })
})
