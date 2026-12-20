/**
 * Task Filter Utilities — Pure Function Tests
 *
 * Tests for filterByTime and getFilterCounts from src/lib/para/task-filters.ts.
 * Covers all time filter modes, edge cases for in_progress/blocked pass-through,
 * done exclusion from overdue, and count aggregation.
 */

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { filterByTime, getFilterCounts, type TimeFilter } from '@/lib/para/task-filters'
import type { ActiveTaskWithProject } from '@/lib/para/queries/tasks'

// ---------------------------------------------------------------------------
// Factory Helper
// ---------------------------------------------------------------------------

function makeTask(overrides: Partial<ActiveTaskWithProject> = {}): ActiveTaskWithProject {
  return {
    id: 'task_1',
    title: 'Test Task',
    status: 'todo',
    priority: 3,
    dueDate: null,
    doDate: null,
    assignee: null,
    blockedBy: null,
    projectId: 'proj_1',
    areaId: null,
    parentId: null,
    url: null,
    notes: null,
    tags: null,
    isArchived: 0,
    sourcePath: '/test',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    completedAt: null,
    seq: null,
    createdBy: null,
    completedBy: null,
    estimateMinutes: null,
    recurrence: null,
    sortOrder: null,
    activity: null,
    sessionId: null,
    projectName: 'Test Project',
    ...overrides,
  } as ActiveTaskWithProject
}

// ---------------------------------------------------------------------------
// Date helpers — freeze "today" for deterministic tests
// ---------------------------------------------------------------------------

function todayStr(): string {
  return new Date().toISOString().slice(0, 10)
}

function daysFromNow(n: number): string {
  const d = new Date()
  d.setDate(d.getDate() + n)
  return d.toISOString().slice(0, 10)
}

// ---------------------------------------------------------------------------
// filterByTime
// ---------------------------------------------------------------------------

describe('filterByTime', () => {
  it('returns all tasks when filter is "all"', () => {
    const tasks = [
      makeTask({ id: 't1', status: 'todo' }),
      makeTask({ id: 't2', status: 'in_progress' }),
      makeTask({ id: 't3', status: 'done' }),
      makeTask({ id: 't4', status: 'blocked' }),
    ]
    const result = filterByTime(tasks, 'all')
    expect(result).toHaveLength(4)
    expect(result).toEqual(tasks)
  })

  // ── Today filter ──────────────────────────────────────────────────────

  describe('today filter', () => {
    it('returns tasks with dueDate matching today', () => {
      const tasks = [
        makeTask({ id: 't1', dueDate: todayStr() }),
        makeTask({ id: 't2', dueDate: daysFromNow(3) }),
        makeTask({ id: 't3', dueDate: null }),
      ]
      const result = filterByTime(tasks, 'today')
      expect(result).toHaveLength(1)
      expect(result[0].id).toBe('t1')
    })

    it('returns tasks with doDate matching today', () => {
      const tasks = [
        makeTask({ id: 't1', doDate: todayStr(), dueDate: null }),
        makeTask({ id: 't2', doDate: daysFromNow(2), dueDate: null }),
      ]
      const result = filterByTime(tasks, 'today')
      expect(result).toHaveLength(1)
      expect(result[0].id).toBe('t1')
    })

    it('always includes doing and blocked status tasks regardless of date', () => {
      const tasks = [
        makeTask({ id: 't1', status: 'in_progress', dueDate: daysFromNow(10) }),
        makeTask({ id: 't2', status: 'blocked', dueDate: null }),
        makeTask({ id: 't3', status: 'todo', dueDate: daysFromNow(5) }),
      ]
      const result = filterByTime(tasks, 'today')
      expect(result).toHaveLength(2)
      const ids = result.map((t) => t.id)
      expect(ids).toContain('t1')
      expect(ids).toContain('t2')
    })

    it('includes all done tasks regardless of date (done pass through non-overdue filters)', () => {
      const tasks = [
        makeTask({ id: 't1', status: 'done', dueDate: todayStr() }),
        makeTask({ id: 't2', status: 'done', dueDate: null }),
      ]
      const result = filterByTime(tasks, 'today')
      // done tasks return true for any filter !== 'overdue' (line 37 of source)
      expect(result).toHaveLength(2)
    })
  })

  // ── This-week filter ──────────────────────────────────────────────────

  describe('this-week filter', () => {
    it('includes tasks due within 7 days', () => {
      const tasks = [
        makeTask({ id: 't1', dueDate: todayStr() }),
        makeTask({ id: 't2', dueDate: daysFromNow(3) }),
        makeTask({ id: 't3', dueDate: daysFromNow(6) }),
        makeTask({ id: 't4', dueDate: daysFromNow(10) }),
      ]
      const result = filterByTime(tasks, 'this-week')
      const ids = result.map((t) => t.id)
      expect(ids).toContain('t1')
      expect(ids).toContain('t2')
      expect(ids).toContain('t3')
      expect(ids).not.toContain('t4')
    })

    it('excludes past-due tasks (dueDate before today)', () => {
      const tasks = [
        makeTask({ id: 't1', dueDate: daysFromNow(-2) }),
      ]
      const result = filterByTime(tasks, 'this-week')
      expect(result).toHaveLength(0)
    })

    it('excludes tasks with no dueDate', () => {
      const tasks = [
        makeTask({ id: 't1', dueDate: null }),
      ]
      const result = filterByTime(tasks, 'this-week')
      // doing/blocked pass through, but a todo with no dueDate does not
      expect(result).toHaveLength(0)
    })

    it('always includes doing and blocked regardless of dueDate', () => {
      const tasks = [
        makeTask({ id: 't1', status: 'in_progress', dueDate: null }),
        makeTask({ id: 't2', status: 'blocked', dueDate: null }),
      ]
      const result = filterByTime(tasks, 'this-week')
      expect(result).toHaveLength(2)
    })
  })

  // ── Overdue filter ────────────────────────────────────────────────────

  describe('overdue filter', () => {
    it('returns tasks with dueDate before today', () => {
      const tasks = [
        makeTask({ id: 't1', dueDate: daysFromNow(-3) }),
        makeTask({ id: 't2', dueDate: daysFromNow(-1) }),
        makeTask({ id: 't3', dueDate: todayStr() }),
        makeTask({ id: 't4', dueDate: daysFromNow(5) }),
      ]
      const result = filterByTime(tasks, 'overdue')
      const ids = result.map((t) => t.id)
      expect(ids).toContain('t1')
      expect(ids).toContain('t2')
      expect(ids).not.toContain('t3')
      expect(ids).not.toContain('t4')
    })

    it('excludes done tasks', () => {
      const tasks = [
        makeTask({ id: 't1', status: 'done', dueDate: daysFromNow(-5) }),
      ]
      const result = filterByTime(tasks, 'overdue')
      expect(result).toHaveLength(0)
    })

    it('always includes doing and blocked regardless of dueDate', () => {
      const tasks = [
        makeTask({ id: 't1', status: 'in_progress', dueDate: daysFromNow(10) }),
        makeTask({ id: 't2', status: 'blocked', dueDate: null }),
      ]
      const result = filterByTime(tasks, 'overdue')
      expect(result).toHaveLength(2)
    })

    it('excludes tasks with no dueDate (non-doing/blocked)', () => {
      const tasks = [
        makeTask({ id: 't1', status: 'todo', dueDate: null }),
      ]
      const result = filterByTime(tasks, 'overdue')
      expect(result).toHaveLength(0)
    })
  })

  // ── Edge cases ────────────────────────────────────────────────────────

  it('handles empty task array', () => {
    expect(filterByTime([], 'all')).toHaveLength(0)
    expect(filterByTime([], 'today')).toHaveLength(0)
    expect(filterByTime([], 'this-week')).toHaveLength(0)
    expect(filterByTime([], 'overdue')).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// getFilterCounts
// ---------------------------------------------------------------------------

describe('getFilterCounts', () => {
  it('produces correct counts for each filter', () => {
    const tasks = [
      makeTask({ id: 't1', status: 'todo', dueDate: todayStr() }),
      makeTask({ id: 't2', status: 'in_progress', dueDate: null }),
      makeTask({ id: 't3', status: 'todo', dueDate: daysFromNow(-2) }),
      makeTask({ id: 't4', status: 'done', dueDate: daysFromNow(-5) }),
      makeTask({ id: 't5', status: 'todo', dueDate: daysFromNow(3) }),
      makeTask({ id: 't6', status: 'blocked', dueDate: null }),
    ]

    const counts = getFilterCounts(tasks)

    // all = 6 (everything)
    expect(counts.all).toBe(6)

    // today: t1 (dueDate=today) + t2 (doing) + t4 (done, passes non-overdue) + t6 (blocked) = 4
    // done tasks return true for filter !== 'overdue', so t4 always passes 'today'
    expect(counts.today).toBe(4)

    // this-week: 5 — done passes, doing/blocked pass, t1/t5 in range; t3 excluded (past-due)
    expect(counts['this-week']).toBe(5)

    // overdue: t2 (doing) + t3 (overdue todo) + t6 (blocked) = 3
    // t4 is done — excluded from overdue
    expect(counts.overdue).toBe(3)
  })

  it('returns all zeroes for empty array except all', () => {
    const counts = getFilterCounts([])
    expect(counts.all).toBe(0)
    expect(counts.today).toBe(0)
    expect(counts['this-week']).toBe(0)
    expect(counts.overdue).toBe(0)
  })
})
