/**
 * TaskListView Component Tests
 *
 * Tests for the table-based task list grouped by status:
 * - Renders column headers and grouped task rows
 * - Task row rendering: title, priority dot, status badge, assignee, due date
 * - Visual state variants (doing/blocked/done styling)
 * - Interactions: row click, checkbox toggle, stopPropagation
 * - Collapsible status groups
 * - InlineTaskForm presence
 * - Design token compliance
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

// ---------------------------------------------------------------------------
// Mocks — must be declared before importing the component
// ---------------------------------------------------------------------------

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}))

// Suppress logger noise
vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

const mockToggleTaskComplete = vi.fn().mockResolvedValue(undefined)
vi.mock('@/lib/ipc/task-commands', () => ({
  toggleTaskComplete: (...args: unknown[]) => mockToggleTaskComplete(...args),
}))

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}))

// Mock InlineTaskForm to isolate TaskListView
vi.mock('@/components/command-center/InlineTaskForm', () => ({
  InlineTaskForm: ({ defaultProjectId }: { defaultProjectId?: string }) => (
    <div data-testid="inline-task-form" data-project-id={defaultProjectId}>InlineTaskForm</div>
  ),
}))

// ---------------------------------------------------------------------------
// useProjectTasks mock — configurable per test
// ---------------------------------------------------------------------------

import type { TaskGroup } from '@/hooks/useProjectTasks'
import type { ActiveTaskWithProject } from '@/lib/para/queries/tasks'
import { PRIORITY_DOT_COLOR, STATUS_STYLES } from '@/lib/para/task-constants'

let mockHookReturn: { taskGroups: TaskGroup[]; isLoading: boolean; totalCount: number; doneCount: number; refresh: () => Promise<void> }

vi.mock('@/hooks/useProjectTasks', () => ({
  useProjectTasks: () => mockHookReturn,
}))

const mockExecuteTask = vi.fn()
vi.mock('@/hooks/useAgents', () => ({
  useAgents: () => ({ agents: [], isLoading: false }),
}))

vi.mock('@/hooks/useTaskExecution', () => ({
  useTaskExecution: () => ({
    executeTask: (...args: unknown[]) => mockExecuteTask(...args),
    executingTaskIds: new Set<string>(),
  }),
}))

// ---------------------------------------------------------------------------
// Import under test (after mocks)
// ---------------------------------------------------------------------------

import { TaskListView } from '@/components/project/TaskListView'

// ---------------------------------------------------------------------------
// Mock data factories
// ---------------------------------------------------------------------------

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
    projectName: 'Alpha Project',
    ...overrides,
  }
}

const mockDoingTask = makeTask({
  id: 'task_doing',
  title: 'Build dashboard UI',
  status: 'in_progress',
  priority: 2,
  assignee: 'John Doe',
  dueDate: '2026-04-20',
})

const mockTodoTask = makeTask({
  id: 'task_todo',
  title: 'Write documentation',
  status: 'todo',
  priority: 3,
  assignee: null,
  dueDate: '2026-05-01',
})

const mockBlockedTask = makeTask({
  id: 'task_blocked',
  title: 'Deploy to staging',
  status: 'blocked',
  priority: 1,
  assignee: 'Jane Smith',
  dueDate: '2026-04-10',
})

const mockDoneTask = makeTask({
  id: 'task_done',
  title: 'Setup CI pipeline',
  status: 'done',
  priority: 4,
  assignee: 'Bob Lee',
  dueDate: '2026-03-20',
  completedAt: '2026-03-18T00:00:00Z',
})

const mockOverdueTask = makeTask({
  id: 'task_overdue',
  title: 'Fix critical bug',
  status: 'todo',
  priority: 2,
  assignee: 'Alice Chen',
  dueDate: '2025-01-01',
})

function makeGroups(tasks?: ActiveTaskWithProject[]): TaskGroup[] {
  const allTasks = tasks ?? [mockDoingTask, mockTodoTask, mockOverdueTask, mockBlockedTask, mockDoneTask]

  return [
    {
      id: 'in_progress',
      label: STATUS_STYLES.in_progress.label,
      dotColor: STATUS_STYLES.in_progress.dot,
      badgeBg: STATUS_STYLES.in_progress.bg,
      badgeText: STATUS_STYLES.in_progress.text,
      tasks: allTasks.filter(t => t.status === 'in_progress'),
    },
    {
      id: 'todo',
      label: STATUS_STYLES.todo.label,
      dotColor: STATUS_STYLES.todo.dot,
      badgeBg: STATUS_STYLES.todo.bg,
      badgeText: STATUS_STYLES.todo.text,
      tasks: allTasks.filter(t => t.status === 'todo'),
    },
    {
      id: 'done',
      label: STATUS_STYLES.done.label,
      dotColor: STATUS_STYLES.done.dot,
      badgeBg: STATUS_STYLES.done.bg,
      badgeText: STATUS_STYLES.done.text,
      tasks: allTasks.filter(t => t.status === 'done'),
    },
    {
      id: 'blocked',
      label: STATUS_STYLES.blocked.label,
      dotColor: STATUS_STYLES.blocked.dot,
      badgeBg: STATUS_STYLES.blocked.bg,
      badgeText: STATUS_STYLES.blocked.text,
      tasks: allTasks.filter(t => t.status === 'blocked'),
    },
  ]
}

// ---------------------------------------------------------------------------
// Default props
// ---------------------------------------------------------------------------

const defaultProps = {
  projectId: 'proj_alpha',
  projectName: 'Alpha Project',
  projects: [],
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('TaskListView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockHookReturn = {
      taskGroups: makeGroups(),
      isLoading: false,
      totalCount: 5,
      doneCount: 1,
      refresh: vi.fn(),
    }
  })

  // -------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------

  describe('rendering', () => {
    it('renders no column-header row (v3 — group labels carry the structure)', () => {
      render(<TaskListView {...defaultProps} />)

      expect(screen.queryByText('Task')).not.toBeInTheDocument()
      expect(screen.queryByText('Status')).not.toBeInTheDocument()
      expect(screen.queryByText('Priority')).not.toBeInTheDocument()
      expect(screen.queryByText('Assignee')).not.toBeInTheDocument()
    })

    it('renders tasks grouped by status with group headers', () => {
      render(<TaskListView {...defaultProps} />)

      expect(screen.getByTestId('group-header-in_progress')).toBeInTheDocument()
      expect(screen.getByTestId('group-header-todo')).toBeInTheDocument()
      expect(screen.getByTestId('group-header-blocked')).toBeInTheDocument()
      expect(screen.getByTestId('group-header-done')).toBeInTheDocument()
    })

    it('shows group count in header', () => {
      render(<TaskListView {...defaultProps} />)

      // doing group has 1 task, todo has 2, blocked has 1, done has 1
      const doingHeader = screen.getByTestId('group-header-in_progress')
      expect(doingHeader).toHaveTextContent('1')

      const todoHeader = screen.getByTestId('group-header-todo')
      expect(todoHeader).toHaveTextContent('2')
    })

    it('renders loading state when isLoading is true', () => {
      mockHookReturn = {
        ...mockHookReturn,
        isLoading: true,
      }
      render(<TaskListView {...defaultProps} />)

      expect(screen.getByText(/loading tasks/i)).toBeInTheDocument()
      expect(screen.queryAllByTestId('task-row')).toHaveLength(0)
    })
  })

  // -------------------------------------------------------------------------
  // Task rows
  // -------------------------------------------------------------------------

  describe('task rows', () => {
    it('renders task title in each row', () => {
      render(<TaskListView {...defaultProps} />)

      expect(screen.getByText(mockDoingTask.title)).toBeInTheDocument()
      expect(screen.getByText(mockTodoTask.title)).toBeInTheDocument()
      expect(screen.getByText(mockBlockedTask.title)).toBeInTheDocument()
      expect(screen.getByText(mockDoneTask.title)).toBeInTheDocument()
    })

    it('renders the quiet P{n} priority marker', () => {
      // Render only the doing task (priority 2)
      mockHookReturn = {
        ...mockHookReturn,
        taskGroups: makeGroups([mockDoingTask]),
      }
      render(<TaskListView {...defaultProps} />)

      expect(screen.getByText('P2')).toBeInTheDocument()
    })

    it('conveys status via the group header, not a per-row badge', () => {
      mockHookReturn = {
        ...mockHookReturn,
        taskGroups: makeGroups([mockDoingTask]),
      }
      render(<TaskListView {...defaultProps} />)

      // The status label appears exactly once — the group header.
      expect(screen.getAllByText(STATUS_STYLES.in_progress.label)).toHaveLength(1)
      expect(screen.getByTestId('group-header-in_progress')).toBeInTheDocument()
    })

    it('renders assignee avatar with first 2 chars', () => {
      mockHookReturn = {
        ...mockHookReturn,
        taskGroups: makeGroups([mockDoingTask]),
      }
      render(<TaskListView {...defaultProps} />)

      // John Doe -> 'JD' (first + last initials, uppercase)
      expect(screen.getByText('JD')).toBeInTheDocument()
    })

    it('renders execute button for non-done tasks', () => {
      mockHookReturn = {
        ...mockHookReturn,
        taskGroups: makeGroups([mockDoingTask]),
      }
      render(<TaskListView {...defaultProps} />)

      expect(screen.getByTestId('task-execute')).toBeInTheDocument()
    })

    it('does not render execute button for done tasks', () => {
      mockHookReturn = {
        ...mockHookReturn,
        taskGroups: makeGroups([mockDoneTask]),
      }
      render(<TaskListView {...defaultProps} />)

      expect(screen.queryByTestId('task-execute')).not.toBeInTheDocument()
    })

    it('renders "Unassigned" for tasks without assignee', () => {
      mockHookReturn = {
        ...mockHookReturn,
        taskGroups: makeGroups([mockTodoTask]),
      }
      render(<TaskListView {...defaultProps} />)

      expect(screen.getByText('Unassigned')).toBeInTheDocument()
    })
  })

  // -------------------------------------------------------------------------
  // Visual state variants
  // -------------------------------------------------------------------------

  describe('visual state variants', () => {
    // v3: rows are borderless rounded — no left-border status strips. Status is
    // conveyed by the Status pill, not a coloured row edge.
    it('does not apply a left-border strip to doing rows', () => {
      mockHookReturn = {
        ...mockHookReturn,
        taskGroups: makeGroups([mockDoingTask]),
      }
      render(<TaskListView {...defaultProps} />)

      const row = screen.getByTestId('task-row')
      expect(row.className).not.toContain('border-l')
      expect(row.className).toContain('rounded-card')
    })

    it('does not apply a left-border strip or red tint to blocked rows', () => {
      mockHookReturn = {
        ...mockHookReturn,
        taskGroups: makeGroups([mockBlockedTask]),
      }
      render(<TaskListView {...defaultProps} />)

      const row = screen.getByTestId('task-row')
      expect(row.className).not.toContain('border-l')
      expect(row.className).not.toContain('bg-orion-error')
    })

    it('applies opacity class to done rows', () => {
      mockHookReturn = {
        ...mockHookReturn,
        taskGroups: makeGroups([mockDoneTask]),
      }
      render(<TaskListView {...defaultProps} />)

      const row = screen.getByTestId('task-row')
      expect(row.className).toContain('opacity-60')
    })

    it('quiets done task titles (muted, no strikethrough)', () => {
      mockHookReturn = {
        ...mockHookReturn,
        taskGroups: makeGroups([mockDoneTask]),
      }
      render(<TaskListView {...defaultProps} />)

      const title = screen.getByText(mockDoneTask.title)
      expect(title.className).toContain('text-orion-fg-muted')
      expect(title.className).not.toContain('line-through')
    })
  })

  // -------------------------------------------------------------------------
  // Interactions
  // -------------------------------------------------------------------------

  describe('interactions', () => {
    it('calls onSelectTask when row is clicked', () => {
      const onSelectTask = vi.fn()
      mockHookReturn = {
        ...mockHookReturn,
        taskGroups: makeGroups([mockDoingTask]),
      }
      render(<TaskListView {...defaultProps} onSelectTask={onSelectTask} />)

      fireEvent.click(screen.getByTestId('task-row'))
      expect(onSelectTask).toHaveBeenCalledWith(mockDoingTask)
    })

    it('calls toggleTaskComplete when checkbox is clicked', async () => {
      mockHookReturn = {
        ...mockHookReturn,
        taskGroups: makeGroups([mockTodoTask]),
      }
      render(<TaskListView {...defaultProps} />)

      const checkbox = screen.getByTestId('task-checkbox')
      fireEvent.click(checkbox)

      await waitFor(() => {
        expect(mockToggleTaskComplete).toHaveBeenCalledWith(mockTodoTask.id, mockTodoTask.status)
      })
    })

    it('does not trigger onSelectTask when checkbox is clicked', () => {
      const onSelectTask = vi.fn()
      mockHookReturn = {
        ...mockHookReturn,
        taskGroups: makeGroups([mockTodoTask]),
      }
      render(<TaskListView {...defaultProps} onSelectTask={onSelectTask} />)

      const checkbox = screen.getByTestId('task-checkbox')
      fireEvent.click(checkbox)

      expect(onSelectTask).not.toHaveBeenCalled()
    })
  })

  // -------------------------------------------------------------------------
  // Collapsible groups
  // -------------------------------------------------------------------------

  describe('collapsible groups', () => {
    it('collapses group when header is clicked', () => {
      mockHookReturn = {
        ...mockHookReturn,
        taskGroups: makeGroups([mockDoingTask]),
      }
      render(<TaskListView {...defaultProps} />)

      // Task is visible before collapse
      expect(screen.getByText(mockDoingTask.title)).toBeInTheDocument()

      // Click the doing group header to collapse
      fireEvent.click(screen.getByTestId('group-header-in_progress'))

      // Task should be hidden after collapse
      expect(screen.queryByText(mockDoingTask.title)).not.toBeInTheDocument()
    })

    it('expands group when collapsed header is clicked again', () => {
      mockHookReturn = {
        ...mockHookReturn,
        taskGroups: makeGroups([mockDoingTask]),
      }
      render(<TaskListView {...defaultProps} />)

      const header = screen.getByTestId('group-header-in_progress')

      // Collapse
      fireEvent.click(header)
      expect(screen.queryByText(mockDoingTask.title)).not.toBeInTheDocument()

      // Expand again
      fireEvent.click(header)
      expect(screen.getByText(mockDoingTask.title)).toBeInTheDocument()
    })
  })

  // -------------------------------------------------------------------------
  // InlineTaskForm
  // -------------------------------------------------------------------------

  describe('InlineTaskForm', () => {
    it('renders InlineTaskForm at bottom with project ID', () => {
      render(<TaskListView {...defaultProps} />)

      const form = screen.getByTestId('inline-task-form')
      expect(form).toBeInTheDocument()
      expect(form).toHaveAttribute('data-project-id', defaultProps.projectId)
    })
  })
})
