/**
 * Streaming Machine - RESTORE_ACTIVITY_STREAM Event Tests
 * Epic: Activity Stream & Token Persistence
 *
 * TDD RED Phase - Tests for the RESTORE_ACTIVITY_STREAM event that will be
 * added to the streamingMachine for restoring activity streams from persistence.
 *
 * Requirements:
 * - Event must work from ANY state (idle, complete, error)
 * - Should directly assign items to context.activityStream
 * - Should not trigger state transitions
 * - Should support partial streams (from interrupted sessions)
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createActor } from 'xstate'
import { streamingMachine, type StreamingEvent } from '@/machines/streamingMachine'
import type {
  ActivityItem,
  ThinkingItem,
  ToolItem,
  PermissionItem,
} from '@/components/chat/activity-types'

// =============================================================================
// Type Augmentation (for the new event that doesn't exist yet)
// =============================================================================

// This type declaration documents the expected event shape
// The test will fail until this event is added to streamingMachine
interface RestoreActivityStreamEvent {
  type: 'RESTORE_ACTIVITY_STREAM'
  items: ActivityItem[]
}

// =============================================================================
// Test Data Factories
// =============================================================================

function createThinkingItem(overrides: Partial<ThinkingItem> = {}): ThinkingItem {
  return {
    id: `think_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    type: 'thinking',
    timestamp: Date.now(),
    content: 'Let me analyze this...',
    isStreaming: false,
    ...overrides,
  }
}

function createToolItem(overrides: Partial<ToolItem> = {}): ToolItem {
  return {
    id: `tool_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    type: 'tool',
    timestamp: Date.now(),
    name: 'Read',
    args: JSON.stringify({ path: '/file.ts' }),
    status: 'complete',
    result: { content: 'file contents' },
    isError: false,
    startedAt: Date.now() - 1000,
    completedAt: Date.now(),
    ...overrides,
  }
}

function createPermissionItem(overrides: Partial<PermissionItem> = {}): PermissionItem {
  return {
    id: `perm_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    type: 'permission',
    timestamp: Date.now(),
    requestId: `req_${Math.random().toString(36).slice(2, 8)}`,
    toolName: 'Bash',
    input: { command: 'rm -rf /tmp/test' },
    dangerLevel: 'high',
    resolution: { decision: 'allow', timestamp: Date.now() },
    ...overrides,
  }
}

function createMixedActivityStream(): ActivityItem[] {
  return [
    createThinkingItem({ id: 'think_1', timestamp: 1000 }),
    createToolItem({ id: 'tool_1', timestamp: 2000 }),
    createPermissionItem({ id: 'perm_1', timestamp: 3000 }),
    createToolItem({ id: 'tool_2', timestamp: 4000 }),
    createThinkingItem({ id: 'think_2', timestamp: 5000 }),
  ]
}

// =============================================================================
// Helper Functions
// =============================================================================

type StreamingActor = ReturnType<typeof createActor<typeof streamingMachine>>

function createTestActor(): StreamingActor {
  const actor = createActor(streamingMachine, { input: {} })
  actor.start()
  return actor
}

function getState(actor: StreamingActor): string {
  return actor.getSnapshot().value as string
}

function getActivityStream(actor: StreamingActor): ActivityItem[] {
  return actor.getSnapshot().context.activityStream
}

// =============================================================================
// Event Availability Tests
// =============================================================================

describe('RESTORE_ACTIVITY_STREAM Event Definition', () => {
  it('event type exists in machine definition', () => {
    // This test verifies the event is defined in the machine
    // Will fail until the event is added to streamingMachine.ts
    const actor = createTestActor()
    const snapshot = actor.getSnapshot()

    // Check if the machine can receive this event type
    // In XState v5, we can check if the event is in nextEvents or try sending
    const eventTypes = snapshot.can({ type: 'RESTORE_ACTIVITY_STREAM', items: [] })
    expect(eventTypes).toBe(true)

    actor.stop()
  })
})

// =============================================================================
// State Independence Tests
// =============================================================================

describe('RESTORE_ACTIVITY_STREAM from Idle State', () => {
  let actor: StreamingActor

  beforeEach(() => {
    actor = createTestActor()
  })

  afterEach(() => {
    actor.stop()
  })

  it('works from initial idle state', () => {
    expect(getState(actor)).toBe('idle')

    const items = createMixedActivityStream()
    actor.send({ type: 'RESTORE_ACTIVITY_STREAM', items } as StreamingEvent)

    expect(getActivityStream(actor)).toHaveLength(5)
  })

  it('does not change state when restoring', () => {
    const items = createMixedActivityStream()
    actor.send({ type: 'RESTORE_ACTIVITY_STREAM', items } as StreamingEvent)

    expect(getState(actor)).toBe('idle')
  })
})

describe('RESTORE_ACTIVITY_STREAM from Complete State', () => {
  let actor: StreamingActor

  beforeEach(() => {
    actor = createTestActor()
    // Move to complete state
    actor.send({ type: 'SEND', prompt: 'Hello' })
    actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
    actor.send({
      type: 'COMPLETE',
      stopReason: 'end_turn',
      sessionId: 'sess_123',
      costUsd: 0.01,
      tokenCount: 100,
      inputTokens: 0,
      durationMs: 500,
    })
    expect(getState(actor)).toBe('complete')
  })

  afterEach(() => {
    actor.stop()
  })

  it('works from complete state', () => {
    const items = createMixedActivityStream()
    actor.send({ type: 'RESTORE_ACTIVITY_STREAM', items } as StreamingEvent)

    expect(getActivityStream(actor)).toHaveLength(5)
  })

  it('does not change state when restoring', () => {
    const items = createMixedActivityStream()
    actor.send({ type: 'RESTORE_ACTIVITY_STREAM', items } as StreamingEvent)

    expect(getState(actor)).toBe('complete')
  })

  it('replaces any existing activity stream', () => {
    // The complete state has items from the streaming session
    const existingCount = getActivityStream(actor).length

    const newItems = [createThinkingItem({ id: 'restored_1' })]
    actor.send({ type: 'RESTORE_ACTIVITY_STREAM', items: newItems } as StreamingEvent)

    expect(getActivityStream(actor)).toHaveLength(1)
    expect(getActivityStream(actor)[0].id).toBe('restored_1')
  })
})

describe('RESTORE_ACTIVITY_STREAM from Error State', () => {
  let actor: StreamingActor

  beforeEach(() => {
    actor = createTestActor()
    // Move to error state
    actor.send({ type: 'SEND', prompt: 'Hello' })
    actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
    actor.send({ type: 'ERROR', error: new Error('Test error') })
    expect(getState(actor)).toBe('error')
  })

  afterEach(() => {
    actor.stop()
  })

  it('works from error state', () => {
    const items = createMixedActivityStream()
    actor.send({ type: 'RESTORE_ACTIVITY_STREAM', items } as StreamingEvent)

    expect(getActivityStream(actor)).toHaveLength(5)
  })

  it('does not change state when restoring', () => {
    const items = createMixedActivityStream()
    actor.send({ type: 'RESTORE_ACTIVITY_STREAM', items } as StreamingEvent)

    expect(getState(actor)).toBe('error')
  })
})

// =============================================================================
// Data Assignment Tests
// =============================================================================

describe('Activity Stream Data Assignment', () => {
  let actor: StreamingActor

  beforeEach(() => {
    actor = createTestActor()
  })

  afterEach(() => {
    actor.stop()
  })

  it('assigns empty array correctly', () => {
    actor.send({ type: 'RESTORE_ACTIVITY_STREAM', items: [] } as StreamingEvent)

    expect(getActivityStream(actor)).toEqual([])
  })

  it('assigns single thinking item correctly', () => {
    const item = createThinkingItem({ id: 'think_1', content: 'Restored thinking' })
    actor.send({ type: 'RESTORE_ACTIVITY_STREAM', items: [item] } as StreamingEvent)

    const stream = getActivityStream(actor)
    expect(stream).toHaveLength(1)
    expect(stream[0].type).toBe('thinking')
    expect((stream[0] as ThinkingItem).content).toBe('Restored thinking')
  })

  it('assigns single tool item correctly', () => {
    const item = createToolItem({ id: 'tool_1', name: 'Bash' })
    actor.send({ type: 'RESTORE_ACTIVITY_STREAM', items: [item] } as StreamingEvent)

    const stream = getActivityStream(actor)
    expect(stream).toHaveLength(1)
    expect(stream[0].type).toBe('tool')
    expect((stream[0] as ToolItem).name).toBe('Bash')
  })

  it('assigns single permission item correctly', () => {
    const item = createPermissionItem({ id: 'perm_1', toolName: 'Write' })
    actor.send({ type: 'RESTORE_ACTIVITY_STREAM', items: [item] } as StreamingEvent)

    const stream = getActivityStream(actor)
    expect(stream).toHaveLength(1)
    expect(stream[0].type).toBe('permission')
    expect((stream[0] as PermissionItem).toolName).toBe('Write')
  })

  it('assigns mixed items preserving order', () => {
    const items: ActivityItem[] = [
      createThinkingItem({ id: 'first', timestamp: 1000 }),
      createToolItem({ id: 'second', timestamp: 2000 }),
      createPermissionItem({ id: 'third', timestamp: 3000 }),
    ]
    actor.send({ type: 'RESTORE_ACTIVITY_STREAM', items } as StreamingEvent)

    const stream = getActivityStream(actor)
    expect(stream.map((i) => i.id)).toEqual(['first', 'second', 'third'])
  })

  it('preserves all item properties', () => {
    const item = createToolItem({
      id: 'detailed_tool',
      name: 'Grep',
      args: '{"pattern":"test"}',
      status: 'complete',
      result: { matches: ['/file1.ts', '/file2.ts'] },
      isError: false,
      startedAt: 1000,
      completedAt: 2000,
    })
    actor.send({ type: 'RESTORE_ACTIVITY_STREAM', items: [item] } as StreamingEvent)

    const restored = getActivityStream(actor)[0] as ToolItem
    expect(restored.name).toBe('Grep')
    expect(restored.args).toBe('{"pattern":"test"}')
    expect(restored.status).toBe('complete')
    expect(restored.result).toEqual({ matches: ['/file1.ts', '/file2.ts'] })
    expect(restored.startedAt).toBe(1000)
    expect(restored.completedAt).toBe(2000)
  })
})

// =============================================================================
// Edge Cases and Special Scenarios
// =============================================================================

describe('Edge Cases', () => {
  let actor: StreamingActor

  beforeEach(() => {
    actor = createTestActor()
  })

  afterEach(() => {
    actor.stop()
  })

  it('normalizes streaming thinking items from interrupted session', () => {
    const item = createThinkingItem({
      id: 'interrupted',
      content: 'I was thinking about',
      isStreaming: true, // Session was interrupted mid-stream
    })
    actor.send({ type: 'RESTORE_ACTIVITY_STREAM', items: [item] } as StreamingEvent)

    // Restored items should be normalized to isStreaming: false
    // (historical items should never shimmer)
    const restored = getActivityStream(actor)[0] as ThinkingItem
    expect(restored.isStreaming).toBe(false)
  })

  it('normalizes pending tool to interrupted on restore', () => {
    const item = createToolItem({
      id: 'pending_tool',
      status: 'pending',
      result: undefined,
      completedAt: undefined,
    })
    actor.send({ type: 'RESTORE_ACTIVITY_STREAM', items: [item] } as StreamingEvent)

    const restored = getActivityStream(actor)[0] as ToolItem
    expect(restored.status).toBe('interrupted')
  })

  it('normalizes running tool to interrupted on restore', () => {
    const item = createToolItem({
      id: 'running_tool',
      status: 'running',
      result: undefined,
      completedAt: undefined,
    })
    actor.send({ type: 'RESTORE_ACTIVITY_STREAM', items: [item] } as StreamingEvent)

    const restored = getActivityStream(actor)[0] as ToolItem
    expect(restored.status).toBe('interrupted')
  })

  it('handles tool in cancelled status', () => {
    const item = createToolItem({
      id: 'cancelled_tool',
      status: 'cancelled',
    })
    actor.send({ type: 'RESTORE_ACTIVITY_STREAM', items: [item] } as StreamingEvent)

    const restored = getActivityStream(actor)[0] as ToolItem
    expect(restored.status).toBe('cancelled')
  })

  it('handles permission without resolution', () => {
    const item = createPermissionItem({ id: 'unresolved' })
    delete (item as Partial<PermissionItem>).resolution
    actor.send({ type: 'RESTORE_ACTIVITY_STREAM', items: [item] } as StreamingEvent)

    const restored = getActivityStream(actor)[0] as PermissionItem
    expect(restored.resolution).toBeUndefined()
  })

  it('handles permission with denied resolution', () => {
    const item = createPermissionItem({
      id: 'denied',
      resolution: { decision: 'deny', timestamp: Date.now() },
    })
    actor.send({ type: 'RESTORE_ACTIVITY_STREAM', items: [item] } as StreamingEvent)

    const restored = getActivityStream(actor)[0] as PermissionItem
    expect(restored.resolution?.decision).toBe('deny')
  })

  it('handles large activity stream (100 items)', () => {
    const items = Array.from({ length: 100 }, (_, i) =>
      i % 3 === 0
        ? createThinkingItem({ id: `think_${i}` })
        : i % 3 === 1
          ? createToolItem({ id: `tool_${i}` })
          : createPermissionItem({ id: `perm_${i}` })
    )
    actor.send({ type: 'RESTORE_ACTIVITY_STREAM', items } as StreamingEvent)

    expect(getActivityStream(actor)).toHaveLength(100)
  })
})

// =============================================================================
// Integration with Other Events Tests
// =============================================================================

describe('Interaction with Other Machine Events', () => {
  let actor: StreamingActor

  beforeEach(() => {
    actor = createTestActor()
  })

  afterEach(() => {
    actor.stop()
  })

  it('restored stream is cleared by SEND', () => {
    // Restore some items
    const items = createMixedActivityStream()
    actor.send({ type: 'RESTORE_ACTIVITY_STREAM', items } as StreamingEvent)
    expect(getActivityStream(actor)).toHaveLength(5)

    // Send new message - should clear stream
    actor.send({ type: 'SEND', prompt: 'New message' })

    expect(getActivityStream(actor)).toEqual([])
  })

  it('restored stream is cleared by RESET', () => {
    // Get to complete state first
    actor.send({ type: 'SEND', prompt: 'Hello' })
    actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
    actor.send({
      type: 'COMPLETE',
      stopReason: 'end_turn',
      sessionId: 'sess_123',
      costUsd: 0.01,
      tokenCount: 100,
      inputTokens: 0,
      durationMs: 500,
    })

    // Restore items
    const items = createMixedActivityStream()
    actor.send({ type: 'RESTORE_ACTIVITY_STREAM', items } as StreamingEvent)
    expect(getActivityStream(actor)).toHaveLength(5)

    // Reset
    actor.send({ type: 'RESET' })

    expect(getActivityStream(actor)).toEqual([])
  })

  it('can restore multiple times in sequence', () => {
    const items1 = [createThinkingItem({ id: 'batch1' })]
    const items2 = [createToolItem({ id: 'batch2' })]
    const items3 = [createPermissionItem({ id: 'batch3' })]

    actor.send({ type: 'RESTORE_ACTIVITY_STREAM', items: items1 } as StreamingEvent)
    expect(getActivityStream(actor)[0].id).toBe('batch1')

    actor.send({ type: 'RESTORE_ACTIVITY_STREAM', items: items2 } as StreamingEvent)
    expect(getActivityStream(actor)[0].id).toBe('batch2')

    actor.send({ type: 'RESTORE_ACTIVITY_STREAM', items: items3 } as StreamingEvent)
    expect(getActivityStream(actor)[0].id).toBe('batch3')
  })
})

// =============================================================================
// Type Safety Tests
// =============================================================================

describe('Type Safety', () => {
  it('event requires items array', () => {
    // TypeScript should enforce this at compile time
    // This test documents the expected type shape
    const validEvent: RestoreActivityStreamEvent = {
      type: 'RESTORE_ACTIVITY_STREAM',
      items: [],
    }
    expect(validEvent.type).toBe('RESTORE_ACTIVITY_STREAM')
    expect(Array.isArray(validEvent.items)).toBe(true)
  })

  it('items must be ActivityItem array', () => {
    // This test documents that items should be typed as ActivityItem[]
    const items: ActivityItem[] = [
      createThinkingItem(),
      createToolItem(),
      createPermissionItem(),
    ]
    const event: RestoreActivityStreamEvent = {
      type: 'RESTORE_ACTIVITY_STREAM',
      items,
    }
    expect(event.items.every((i) => ['thinking', 'tool', 'permission'].includes(i.type))).toBe(
      true
    )
  })
})
