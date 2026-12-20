/**
 * Summary Text Utility Tests
 */

import { describe, it, expect } from 'vitest'
import {
  generateSummary,
  formatDuration,
  formatTokens,
} from '@/components/chat/ActivityStreamV3/utils/summaryText'
import type { ActivityItem, ToolItem, SubagentItem } from '@/components/chat/activity-types'

describe('summaryText', () => {
  describe('generateSummary', () => {
    it('generates summary for single tool', () => {
      const items: ActivityItem[] = [
        { id: '1', type: 'tool', name: 'Read', status: 'complete', timestamp: Date.now() },
      ]
      expect(generateSummary(items)).toBe('Read 1 file')
    })

    it('pluralizes for multiple same tools', () => {
      const items: ActivityItem[] = [
        { id: '1', type: 'tool', name: 'Read', status: 'complete', timestamp: Date.now() },
        { id: '2', type: 'tool', name: 'Read', status: 'complete', timestamp: Date.now() },
        { id: '3', type: 'tool', name: 'Read', status: 'complete', timestamp: Date.now() },
      ]
      expect(generateSummary(items)).toBe('Read 3 files')
    })

    it('combines different tool types', () => {
      const items: ActivityItem[] = [
        { id: '1', type: 'tool', name: 'Read', status: 'complete', timestamp: Date.now() },
        { id: '2', type: 'tool', name: 'Read', status: 'complete', timestamp: Date.now() },
        { id: '3', type: 'tool', name: 'Grep', status: 'complete', timestamp: Date.now() },
      ]
      expect(generateSummary(items)).toBe('Read 2 files, Searched 1 pattern')
    })

    it('handles Bash/terminal tools', () => {
      const items: ActivityItem[] = [
        { id: '1', type: 'tool', name: 'Bash', status: 'complete', timestamp: Date.now() },
        { id: '2', type: 'tool', name: 'Bash', status: 'complete', timestamp: Date.now() },
      ]
      expect(generateSummary(items)).toBe('Ran 2 commands')
    })

    it('handles Write/Edit tools', () => {
      const items: ActivityItem[] = [
        { id: '1', type: 'tool', name: 'Write', status: 'complete', timestamp: Date.now() },
        { id: '2', type: 'tool', name: 'Edit', status: 'complete', timestamp: Date.now() },
      ]
      expect(generateSummary(items)).toBe('Edited 1 file, Edited 1 file')
    })

    it('handles Glob tool', () => {
      const items: ActivityItem[] = [
        { id: '1', type: 'tool', name: 'Glob', status: 'complete', timestamp: Date.now() },
      ]
      expect(generateSummary(items)).toBe('Found files')
    })

    it('handles external tools (Slack)', () => {
      const items: ActivityItem[] = [
        { id: '1', type: 'tool', name: 'slack_search', status: 'complete', timestamp: Date.now() },
        { id: '2', type: 'tool', name: 'slack_post', status: 'complete', timestamp: Date.now() },
      ]
      expect(generateSummary(items)).toBe('Slack: 2 actions')
    })

    it('handles external tools (GitHub)', () => {
      const items: ActivityItem[] = [
        { id: '1', type: 'tool', name: 'github_create_pr', status: 'complete', timestamp: Date.now() },
      ]
      expect(generateSummary(items)).toBe('GitHub: 1 action')
    })

    it('handles unknown tools with count', () => {
      const items: ActivityItem[] = [
        { id: '1', type: 'tool', name: 'CustomTool', status: 'complete', timestamp: Date.now() },
        { id: '2', type: 'tool', name: 'CustomTool', status: 'complete', timestamp: Date.now() },
      ]
      expect(generateSummary(items)).toBe('Used CustomTool (2x)')
    })

    it('returns Processing for empty items', () => {
      expect(generateSummary([])).toBe('Processing...')
    })

    it('ignores non-tool items in count', () => {
      const items: ActivityItem[] = [
        { id: '1', type: 'thinking', content: 'Thinking...', timestamp: Date.now() },
        { id: '2', type: 'tool', name: 'Read', status: 'complete', timestamp: Date.now() },
      ]
      expect(generateSummary(items)).toBe('Read 1 file')
    })

    it('normalizes tool name case', () => {
      const items: ActivityItem[] = [
        { id: '1', type: 'tool', name: 'read', status: 'complete', timestamp: Date.now() },
        { id: '2', type: 'tool', name: 'READ', status: 'complete', timestamp: Date.now() },
        { id: '3', type: 'tool', name: 'Read', status: 'complete', timestamp: Date.now() },
      ]
      expect(generateSummary(items)).toBe('Read 3 files')
    })
  })

  // ===========================================================================
  // Child tool filtering and subagent counting
  // ===========================================================================

  describe('generateSummary - child tool filtering', () => {
    it('excludes child tools (with parentSubagentId) from tool counts', () => {
      const items: ActivityItem[] = [
        { id: 't1', type: 'tool', name: 'Read', status: 'complete', timestamp: 1 } as ToolItem,
        { id: 't2', type: 'tool', name: 'Read', status: 'complete', timestamp: 2, parentSubagentId: 'subagent_task1' } as ToolItem,
        { id: 't3', type: 'tool', name: 'Read', status: 'complete', timestamp: 3, parentSubagentId: 'subagent_task1' } as ToolItem,
      ]
      const summary = generateSummary(items)
      // Should only count 1 Read (the one without parentSubagentId)
      expect(summary).toBe('Read 1 file')
    })

    it('counts only top-level tools when mixing parent and child tools', () => {
      const items: ActivityItem[] = [
        { id: 't1', type: 'tool', name: 'Read', status: 'complete', timestamp: 1 } as ToolItem,
        { id: 't2', type: 'tool', name: 'Grep', status: 'complete', timestamp: 2 } as ToolItem,
        { id: 't3', type: 'tool', name: 'Read', status: 'complete', timestamp: 3, parentSubagentId: 'sub1' } as ToolItem,
        { id: 't4', type: 'tool', name: 'Grep', status: 'complete', timestamp: 4, parentSubagentId: 'sub1' } as ToolItem,
        { id: 't5', type: 'tool', name: 'Bash', status: 'complete', timestamp: 5, parentSubagentId: 'sub1' } as ToolItem,
      ]
      const summary = generateSummary(items)
      // Only t1 (Read) and t2 (Grep) should be counted
      expect(summary).toBe('Read 1 file, Searched 1 pattern')
    })

    it('returns Processing when all tools are child tools', () => {
      const items: ActivityItem[] = [
        { id: 't1', type: 'tool', name: 'Read', status: 'complete', timestamp: 1, parentSubagentId: 'sub1' } as ToolItem,
        { id: 't2', type: 'tool', name: 'Grep', status: 'complete', timestamp: 2, parentSubagentId: 'sub1' } as ToolItem,
      ]
      const summary = generateSummary(items)
      expect(summary).toBe('Processing...')
    })
  })

  describe('generateSummary - subagent counting', () => {
    it('includes subagent count in summary', () => {
      const items: ActivityItem[] = [
        {
          id: 'sub1',
          type: 'subagent',
          agentType: 'oracle',
          description: 'Research',
          status: 'complete',
          timestamp: 1,
        } as SubagentItem,
      ]
      const summary = generateSummary(items)
      expect(summary).toContain('Ran 1 agent')
    })

    it('pluralizes agent count for multiple subagents', () => {
      const items: ActivityItem[] = [
        {
          id: 'sub1',
          type: 'subagent',
          agentType: 'oracle',
          description: 'Research',
          status: 'complete',
          timestamp: 1,
        } as SubagentItem,
        {
          id: 'sub2',
          type: 'subagent',
          agentType: 'scout',
          description: 'Explore',
          status: 'complete',
          timestamp: 2,
        } as SubagentItem,
      ]
      const summary = generateSummary(items)
      expect(summary).toContain('Ran 2 agents')
    })

    it('combines subagent count with top-level tools', () => {
      const items: ActivityItem[] = [
        { id: 't1', type: 'tool', name: 'Read', status: 'complete', timestamp: 1 } as ToolItem,
        {
          id: 'sub1',
          type: 'subagent',
          agentType: 'oracle',
          description: 'Research',
          status: 'complete',
          timestamp: 2,
        } as SubagentItem,
        // Child tool of subagent -- should be excluded from top-level count
        { id: 't2', type: 'tool', name: 'Grep', status: 'complete', timestamp: 3, parentSubagentId: 'sub1' } as ToolItem,
      ]
      const summary = generateSummary(items)
      expect(summary).toBe('Read 1 file, Ran 1 agent')
    })

    it('shows only subagent count when no top-level tools exist', () => {
      const items: ActivityItem[] = [
        {
          id: 'sub1',
          type: 'subagent',
          agentType: 'scout',
          description: 'Explore',
          status: 'complete',
          timestamp: 1,
        } as SubagentItem,
        { id: 't1', type: 'tool', name: 'Read', status: 'complete', timestamp: 2, parentSubagentId: 'sub1' } as ToolItem,
        { id: 't2', type: 'tool', name: 'Grep', status: 'complete', timestamp: 3, parentSubagentId: 'sub1' } as ToolItem,
      ]
      const summary = generateSummary(items)
      expect(summary).toBe('Ran 1 agent')
    })

    it('handles 3 subagents correctly', () => {
      const items: ActivityItem[] = [
        { id: 'sub1', type: 'subagent', agentType: 'oracle', description: 'R1', status: 'complete', timestamp: 1 } as SubagentItem,
        { id: 'sub2', type: 'subagent', agentType: 'scout', description: 'R2', status: 'running', timestamp: 2 } as SubagentItem,
        { id: 'sub3', type: 'subagent', agentType: 'kraken', description: 'R3', status: 'error', timestamp: 3 } as SubagentItem,
      ]
      const summary = generateSummary(items)
      expect(summary).toBe('Ran 3 agents')
    })
  })

  describe('formatDuration', () => {
    it('formats milliseconds under 1s', () => {
      expect(formatDuration(50)).toBe('50ms')
      expect(formatDuration(500)).toBe('500ms')
      expect(formatDuration(999)).toBe('999ms')
    })

    it('formats seconds with one decimal', () => {
      expect(formatDuration(1000)).toBe('1.0s')
      expect(formatDuration(1500)).toBe('1.5s')
      expect(formatDuration(2340)).toBe('2.3s')
      expect(formatDuration(10000)).toBe('10.0s')
    })
  })

  describe('formatTokens', () => {
    it('formats tokens under 1k without k suffix', () => {
      expect(formatTokens(100)).toBe('~100')
      expect(formatTokens(500)).toBe('~500')
      expect(formatTokens(999)).toBe('~999')
    })

    it('formats tokens 1k and above with k suffix', () => {
      expect(formatTokens(1000)).toBe('~1.0k')
      expect(formatTokens(1500)).toBe('~1.5k')
      expect(formatTokens(4231)).toBe('~4.2k')
      expect(formatTokens(10000)).toBe('~10.0k')
    })
  })

  describe('MCP tool name handling', () => {
    it('groups orion internal tools under single label', () => {
      const items: ActivityItem[] = [
        { id: '1', type: 'tool', name: 'mcp__orion__knowledge_search', status: 'complete', timestamp: Date.now() },
      ]
      expect(generateSummary(items)).toBe('Used Orion')
    })

    it('groups multiple orion tools with count', () => {
      const items: ActivityItem[] = [
        { id: '1', type: 'tool', name: 'mcp__orion__knowledge_search', status: 'complete', timestamp: Date.now() },
        { id: '2', type: 'tool', name: 'mcp__orion__user_profile', status: 'complete', timestamp: Date.now() },
        { id: '3', type: 'tool', name: 'mcp__orion__user_profile', status: 'complete', timestamp: Date.now() },
      ]
      expect(generateSummary(items)).toBe('Used Orion (3x)')
    })

    it('groups canvas internal tools under single label', () => {
      const items: ActivityItem[] = [
        { id: '1', type: 'tool', name: 'mcp__canvas__canvas', status: 'complete', timestamp: Date.now() },
        { id: '2', type: 'tool', name: 'mcp__canvas__canvas_screenshot', status: 'complete', timestamp: Date.now() },
      ]
      expect(generateSummary(items)).toBe('Used Canvas (2x)')
    })

    it('groups external MCP tools by server', () => {
      const items: ActivityItem[] = [
        { id: '1', type: 'tool', name: 'mcp__slack__send_message', status: 'complete', timestamp: Date.now() },
        { id: '2', type: 'tool', name: 'mcp__slack__read_channel', status: 'complete', timestamp: Date.now() },
      ]
      const summary = generateSummary(items)
      expect(summary).toContain('Slack')
      expect(summary).toContain('2 actions')
    })
  })

  describe('Skill tool verb', () => {
    it('generates "Running skill" for single Skill tool', () => {
      const items: ActivityItem[] = [
        { id: '1', type: 'tool', name: 'Skill', status: 'complete', timestamp: Date.now() },
      ]
      expect(generateSummary(items)).toBe('Running skill')
    })

    it('generates "Running 2 skills" for multiple Skill tools', () => {
      const items: ActivityItem[] = [
        { id: '1', type: 'tool', name: 'Skill', status: 'complete', timestamp: Date.now() },
        { id: '2', type: 'tool', name: 'Skill', status: 'complete', timestamp: Date.now() },
      ]
      expect(generateSummary(items)).toBe('Running 2 skills')
    })

    it('combines Skill with other tools in summary', () => {
      const items: ActivityItem[] = [
        { id: '1', type: 'tool', name: 'Read', status: 'complete', timestamp: Date.now() },
        { id: '2', type: 'tool', name: 'Skill', status: 'complete', timestamp: Date.now() },
      ]
      expect(generateSummary(items)).toBe('Read 1 file, Running skill')
    })
  })
})
