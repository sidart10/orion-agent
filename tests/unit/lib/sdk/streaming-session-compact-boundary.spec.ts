/**
 * Phase 2: Compact Boundary Tauri Event Subscription Tests
 *
 * Tests that setupTauriEventSubscription subscribes to compact-boundary events
 * and routes them to the XState actor with COMPACT_BOUNDARY event type.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mock dependencies at module level
vi.mock('@/lib/ipc/chat', () => ({
  subscribeToChatEvents: vi.fn().mockResolvedValue(vi.fn()),
}))

vi.mock('@/lib/ipc/conversation', () => ({
  onCompactBoundary: vi.fn().mockResolvedValue(vi.fn()),
  onCompacting: vi.fn().mockResolvedValue(vi.fn()),
}))

vi.mock('@/lib/ipc/request-registry', () => ({
  requestRegistry: {
    register: vi.fn(),
    unregister: vi.fn(),
    getConversationId: vi.fn(),
  },
}))

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: {
    getState: () => ({
      setActiveRequest: vi.fn(),
      updateSessionProject: vi.fn(),
    }),
  },
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

import { setupTauriEventSubscription } from '@/lib/sdk/streaming-session/tauri-event-handlers'
import { onCompactBoundary } from '@/lib/ipc/conversation'

describe('Phase 2: Compact Boundary Tauri Event Subscription', () => {
  let mockCtx: any
  let subscriptions: Set<() => void>

  beforeEach(() => {
    vi.clearAllMocks()

    // Simulate Tauri environment
    ;(globalThis as any).window = { __TAURI__: true }

    mockCtx = {
      conversationId: 'conv-123',
      getCurrentRequestId: vi.fn().mockReturnValue('req-456'),
      setCurrentRequestId: vi.fn(),
      actor: { send: vi.fn() },
      saveConversationTurn: vi.fn().mockResolvedValue(undefined),
      setProjectPath: vi.fn(),
    }

    subscriptions = new Set()
  })

  it('CB-EVT-001: should subscribe to compact-boundary events', async () => {
    setupTauriEventSubscription(mockCtx, subscriptions)

    // Allow promises to resolve
    await vi.waitFor(() => {
      expect(onCompactBoundary).toHaveBeenCalled()
    })
  })

  it('CB-EVT-002: should send COMPACT_BOUNDARY to actor when matching conversationId', async () => {
    let capturedCallback: ((event: any) => void) | null = null

    ;(onCompactBoundary as any).mockImplementation((cb: any) => {
      capturedCallback = cb
      return Promise.resolve(vi.fn())
    })

    setupTauriEventSubscription(mockCtx, subscriptions)

    // Wait for subscription to be set up
    await vi.waitFor(() => {
      expect(capturedCallback).not.toBeNull()
    })

    // Simulate a compact boundary event for matching conversation
    capturedCallback!({
      requestId: 'req-456',
      conversationId: 'conv-123',
      preTokens: 120000,
      trigger: 'auto',
    })

    expect(mockCtx.actor.send).toHaveBeenCalledWith({
      type: 'COMPACT_BOUNDARY',
      preTokens: 120000,
      trigger: 'auto',
    })
  })

  it('CB-EVT-003: should NOT send COMPACT_BOUNDARY for different conversationId', async () => {
    let capturedCallback: ((event: any) => void) | null = null

    ;(onCompactBoundary as any).mockImplementation((cb: any) => {
      capturedCallback = cb
      return Promise.resolve(vi.fn())
    })

    setupTauriEventSubscription(mockCtx, subscriptions)

    await vi.waitFor(() => {
      expect(capturedCallback).not.toBeNull()
    })

    // Simulate a compact boundary event for DIFFERENT conversation
    capturedCallback!({
      requestId: 'req-789',
      conversationId: 'conv-OTHER',
      preTokens: 80000,
      trigger: 'manual',
    })

    // Should NOT have sent COMPACT_BOUNDARY (but may have sent other things from subscribeToChatEvents)
    const compactBoundaryCalls = (mockCtx.actor.send as any).mock.calls.filter(
      (call: any[]) => call[0]?.type === 'COMPACT_BOUNDARY'
    )
    expect(compactBoundaryCalls).toHaveLength(0)
  })

  it('CB-EVT-004: should add unlisten to subscriptions set', async () => {
    const mockUnlisten = vi.fn()
    ;(onCompactBoundary as any).mockResolvedValue(mockUnlisten)

    setupTauriEventSubscription(mockCtx, subscriptions)

    // Allow promises to resolve
    await vi.waitFor(() => {
      expect(subscriptions.size).toBeGreaterThan(0)
    })

    // The compact boundary unlisten should be in the subscriptions set
    expect(subscriptions.has(mockUnlisten)).toBe(true)
  })
})
