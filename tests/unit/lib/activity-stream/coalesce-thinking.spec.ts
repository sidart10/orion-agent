import { describe, it, expect } from 'vitest'
import { coalesceThinkingItems } from '@/lib/activity-stream/coalesce-thinking'
import type { ActivityItem } from '@/components/chat/activity-types'

const think = (id: string, content: string, isStreaming = false): ActivityItem =>
  ({ id, type: 'thinking', content, isStreaming, timestamp: 1 }) as ActivityItem

const tool = (id: string, name: string): ActivityItem =>
  ({ id, type: 'tool', name, status: 'complete', timestamp: 1 }) as ActivityItem

describe('coalesceThinkingItems', () => {
  it('merges two adjacent thinking items into one (anchor id kept)', () => {
    const out = coalesceThinkingItems([think('a', 'first'), think('b', 'second')])
    const thinking = out.filter((i) => i.type === 'thinking')
    expect(thinking).toHaveLength(1)
    expect((thinking[0] as { content: string }).content).toBe('first\n\nsecond')
    expect(thinking[0].id).toBe('a')
  })

  it('merges thinking split only by a hidden internal tool (agents_list)', () => {
    const out = coalesceThinkingItems([
      think('a', 'first'),
      tool('t', 'agents_list'),
      think('b', 'second'),
    ])
    const thinking = out.filter((i) => i.type === 'thinking')
    expect(thinking).toHaveLength(1)
    expect((thinking[0] as { content: string }).content).toBe('first\n\nsecond')
    // The internal tool stays in the array (it renders null at the render layer).
    expect(out.some((i) => i.type === 'tool' && (i as { name: string }).name === 'agents_list')).toBe(true)
  })

  it('treats ToolSearch as a VISIBLE boundary (unhidden 2026-06-12)', () => {
    // ToolSearch is the model's MCP/deferred-tool discovery — it renders as a
    // real row now, so thinking blocks around it must stay distinct.
    const out = coalesceThinkingItems([
      think('a', 'first'),
      tool('t', 'ToolSearch'),
      think('b', 'second'),
    ])
    expect(out.filter((i) => i.type === 'thinking')).toHaveLength(2)
  })

  it('does NOT merge thinking separated by a REAL tool (Bash is genuine work)', () => {
    const out = coalesceThinkingItems([
      think('a', 'first'),
      tool('t', 'Bash'),
      think('b', 'second'),
    ])
    expect(out.filter((i) => i.type === 'thinking')).toHaveLength(2)
  })

  it('reflects the latest streaming state on the merged block', () => {
    const out = coalesceThinkingItems([think('a', 'first', false), think('b', 'second', true)])
    const merged = out.find((i) => i.type === 'thinking') as { isStreaming?: boolean }
    expect(merged.isStreaming).toBe(true)
  })

  it('passes through non-thinking items unchanged', () => {
    const items = [tool('t1', 'Read'), tool('t2', 'Bash')]
    expect(coalesceThinkingItems(items)).toEqual(items)
  })
})
