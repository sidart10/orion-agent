/**
 * useProjectTasks Hook Tests
 *
 * Tests for the project-scoped task data hook:
 * - Returns empty groups when projectId is null
 * - Fetches tasks for given projectId on mount
 * - Groups tasks into 5 status groups (todo, queued, in_progress, done, blocked)
 * - Orders groups by TASK_STATUSES declaration order
 * - Augments tasks with projectName
 * - Returns totalCount and doneCount correctly
 * - Refreshes on para-entity-synced event
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, waitFor, act, cleanup } from '@testing-library/react'

// ---------------------------------------------------------------------------
// Mocks — must be declared before importing the hook
// ---------------------------------------------------------------------------

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}))

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

const mockGetActiveTasksByProject = vi.fn().mockResolvedValue([])
const mockGetProjectCompletionCounts = vi
  .fn()
  .mockResolvedValue({ openCount: 0, doneCount: 0 })

vi.mock('@/lib/para/queries/tasks', () => ({
  getActiveTasksByProject: (...args: unknown[]) => mockGetActiveTasksByProject(...args),
  getProjectCompletionCounts: (...args: unknown[]) =>
    mockGetProjectCompletionCounts(...args),
}))

// ---------------------------------------------------------------------------
// Import under test (after mocks)
// ---------------------------------------------------------------------------

import { useProjectTasks } from '@/hooks/useProjectTasks'
import type { ParaTask } from '@/db/schema/paraTasks'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeTask(overrides: Partial<ParaTask> = {}): ParaTask {
  return {
    id: 'task_1',
    title: 'Test task',
    status: 'todo',
    priority: 3,
    dueDate: null,
    doDate: null,
    assignee: null,
    blockedBy: null,
    projectId: 'proj_alpha',
    areaId: null,
    parentId: null,
    url: null,
    notes: null,
    tags: null,
    isArchived: 0,
    sourcePath: '/mock/path',
    createdAt: '2026-03-01T00:00:00Z',
    updatedAt: '2026-03-13T00:00:00Z',
    completedAt: null,
    entity_seq: null,
    seq: null,
    createdBy: null,
    completedBy: null,
    estimateMinutes: null,
    recurrence: null,
    sortOrder: null,
    activity: null,
    sessionId: null,
    boundSolutionId: null,
    assigneeType: null,
    assigneeId: null,
    identifier: null,
    ...overrides,
  }
}

function makeTaskWithStatus(id: string, status: string): ParaTask {
  return makeTask({
    id,
    title: `Task ${id}`,
    status: status as ParaTask['status'],
  })
}

function makeOrionLaunchLegacyTasks(): ParaTask[] {
  const rows: ParaTask[] = []
  const addRows = (count: number, status: string) => {
    for (let i = 0; i < count; i += 1) {
      rows.push(makeTaskWithStatus(`launch_${status}_${i}`, status))
    }
  }

  addRows(48, 'registered')
  addRows(1, 'planned')
  addRows(2, 'executing')
  addRows(8, 'completed')
  return rows
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('useProjectTasks', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetActiveTasksByProject.mockResolvedValue([])
    mockGetProjectCompletionCounts.mockResolvedValue({ openCount: 0, doneCount: 0 })
  })

  afterEach(() => {
    cleanup()
  })

  it('returns empty groups when projectId is null', async () => {
    const { result } = renderHook(() => useProjectTasks(null))

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    expect(result.current.taskGroups).toHaveLength(5)
    expect(result.current.taskGroups.every(g => g.tasks.length === 0)).toBe(true)
    expect(result.current.totalCount).toBe(0)
    expect(result.current.doneCount).toBe(0)
    expect(result.current.openCount).toBe(0)
    expect(mockGetActiveTasksByProject).not.toHaveBeenCalled()
  })

  it('fetches tasks for given projectId on mount', async () => {
    const projectId = 'proj_alpha'
    const mockTasks = [makeTask({ id: 'task_a', title: 'First task' })]
    mockGetActiveTasksByProject.mockResolvedValue(mockTasks)

    renderHook(() => useProjectTasks(projectId))

    await waitFor(() => {
      expect(mockGetActiveTasksByProject).toHaveBeenCalledWith(projectId)
    })
  })

  it('groups tasks into 5 status groups', async () => {
    const mockTasks = [
      makeTask({ id: 'task_a', status: 'in_progress' }),
      makeTask({ id: 'task_b', status: 'todo' }),
      makeTask({ id: 'task_c', status: 'blocked' }),
      makeTask({ id: 'task_d', status: 'done' }),
      makeTask({ id: 'task_e', status: 'queued' }),
    ]
    mockGetActiveTasksByProject.mockResolvedValue(mockTasks)

    const { result } = renderHook(() => useProjectTasks('proj_alpha', 'Alpha'))

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    expect(result.current.taskGroups).toHaveLength(5)

    const doingGroup = result.current.taskGroups.find(g => g.id === 'in_progress')
    const todoGroup = result.current.taskGroups.find(g => g.id === 'todo')
    const blockedGroup = result.current.taskGroups.find(g => g.id === 'blocked')
    const doneGroup = result.current.taskGroups.find(g => g.id === 'done')
    const queuedGroup = result.current.taskGroups.find(g => g.id === 'queued')

    expect(doingGroup?.tasks).toHaveLength(1)
    expect(todoGroup?.tasks).toHaveLength(1)
    expect(blockedGroup?.tasks).toHaveLength(1)
    expect(doneGroup?.tasks).toHaveLength(1)
    expect(queuedGroup?.tasks).toHaveLength(1)
  })

  it('normalizes the Orion Launch 2026 legacy task set before grouping', async () => {
    mockGetActiveTasksByProject.mockResolvedValue(makeOrionLaunchLegacyTasks())
    mockGetProjectCompletionCounts.mockResolvedValue({ openCount: 51, doneCount: 8 })

    const { result } = renderHook(() => useProjectTasks('proj_orl2026_master', 'Orion Launch 2026'))

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    const groups = Object.fromEntries(
      result.current.taskGroups.map((group) => [group.id, group.tasks.length])
    )
    const allTasks = result.current.taskGroups.flatMap((group) => group.tasks)

    expect(allTasks).toHaveLength(59)
    expect(groups.todo).toBe(49)
    expect(groups.queued).toBe(0)
    expect(groups.in_progress).toBe(2)
    expect(groups.done).toBe(8)
    expect(groups.blocked).toBe(0)
    expect(new Set(allTasks.map((task) => task.status))).toEqual(new Set(['todo', 'in_progress', 'done']))
    expect(result.current.openCount).toBe(51)
    expect(result.current.doneCount).toBe(8)
    expect(result.current.totalCount).toBe(59)
  })

  it('orders groups by TASK_STATUSES order', async () => {
    mockGetActiveTasksByProject.mockResolvedValue([])

    const { result } = renderHook(() => useProjectTasks('proj_alpha'))

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    const groupIds = result.current.taskGroups.map(g => g.id)
    expect(groupIds).toEqual([
      'todo', 'queued', 'in_progress', 'done', 'blocked',
    ])
  })

  it('augments tasks with projectName', async () => {
    const projectName = 'Alpha Project'
    const mockTasks = [
      makeTask({ id: 'task_a', status: 'todo' }),
      makeTask({ id: 'task_b', status: 'in_progress' }),
    ]
    mockGetActiveTasksByProject.mockResolvedValue(mockTasks)

    const { result } = renderHook(() => useProjectTasks('proj_alpha', projectName))

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    // All tasks across all groups should have the projectName set
    const allTasks = result.current.taskGroups.flatMap(g => g.tasks)
    expect(allTasks).toHaveLength(2)
    allTasks.forEach(task => {
      expect(task.projectName).toBe(projectName)
    })
  })

  it('returns totalCount and doneCount correctly', async () => {
    const mockTasks = [
      makeTask({ id: 'task_a', status: 'in_progress' }),
      makeTask({ id: 'task_b', status: 'todo' }),
      makeTask({ id: 'task_c', status: 'done' }),
      makeTask({ id: 'task_d', status: 'done' }),
      makeTask({ id: 'task_e', status: 'blocked' }),
    ]
    mockGetActiveTasksByProject.mockResolvedValue(mockTasks)
    // Counts now come from the full-history completion query (archived done
    // tasks count as done) — NOT from the windowed visible-task list.
    mockGetProjectCompletionCounts.mockResolvedValue({ openCount: 3, doneCount: 2 })

    const { result } = renderHook(() => useProjectTasks('proj_alpha', 'Alpha'))

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    expect(result.current.totalCount).toBe(5)
    expect(result.current.doneCount).toBe(2)
    expect(result.current.openCount).toBe(3)
  })

  it('refreshes on para-entity-synced event', async () => {
    const mockTasks = [makeTask({ id: 'task_a', status: 'todo' })]
    mockGetActiveTasksByProject.mockResolvedValue(mockTasks)

    const { result } = renderHook(() => useProjectTasks('proj_alpha', 'Alpha'))

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    // Clear to track the refresh call
    mockGetActiveTasksByProject.mockClear()

    // Dispatch the event that triggers refresh
    act(() => {
      window.dispatchEvent(new CustomEvent('para-entity-synced'))
    })

    // The hook debounces by 300ms, so we need to wait
    await waitFor(() => {
      expect(mockGetActiveTasksByProject).toHaveBeenCalledWith('proj_alpha')
    }, { timeout: 1000 })
  })
})
