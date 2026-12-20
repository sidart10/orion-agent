/**
 * Segmentation Utility Tests
 *
 * Tests for segmentActivityStream which transforms flat activity streams
 * into alternating text bubbles and collapsible chains.
 */

import { describe, it, expect } from 'vitest'
import {
  segmentActivityStream,
  type StreamSegment,
} from '@/components/chat/ActivityStreamV3/utils/segmentStream'
import type { ActivityItem, TextItem, ToolItem, ThinkingItem } from '@/components/chat/activity-types'

// Helper factories
function createTextItem(id: string, content: string, isPartial = false): TextItem {
  return {
    id,
    type: 'text',
    content,
    timestamp: Date.now(),
    isPartial,
  }
}

function createToolItem(id: string, name: string, status: 'pending' | 'running' | 'complete' = 'complete'): ToolItem {
  return {
    id,
    type: 'tool',
    name,
    status,
    timestamp: Date.now(),
  }
}

function createThinkingItem(id: string, content: string): ThinkingItem {
  return {
    id,
    type: 'thinking',
    content,
    timestamp: Date.now(),
  }
}

describe('segmentActivityStream', () => {
  describe('empty and edge cases', () => {
    it('returns empty array for empty input', () => {
      const result = segmentActivityStream([])
      expect(result).toEqual([])
    })

    it('returns empty array for null-like input', () => {
      // TypeScript would catch this, but defensive check
      const result = segmentActivityStream([] as ActivityItem[])
      expect(result).toEqual([])
    })
  })

  describe('text-only streams', () => {
    it('handles stream with only text items', () => {
      const items: ActivityItem[] = [
        createTextItem('1', 'First text'),
        createTextItem('2', 'Second text'),
      ]
      const result = segmentActivityStream(items)

      expect(result).toHaveLength(2)
      expect(result[0].type).toBe('text')
      expect(result[1].type).toBe('text')
    })

    it('skips empty text items', () => {
      const items: ActivityItem[] = [
        createTextItem('1', ''),
        createTextItem('2', '   '),
        createTextItem('3', 'Valid text'),
      ]
      const result = segmentActivityStream(items)

      expect(result).toHaveLength(1)
      expect(result[0].type).toBe('text')
      expect((result[0] as { type: 'text'; item: TextItem }).item.content).toBe('Valid text')
    })

    it('keeps partial text items so streaming text renders progressively', () => {
      const items: ActivityItem[] = [createTextItem('1', 'Streaming...', true)]
      const result = segmentActivityStream(items)

      expect(result).toHaveLength(1)
      expect(result[0]).toMatchObject({ type: 'text', item: { isPartial: true } })
    })
  })

  describe('non-text-only streams', () => {
    it('handles stream with only non-text items', () => {
      const items: ActivityItem[] = [
        createToolItem('1', 'Read'),
        createToolItem('2', 'Edit'),
        createThinkingItem('3', 'Analyzing...'),
      ]
      const result = segmentActivityStream(items)

      expect(result).toHaveLength(1)
      expect(result[0].type).toBe('chain')
      expect((result[0] as { type: 'chain'; items: ActivityItem[] }).items).toHaveLength(3)
    })

    it('groups consecutive non-text items into single chain', () => {
      const items: ActivityItem[] = [
        createToolItem('1', 'Read'),
        createToolItem('2', 'Grep'),
        createToolItem('3', 'Edit'),
      ]
      const result = segmentActivityStream(items)

      expect(result).toHaveLength(1)
      expect(result[0].type).toBe('chain')
      const chain = result[0] as { type: 'chain'; items: ActivityItem[] }
      expect(chain.items).toHaveLength(3)
      expect(chain.items.map(i => i.id)).toEqual(['1', '2', '3'])
    })
  })

  describe('interleaved streams', () => {
    it('creates separate segments for each text item', () => {
      const items: ActivityItem[] = [
        createTextItem('1', 'First'),
        createTextItem('2', 'Second'),
        createTextItem('3', 'Third'),
      ]
      const result = segmentActivityStream(items)

      expect(result).toHaveLength(3)
      result.forEach(seg => expect(seg.type).toBe('text'))
    })

    it('handles stream starting with text', () => {
      const items: ActivityItem[] = [
        createTextItem('1', 'Let me help'),
        createToolItem('2', 'Read'),
      ]
      const result = segmentActivityStream(items)

      expect(result).toHaveLength(2)
      expect(result[0].type).toBe('text')
      expect(result[1].type).toBe('chain')
    })

    it('handles stream ending with text', () => {
      const items: ActivityItem[] = [
        createToolItem('1', 'Read'),
        createTextItem('2', 'Done!'),
      ]
      const result = segmentActivityStream(items)

      expect(result).toHaveLength(2)
      expect(result[0].type).toBe('chain')
      expect(result[1].type).toBe('text')
    })

    it('alternates text and chains correctly', () => {
      const items: ActivityItem[] = [
        createTextItem('1', 'Let me investigate'),
        createToolItem('2', 'Read'),
        createToolItem('3', 'Grep'),
        createTextItem('4', 'Found the issue'),
        createToolItem('5', 'Edit'),
        createTextItem('6', 'Fixed!'),
      ]
      const result = segmentActivityStream(items)

      expect(result).toHaveLength(5)
      expect(result.map(s => s.type)).toEqual(['text', 'chain', 'text', 'chain', 'text'])

      // Verify chain contents
      const chain1 = result[1] as { type: 'chain'; items: ActivityItem[] }
      expect(chain1.items).toHaveLength(2)
      expect(chain1.items.map(i => (i as ToolItem).name)).toEqual(['Read', 'Grep'])

      const chain2 = result[3] as { type: 'chain'; items: ActivityItem[] }
      expect(chain2.items).toHaveLength(1)
      expect((chain2.items[0] as ToolItem).name).toBe('Edit')
    })

    it('preserves item order within chains', () => {
      const items: ActivityItem[] = [
        createThinkingItem('1', 'Thinking...'),
        createToolItem('2', 'Read'),
        createToolItem('3', 'Edit'),
      ]
      const result = segmentActivityStream(items)

      expect(result).toHaveLength(1)
      const chain = result[0] as { type: 'chain'; items: ActivityItem[] }
      expect(chain.items.map(i => i.id)).toEqual(['1', '2', '3'])
    })
  })

  describe('complex scenarios', () => {
    it('handles thinking + tools + text interleaving', () => {
      const items: ActivityItem[] = [
        createThinkingItem('1', 'Let me think...'),
        createTextItem('2', 'I understand the problem'),
        createToolItem('3', 'Read'),
        createToolItem('4', 'Grep'),
        createTextItem('5', 'Found it'),
        createThinkingItem('6', 'Considering options...'),
        createToolItem('7', 'Edit'),
        createTextItem('8', 'All done'),
      ]
      const result = segmentActivityStream(items)

      expect(result).toHaveLength(6)
      expect(result.map(s => s.type)).toEqual([
        'chain', // thinking1
        'text',  // text1
        'chain', // Read, Grep
        'text',  // text2
        'chain', // thinking2, Edit
        'text',  // text3
      ])

      // Verify thinking and tools group together
      const chain3 = result[4] as { type: 'chain'; items: ActivityItem[] }
      expect(chain3.items).toHaveLength(2)
      expect(chain3.items[0].type).toBe('thinking')
      expect(chain3.items[1].type).toBe('tool')
    })

    it('filters empty text between tools (creates separate chains)', () => {
      const items: ActivityItem[] = [
        createToolItem('1', 'Read'),
        createTextItem('2', ''),  // Empty - filtered but still breaks chain
        createToolItem('3', 'Edit'),
      ]
      const result = segmentActivityStream(items)

      // Empty text is filtered but still triggers chain flush
      // This results in 2 chains (one per tool group)
      // This is intentional - text items (even empty ones) mark logical boundaries
      expect(result).toHaveLength(2)
      expect(result[0].type).toBe('chain')
      expect(result[1].type).toBe('chain')
      const chain1 = result[0] as { type: 'chain'; items: ActivityItem[] }
      const chain2 = result[1] as { type: 'chain'; items: ActivityItem[] }
      expect(chain1.items).toHaveLength(1)
      expect(chain2.items).toHaveLength(1)
    })
  })

  describe('child tools with parentSubagentId', () => {
    it('child tools do not break chain segmentation', () => {
      const items: ActivityItem[] = [
        { id: 'sub1', type: 'subagent', agentType: 'oracle', description: 'Research', status: 'running', timestamp: 1 } as ActivityItem,
        { ...createToolItem('t1', 'Read'), parentSubagentId: 'subagent_task1' } as ToolItem,
        { ...createToolItem('t2', 'Grep'), parentSubagentId: 'subagent_task1' } as ToolItem,
      ]
      const result = segmentActivityStream(items)

      // All non-text items should group into a single chain
      expect(result).toHaveLength(1)
      expect(result[0].type).toBe('chain')
      const chain = result[0] as { type: 'chain'; items: ActivityItem[] }
      expect(chain.items).toHaveLength(3)
    })

    it('child tools interleaved with top-level tools stay in same chain', () => {
      const items: ActivityItem[] = [
        createToolItem('t0', 'Read'), // top-level tool
        { id: 'sub1', type: 'subagent', agentType: 'oracle', description: 'Research', status: 'running', timestamp: 1 } as ActivityItem,
        { ...createToolItem('t1', 'Read'), parentSubagentId: 'subagent_task1' } as ToolItem,
        { ...createToolItem('t2', 'Grep'), parentSubagentId: 'subagent_task1' } as ToolItem,
        createToolItem('t3', 'Edit'), // top-level tool after subagent
      ]
      const result = segmentActivityStream(items)

      // All are non-text, so single chain
      expect(result).toHaveLength(1)
      expect(result[0].type).toBe('chain')
      const chain = result[0] as { type: 'chain'; items: ActivityItem[] }
      expect(chain.items).toHaveLength(5)
    })

    it('text between child tools creates separate segments', () => {
      const items: ActivityItem[] = [
        { id: 'sub1', type: 'subagent', agentType: 'oracle', description: 'Research', status: 'complete', timestamp: 1 } as ActivityItem,
        { ...createToolItem('t1', 'Read'), parentSubagentId: 'subagent_task1' } as ToolItem,
        createTextItem('txt1', 'Found something'),
        { ...createToolItem('t2', 'Grep'), parentSubagentId: 'subagent_task1' } as ToolItem,
      ]
      const result = segmentActivityStream(items)

      expect(result).toHaveLength(3)
      expect(result.map(s => s.type)).toEqual(['chain', 'text', 'chain'])
    })
  })

  describe('segment identification helpers', () => {
    it('segments have correct type discriminator for rendering', () => {
      const items: ActivityItem[] = [
        createTextItem('1', 'Hello'),
        createToolItem('2', 'Read'),
        createToolItem('3', 'mcp__canvas__canvas', 'complete'),
      ]
      const result = segmentActivityStream(items)

      // Type guards should work for all segment types
      for (const segment of result) {
        if (segment.type === 'text') {
          expect(segment.item).toBeDefined()
          expect(segment.item.content).toBeDefined()
        } else {
          expect(segment.items).toBeDefined()
          expect(Array.isArray(segment.items)).toBe(true)
        }
      }
    })
  })
})
