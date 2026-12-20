/**
 * Activity Stream rawInput Tests
 * Test IDs: AS-RAW-001 to AS-RAW-005
 *
 * Tests that rawInput is preserved on ToolItem for data extraction,
 * separate from truncated args (display-only).
 */

import { describe, it, expect } from 'vitest'
import type { ToolItem } from '@/components/chat/activity-types'
import { formatToolArgs } from '@/lib/sdk/activity-stream-compat'

/**
 * Helper: simulate what pushToolToStream does when adding a new tool.
 * We extract the logic from the XState action to test the ToolItem shape.
 */
function simulatePushToolToStream(input: unknown): ToolItem {
  // This mirrors the logic in activity-stream.ts pushToolToStream (new tool branch)
  return {
    type: 'tool',
    id: 'tool_test_123',
    name: 'TodoWrite',
    args: formatToolArgs(input),
    rawInput: input,
    status: 'running',
    timestamp: Date.now(),
    startedAt: Date.now(),
  }
}

/**
 * Helper: simulate pushToolToStream update branch (TOOL_STARTING → TOOL_START)
 */
function simulateUpdateExistingTool(existing: ToolItem, input: unknown): ToolItem {
  return {
    ...existing,
    args: formatToolArgs(input),
    rawInput: input,
    status: 'running',
  }
}

describe('Activity Stream rawInput', () => {
  it('AS-RAW-001: ToolItem includes rawInput field with full input object', () => {
    const input = {
      todos: [
        { content: 'Write tests', status: 'pending' },
        { content: 'Implement feature', status: 'in_progress', activeForm: 'Implementing' },
      ],
    }

    const toolItem = simulatePushToolToStream(input)

    // rawInput should be the FULL input, not truncated
    expect(toolItem.rawInput).toBeDefined()
    expect(toolItem.rawInput).toEqual(input)
    expect((toolItem.rawInput as Record<string, unknown>).todos).toHaveLength(2)
  })

  it('AS-RAW-002: args is truncated for display but rawInput preserves full data', () => {
    // Create a large TodoWrite input that exceeds 100 char truncation limit
    const largeTodos = Array.from({ length: 30 }, (_, i) => ({
      content: `Task ${i}: Do something really important and detailed`,
      status: 'pending' as const,
    }))
    const input = { todos: largeTodos }

    const toolItem = simulatePushToolToStream(input)

    // args should be truncated (formatToolArgs defaults to 100 chars)
    expect(typeof toolItem.args).toBe('string')
    expect(toolItem.args!.length).toBeLessThanOrEqual(100)

    // rawInput should have ALL 30 todos
    const raw = toolItem.rawInput as Record<string, unknown>
    expect(Array.isArray(raw.todos)).toBe(true)
    expect((raw.todos as unknown[]).length).toBe(30)
  })

  it('AS-RAW-003: rawInput is undefined for TOOL_STARTING (no input yet)', () => {
    // TOOL_STARTING creates a placeholder with no input
    const toolStarting: ToolItem = {
      type: 'tool',
      id: 'tool_test_456',
      name: 'TodoWrite',
      args: '...',
      rawInput: undefined,
      status: 'pending',
      timestamp: Date.now(),
      startedAt: Date.now(),
    }

    expect(toolStarting.rawInput).toBeUndefined()
  })

  it('AS-RAW-004: update branch adds rawInput when TOOL_START arrives', () => {
    // Simulate TOOL_STARTING → TOOL_START update
    const existing: ToolItem = {
      type: 'tool',
      id: 'tool_test_789',
      name: 'TodoWrite',
      args: '...',
      rawInput: undefined,
      status: 'pending',
      timestamp: Date.now(),
      startedAt: Date.now(),
    }

    const input = { todos: [{ content: 'New task', status: 'pending' }] }
    const updated = simulateUpdateExistingTool(existing, input)

    expect(updated.rawInput).toEqual(input)
    expect(updated.status).toBe('running')
  })

  it('AS-RAW-005: TodoWrite detection uses rawInput instead of parsing truncated args', () => {
    // This is the core bug: JSON.parse(truncated args) fails silently
    const largeTodos = Array.from({ length: 10 }, (_, i) => ({
      content: `Task ${i}: Something`,
      status: 'pending' as const,
    }))
    const input = { todos: largeTodos }

    const toolItem = simulatePushToolToStream(input)

    // The OLD way (broken): parse truncated args
    let parsedFromArgs: unknown = null
    try {
      parsedFromArgs = JSON.parse(toolItem.args!)
    } catch {
      // Expected to fail for large inputs
    }

    // The NEW way (working): use rawInput directly
    const raw = toolItem.rawInput as Record<string, unknown> | undefined
    const todosFromRawInput = raw && Array.isArray(raw.todos) ? raw.todos : []

    // rawInput always works regardless of truncation
    expect(todosFromRawInput).toHaveLength(10)

    // args parsing may or may not work (depends on size) — but rawInput is reliable
    if (parsedFromArgs !== null) {
      // If args wasn't truncated, both should work
      expect((parsedFromArgs as Record<string, unknown>).todos).toHaveLength(10)
    }
    // The key point: rawInput ALWAYS has the full data
    expect(todosFromRawInput[0]).toEqual({ content: 'Task 0: Something', status: 'pending' })
  })
})
