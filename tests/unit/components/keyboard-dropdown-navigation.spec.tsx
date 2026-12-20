/**
 * Keyboard Navigation for Inline Dropdowns
 *
 * Tests that inline dropdown menus across the project support:
 * - ArrowDown/ArrowUp to navigate options
 * - Enter to select the highlighted option
 * - Escape to close the dropdown
 * - Highlighted index resets when dropdown opens/closes
 *
 * Components tested:
 * - InlineDropdown (TaskListView.tsx)
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'

// ---------------------------------------------------------------------------
// Mocks (shared)
// ---------------------------------------------------------------------------

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}))
vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}))

// =========================================================================
// 1. InlineDropdown (TaskListView.tsx)
// =========================================================================

import type { TaskGroup } from '@/hooks/useProjectTasks'
import type { ActiveTaskWithProject } from '@/lib/para/queries/tasks'

const mockUpdateTask = vi.fn().mockResolvedValue({})
vi.mock('@/lib/ipc/task-commands', () => ({
  toggleTaskComplete: vi.fn().mockResolvedValue(undefined),
  updateTask: (...args: unknown[]) => mockUpdateTask(...args),
  createTaskInline: vi.fn().mockResolvedValue({}),
  archiveCompletedTasks: vi.fn().mockResolvedValue({ archived: 0, failed: 0 }),
}))

vi.mock('@/components/command-center/InlineTaskForm', () => ({
  InlineTaskForm: () => <div data-testid="inline-task-form">InlineTaskForm</div>,
}))

function makeTask(overrides: Partial<ActiveTaskWithProject> = {}): ActiveTaskWithProject {
  return {
    id: 'task_1',
    title: 'Implement feature',
    status: 'todo',
    priority: 3,
    dueDate: '2026-04-15',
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
    seq: null,
    entity_seq: null,
    createdBy: null,
    completedBy: null,
    estimateMinutes: null,
    recurrence: null,
    sortOrder: null,
    activity: null,
    sessionId: null,
    boundSolutionId: null,
    projectName: 'Alpha',
    ...overrides,
  } as ActiveTaskWithProject // Partial overrides widen optional fields to undefined
}

const todoGroup: TaskGroup = {
  id: 'todo',
  label: 'Todo',
  dotColor: 'bg-orion-fg-muted',
  badgeBg: 'bg-orion-fg-muted/20',
  badgeText: 'text-orion-fg-muted',
  tasks: [
    makeTask({ id: 'task_1', title: 'Task One', status: 'todo', priority: 3 }),
    makeTask({ id: 'task_2', title: 'Task Two', status: 'todo', priority: 2 }),
  ],
}

let mockHookReturn: {
  taskGroups: TaskGroup[]
  isLoading: boolean
  totalCount: number
  doneCount: number
  refresh: () => Promise<void>
}

vi.mock('@/hooks/useProjectTasks', () => ({
  useProjectTasks: () => mockHookReturn,
}))

vi.mock('@/hooks/useTaskExecution', () => ({
  useTaskExecution: () => ({
    executeTask: vi.fn(),
    executingTaskIds: new Set<string>(),
  }),
}))

vi.mock('@/hooks/useAgents', () => ({
  useAgents: () => ({ agents: [] }),
}))

import { TaskListView } from '@/components/project/TaskListView'

// The row's InlineDropdown is the priority picker (P1-P5); the status
// dropdown was removed from rows. Open it on the first task row (P3).
const PRIORITY_OPTION_COUNT = 5

function openFirstRowPriorityDropdown(): HTMLElement {
  const taskRows = screen.getAllByTestId('task-row')
  const priorityBtn = within(taskRows[0]).getByRole('button', { name: 'P3' })
  fireEvent.click(priorityBtn)
  return findDropdownContainer(priorityBtn)
}

// Helper: find the [data-dropdown] container wrapping an InlineDropdown trigger
function findDropdownContainer(trigger: HTMLElement): HTMLElement {
  let el: HTMLElement | null = trigger
  while (el && !el.hasAttribute('data-dropdown')) {
    el = el.parentElement
  }
  return el ?? trigger.parentElement!
}

describe('InlineDropdown keyboard navigation (TaskListView)', () => {
  beforeEach(() => {
    mockHookReturn = {
      taskGroups: [todoGroup],
      isLoading: false,
      totalCount: 2,
      doneCount: 0,
      refresh: vi.fn().mockResolvedValue(undefined),
    }
    mockUpdateTask.mockClear()
  })

  it('ArrowDown highlights first option, ArrowDown again highlights second', () => {
    render(
      <TaskListView projectId="proj_alpha" projectName="Alpha" projects={[]} />
    )

    const container = openFirstRowPriorityDropdown()

    // Options: 1, 2, 3, 4, 5
    const options = container.querySelectorAll('[data-dropdown-option]')
    expect(options.length).toBe(PRIORITY_OPTION_COUNT)

    // ArrowDown -> index 0 (priority 1)
    fireEvent.keyDown(container, { key: 'ArrowDown' })
    expect(options[0].className).toContain('bg-orion-gold/[0.08]')
    expect(options[1].className).not.toContain('bg-orion-gold/[0.08]')

    // ArrowDown -> index 1 (priority 2)
    fireEvent.keyDown(container, { key: 'ArrowDown' })
    expect(options[0].className).not.toContain('bg-orion-gold/[0.08]')
    expect(options[1].className).toContain('bg-orion-gold/[0.08]')
  })

  it('Enter selects the highlighted option and closes dropdown', () => {
    render(
      <TaskListView projectId="proj_alpha" projectName="Alpha" projects={[]} />
    )

    const container = openFirstRowPriorityDropdown()

    // ArrowDown x2 -> priority "2" (index 1)
    fireEvent.keyDown(container, { key: 'ArrowDown' })
    fireEvent.keyDown(container, { key: 'ArrowDown' })
    fireEvent.keyDown(container, { key: 'Enter' })

    // Should call updateTask with priority = '2'
    expect(mockUpdateTask).toHaveBeenCalledWith('task_1', { priority: '2' })

    // Dropdown should be closed
    expect(container.querySelectorAll('[data-dropdown-option]').length).toBe(0)
  })

  it('Escape closes the dropdown without selecting', () => {
    render(
      <TaskListView projectId="proj_alpha" projectName="Alpha" projects={[]} />
    )

    const container = openFirstRowPriorityDropdown()
    expect(container.querySelectorAll('[data-dropdown-option]').length).toBe(PRIORITY_OPTION_COUNT)

    fireEvent.keyDown(container, { key: 'Escape' })

    expect(container.querySelectorAll('[data-dropdown-option]').length).toBe(0)
    expect(mockUpdateTask).not.toHaveBeenCalled()
  })

  it('ArrowUp does not go below index 0', () => {
    render(
      <TaskListView projectId="proj_alpha" projectName="Alpha" projects={[]} />
    )

    const container = openFirstRowPriorityDropdown()
    const options = container.querySelectorAll('[data-dropdown-option]')

    // ArrowDown to index 0, then ArrowUp should stay at 0
    fireEvent.keyDown(container, { key: 'ArrowDown' })
    fireEvent.keyDown(container, { key: 'ArrowUp' })
    expect(options[0].className).toContain('bg-orion-gold/[0.08]')
  })

  it('ArrowDown does not exceed last option', () => {
    render(
      <TaskListView projectId="proj_alpha" projectName="Alpha" projects={[]} />
    )

    const container = openFirstRowPriorityDropdown()
    const options = container.querySelectorAll('[data-dropdown-option]')

    // ArrowDown x10 — should cap at last (index 4 = priority 5)
    for (let i = 0; i < 10; i++) {
      fireEvent.keyDown(container, { key: 'ArrowDown' })
    }
    expect(options[PRIORITY_OPTION_COUNT - 1].className).toContain('bg-orion-gold/[0.08]')
    expect(options[PRIORITY_OPTION_COUNT - 2].className).not.toContain('bg-orion-gold/[0.08]')
  })

  it('Enter with no highlight (index -1) does nothing', () => {
    render(
      <TaskListView projectId="proj_alpha" projectName="Alpha" projects={[]} />
    )

    const container = openFirstRowPriorityDropdown()
    fireEvent.keyDown(container, { key: 'Enter' })

    // No selection should happen
    expect(mockUpdateTask).not.toHaveBeenCalled()
    // Dropdown should still be open
    expect(container.querySelectorAll('[data-dropdown-option]').length).toBe(PRIORITY_OPTION_COUNT)
  })
})
