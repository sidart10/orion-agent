/**
 * Activity Stream Compatibility Tests
 * Phase 0: Serialization & Backward Compatibility
 *
 * Tests for deriving activityStream from legacy toolCalls/toolResults.
 */

import { describe, it, expect } from 'vitest'
import {
  deriveActivityStream,
  needsDerivation,
  formatToolArgs,
} from '@/lib/sdk/activity-stream-compat'

describe('deriveActivityStream', () => {
  it('returns empty array for null/undefined inputs', () => {
    expect(deriveActivityStream(null, null)).toEqual([])
    expect(deriveActivityStream(undefined, undefined)).toEqual([])
    expect(deriveActivityStream([], [])).toEqual([])
  })

  it('converts toolCalls without results to complete status', () => {
    const toolCalls = [
      { id: 'tool_1', name: 'Read', input: { path: '/file.ts' }, startedAt: 1000 },
    ]

    const result = deriveActivityStream(toolCalls, null)

    expect(result).toHaveLength(1)
    expect(result[0]).toMatchObject({
      type: 'tool',
      id: 'tool_1',
      name: 'Read',
      status: 'complete',
    })
  })

  it('converts toolCalls with results to complete status', () => {
    const toolCalls = [
      { id: 'tool_1', name: 'Grep', input: { pattern: 'test' }, startedAt: 1000 },
    ]
    const toolResults = [
      { toolId: 'tool_1', result: { matches: ['line1'] }, completedAt: 2000 },
    ]

    const result = deriveActivityStream(toolCalls, toolResults)

    expect(result).toHaveLength(1)
    expect(result[0]).toMatchObject({
      type: 'tool',
      id: 'tool_1',
      name: 'Grep',
      status: 'complete',
      result: { matches: ['line1'] },
      isError: undefined,
      startedAt: 1000,
      completedAt: 2000,
    })
  })

  it('converts toolCalls with error results to error status', () => {
    const toolCalls = [
      { id: 'tool_1', name: 'Write', input: { path: '/protected.ts' }, startedAt: 1000 },
    ]
    const toolResults = [
      { toolId: 'tool_1', result: 'Permission denied', isError: true, completedAt: 1500 },
    ]

    const result = deriveActivityStream(toolCalls, toolResults)

    expect(result).toHaveLength(1)
    expect(result[0]).toMatchObject({
      type: 'tool',
      id: 'tool_1',
      name: 'Write',
      status: 'error',
      isError: true,
    })
  })

  it('adds thinking content as first item in stream', () => {
    const toolCalls = [
      { id: 'tool_1', name: 'Read', startedAt: 2000 },
    ]
    const thinkingContent = 'Let me analyze this code...'

    const result = deriveActivityStream(toolCalls, null, thinkingContent)

    expect(result).toHaveLength(2)
    expect(result[0]).toMatchObject({
      type: 'thinking',
      content: thinkingContent,
      isStreaming: false,
    })
    expect(result[0].timestamp).toBeLessThan(result[1].timestamp)
  })

  it('handles multiple tool calls in correct order', () => {
    const toolCalls = [
      { id: 'tool_1', name: 'Glob', startedAt: 1000 },
      { id: 'tool_2', name: 'Read', startedAt: 2000 },
      { id: 'tool_3', name: 'Edit', startedAt: 3000 },
    ]
    const toolResults = [
      { toolId: 'tool_1', result: ['file1.ts'], completedAt: 1500 },
      { toolId: 'tool_2', result: 'content', completedAt: 2500 },
      { toolId: 'tool_3', result: 'success', isError: false, completedAt: 4000 },
    ]

    const result = deriveActivityStream(toolCalls, toolResults)

    expect(result).toHaveLength(3)
    expect(result[0].id).toBe('tool_1')
    expect(result[1].id).toBe('tool_2')
    expect(result[2].id).toBe('tool_3')
  })

  it('truncates long tool args to 100 characters', () => {
    const longInput = { data: 'x'.repeat(200) }
    const toolCalls = [
      { id: 'tool_1', name: 'Write', input: longInput, startedAt: 1000 },
    ]

    const result = deriveActivityStream(toolCalls, null)

    expect(result[0].type).toBe('tool')
    const toolItem = result[0] as { args?: string }
    expect(toolItem.args).toBeDefined()
    expect(toolItem.args!.length).toBeLessThanOrEqual(100)
  })

  it('skips empty/whitespace thinking content', () => {
    const toolCalls = [{ id: 'tool_1', name: 'Read', startedAt: 1000 }]

    expect(deriveActivityStream(toolCalls, null, '')).toHaveLength(1)
    expect(deriveActivityStream(toolCalls, null, '   ')).toHaveLength(1)
    expect(deriveActivityStream(toolCalls, null, '\n\t')).toHaveLength(1)
  })
})

describe('needsDerivation', () => {
  it('returns false when activityStream has items', () => {
    const activityStream = [
      { type: 'tool' as const, id: 't1', name: 'Read', status: 'complete' as const, timestamp: 1000 },
    ]

    expect(needsDerivation(activityStream, null)).toBe(false)
    expect(needsDerivation(activityStream, [{ id: 't1', name: 'Read' }])).toBe(false)
  })

  it('returns true when activityStream is empty but toolCalls exist', () => {
    const toolCalls = [{ id: 't1', name: 'Read' }]

    expect(needsDerivation([], toolCalls)).toBe(true)
    expect(needsDerivation(null, toolCalls)).toBe(true)
    expect(needsDerivation(undefined, toolCalls)).toBe(true)
  })

  it('returns false when both are empty', () => {
    expect(needsDerivation([], [])).toBe(false)
    expect(needsDerivation(null, null)).toBe(false)
    expect(needsDerivation(undefined, undefined)).toBe(false)
  })
})

describe('formatToolArgs', () => {
  it('returns empty string for null/undefined', () => {
    expect(formatToolArgs(null)).toBe('')
    expect(formatToolArgs(undefined)).toBe('')
  })

  it('returns string as-is if under max length', () => {
    expect(formatToolArgs('hello', 100)).toBe('hello')
  })

  it('truncates long strings with ellipsis', () => {
    const long = 'x'.repeat(150)
    const result = formatToolArgs(long, 100)

    expect(result.length).toBe(100)
    expect(result.endsWith('...')).toBe(true)
  })

  it('stringifies objects', () => {
    const obj = { path: '/file.ts', content: 'hello' }
    const result = formatToolArgs(obj)

    expect(result).toContain('path')
    expect(result).toContain('/file.ts')
  })

  it('truncates long objects with ellipsis', () => {
    const obj = { data: 'x'.repeat(200) }
    const result = formatToolArgs(obj, 100)

    expect(result.length).toBe(100)
    expect(result.endsWith('...')).toBe(true)
  })

  it('handles circular references gracefully', () => {
    const circular: { self?: unknown } = {}
    circular.self = circular

    // Should not throw
    const result = formatToolArgs(circular)
    expect(result).toBe('[complex object]')
  })
})

describe('deriveActivityStream with textContent', () => {
  it('adds text item from textContent parameter', () => {
    const result = deriveActivityStream(null, null, undefined, 'Hello, world!')

    expect(result).toHaveLength(1)
    expect(result[0].type).toBe('text')
    expect((result[0] as { content: string }).content).toBe('Hello, world!')
    expect((result[0] as { isPartial: boolean }).isPartial).toBe(false)
  })

  it('places text item before thinking', () => {
    const result = deriveActivityStream(
      null,
      null,
      'I am thinking...',
      'Here is my response.'
    )

    expect(result).toHaveLength(2)
    expect(result[0].type).toBe('text')
    expect(result[1].type).toBe('thinking')
    // Text should have earlier timestamp
    expect(result[0].timestamp).toBeLessThan(result[1].timestamp)
  })

  it('places text item before tools', () => {
    const toolCalls = [
      { id: 'tool_1', name: 'Read', input: { path: '/file.ts' }, startedAt: 1000 },
    ]

    const result = deriveActivityStream(
      toolCalls,
      null,
      undefined,
      'Let me read that file.'
    )

    expect(result).toHaveLength(2)
    expect(result[0].type).toBe('text')
    expect(result[1].type).toBe('tool')
    // Text should have earlier timestamp
    expect(result[0].timestamp).toBeLessThan(result[1].timestamp)
  })

  it('handles text + thinking + tools together', () => {
    const toolCalls = [
      { id: 'tool_1', name: 'Grep', input: { pattern: 'test' }, startedAt: 1000 },
    ]
    const toolResults = [
      { toolId: 'tool_1', result: ['match1', 'match2'], completedAt: 2000 },
    ]

    const result = deriveActivityStream(
      toolCalls,
      toolResults,
      'Analyzing the codebase...',
      'I will search for test patterns.'
    )

    expect(result).toHaveLength(3)
    expect(result[0].type).toBe('text')
    expect(result[1].type).toBe('thinking')
    expect(result[2].type).toBe('tool')
  })

  it('skips empty text content', () => {
    const result = deriveActivityStream(null, null, undefined, '')
    expect(result).toHaveLength(0)
  })

  it('skips whitespace-only text content', () => {
    const result = deriveActivityStream(null, null, undefined, '   \n\t  ')
    expect(result).toHaveLength(0)
  })

  it('preserves text content with leading/trailing whitespace', () => {
    const result = deriveActivityStream(null, null, undefined, '  Hello  ')

    expect(result).toHaveLength(1)
    expect((result[0] as { content: string }).content).toBe('  Hello  ')
  })

  it('text item has correct id format', () => {
    const result = deriveActivityStream(null, null, undefined, 'Test')

    expect(result).toHaveLength(1)
    expect(result[0].id).toMatch(/^text_derived_\d+$/)
  })

  it('handles long text content', () => {
    const longText = 'A'.repeat(10000)
    const result = deriveActivityStream(null, null, undefined, longText)

    expect(result).toHaveLength(1)
    expect((result[0] as { content: string }).content).toHaveLength(10000)
  })

  it('preserves markdown in text content', () => {
    const markdownText = '# Header\n\n**bold** and *italic*\n\n```code```'
    const result = deriveActivityStream(null, null, undefined, markdownText)

    expect(result).toHaveLength(1)
    expect((result[0] as { content: string }).content).toBe(markdownText)
  })
})
