/**
 * activity-monitor-utils — Unit Tests
 *
 * Tests for deriveActivityMilestones() pure function:
 * 1. Returns empty milestones for empty items array
 * 2. Counts top-level tools, excludes nested subagent tools
 * 3. Extracts subagent milestones with correct status
 * 4. Computes duration from earliest to latest timestamp
 * 5. Sets hasErrors when tool has isError true
 * 6. Sets hasErrors when subagent has error status
 * 7. Sets isActive when tool has running status
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

// ─── Mocks ──────────────────────────────────────────────────────────────────

const mockGenerateSummary = vi.fn((items: unknown[]) =>
  items.length === 0 ? '' : 'Read 3 files, Searched 1 pattern'
)

vi.mock('@/components/chat/ActivityStreamV3', () => ({
  generateSummary: (...args: unknown[]) => mockGenerateSummary(...(args as [unknown[]])),
}))

// ─── Imports (after mocks) ──────────────────────────────────────────────────

import { deriveActivityMilestones } from '@/components/command-center/activity-monitor-utils'
import type { ToolItem, SubagentItem, ActivityItem } from '@/components/chat/activity-types'

// ─── Test Data Factories ────────────────────────────────────────────────────

function makeToolItem(overrides: Partial<ToolItem> = {}): ToolItem {
  return {
    id: `tool_${Math.random().toString(36).slice(2, 8)}`,
    type: 'tool',
    timestamp: Date.now(),
    name: 'some-tool',
    status: 'complete',
    ...overrides,
  }
}

function makeSubagentItem(overrides: Partial<SubagentItem> = {}): SubagentItem {
  return {
    id: `subagent_${Math.random().toString(36).slice(2, 8)}`,
    type: 'subagent',
    timestamp: Date.now(),
    agentType: 'test-agent',
    description: 'doing test work',
    status: 'complete',
    ...overrides,
  }
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe('deriveActivityMilestones', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  // ── 1. Empty items ──────────────────────────────────────────────────────

  it('returns empty milestones for empty items array', () => {
    const result = deriveActivityMilestones([])

    expect(result).toEqual({
      toolSummary: '',
      subagents: [],
      totalDurationMs: null,
      hasErrors: false,
      toolCount: 0,
      isActive: false,
    })
    // Empty array short-circuits without calling generateSummary
    expect(mockGenerateSummary).not.toHaveBeenCalled()
  })

  // ── 2. Top-level tool count excludes nested ─────────────────────────────

  it('counts top-level tools, excludes nested subagent tools', () => {
    const items: ActivityItem[] = [
      makeToolItem({ name: 'some-tool' }),
      makeToolItem({ name: 'another-tool' }),
      makeToolItem({ name: 'nested-tool', parentSubagentId: 'subagent_1' }),
    ]

    const result = deriveActivityMilestones(items)

    expect(result.toolCount).toBe(2)
  })

  // ── 3. Subagent milestones extraction ───────────────────────────────────

  it('extracts subagent milestones with correct status', () => {
    const items: ActivityItem[] = [
      makeSubagentItem({
        id: 'sa_1',
        agentType: 'test-agent',
        description: 'analyzing data',
        status: 'complete',
        durationMs: 5000,
      }),
    ]

    const result = deriveActivityMilestones(items)

    expect(result.subagents).toHaveLength(1)
    expect(result.subagents[0]).toMatchObject({
      agentType: 'test-agent',
      description: 'analyzing data',
      status: 'complete',
      durationMs: 5000,
    })
  })

  // ── 4. Duration from earliest to latest timestamp ───────────────────────

  it('computes duration from earliest to latest timestamp', () => {
    const items: ActivityItem[] = [
      makeToolItem({ timestamp: 1000 }),
      makeToolItem({ timestamp: 2000 }),
      makeToolItem({ timestamp: 3000 }),
    ]

    const result = deriveActivityMilestones(items)

    expect(result.totalDurationMs).toBe(2000)
  })

  // ── 5. hasErrors when tool isError ──────────────────────────────────────

  it('sets hasErrors when tool has isError true', () => {
    const items: ActivityItem[] = [
      makeToolItem({ isError: true, status: 'error' }),
    ]

    const result = deriveActivityMilestones(items)

    expect(result.hasErrors).toBe(true)
  })

  // ── 6. hasErrors when subagent has error status ─────────────────────────

  it('sets hasErrors when subagent has error status', () => {
    const items: ActivityItem[] = [
      makeSubagentItem({ status: 'error', isError: true }),
    ]

    const result = deriveActivityMilestones(items)

    expect(result.hasErrors).toBe(true)
  })

  // ── 7. isActive when tool is running ────────────────────────────────────

  it('sets isActive when tool has running status', () => {
    const items: ActivityItem[] = [
      makeToolItem({ status: 'running' }),
    ]

    const result = deriveActivityMilestones(items)

    expect(result.isActive).toBe(true)
  })
})
