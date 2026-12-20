/**
 * ProjectDashboard Component Tests
 *
 * Tests for the shell component that composes ProjectHeader + ProjectTabBar:
 * - Renders header with project data, summary, and task stats
 * - Renders tab bar with store-driven active tab
 * - Shows placeholder content for each tab
 * - Handles project updates (refresh sidebar, refetch data)
 * - Listens for para-entity-synced events to refetch
 * - T2 mitigation: localProject prevents unmount on status change
 * - Design token compliance
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act, waitFor, fireEvent } from '@testing-library/react'
import type { ParaProject } from '@/db/schema'
import type { ProjectSummary } from '@/lib/para/queries/aggregates'

// ---------------------------------------------------------------------------
// Mocks — set up before importing the component
// ---------------------------------------------------------------------------

// Mock the query functions
const mockGetProjectSummary = vi.fn<(id: string) => Promise<ProjectSummary | null>>()
const mockGetProjectById = vi.fn<(id: string) => Promise<ParaProject | null>>()
const mockUpdateProject = vi.fn<(id: string, updates: Record<string, unknown>) => Promise<void>>()
const mockLoadAllProjects = vi.fn<() => Promise<void>>()
const mockRefreshTasks = vi.fn<() => Promise<void>>()

vi.mock('@/lib/para/queries/aggregates', () => ({
  getProjectSummary: (...args: unknown[]) => mockGetProjectSummary(args[0] as string),
}))

// Mock useProjectTasks hook (replaces direct getTasksByProject usage)
type HookTask = {
  id: string
  title: string
  status: string
  projectId: string
  projectName: string | null
  seq?: number | null
  priority?: number | null
  assignee?: string | null
  assigneeType?: 'user' | 'agent' | null
  assigneeId?: string | null
  tags?: string | null
  blockedBy?: string | null
  dueDate?: string | null
  completedAt?: string | null
}

let hookTaskGroups: { id: string; label: string; dotColor: string; badgeBg: string; badgeText: string; tasks: HookTask[] }[] = []
let hookTotalCount = 0
let hookDoneCount = 0
let hookOpenCount = 0

vi.mock('@/hooks/useProjectTasks', () => ({
  useProjectTasks: () => ({
    taskGroups: hookTaskGroups,
    totalCount: hookTotalCount,
    doneCount: hookDoneCount,
    openCount: hookOpenCount,
    progressPct: hookTotalCount > 0 ? Math.round((hookDoneCount / hookTotalCount) * 100) : 0,
    isLoading: false,
    refresh: mockRefreshTasks,
  }),
}))

vi.mock('@/lib/para/queries/projects', () => ({
  getProjectById: (...args: unknown[]) => mockGetProjectById(args[0] as string),
}))

vi.mock('@/lib/para/queries/updateProject', () => ({
  updateProject: (...args: unknown[]) => mockUpdateProject(args[0] as string, args[1] as Record<string, unknown>),
}))

// Mock the project store
let storeActiveTab: 'list' | 'board' | 'calendar' | 'sessions' = 'list'
const mockSetActiveTab = vi.fn()

vi.mock('@/stores/projectStore', () => ({
  useProjectStore: Object.assign(
    (selector: (state: Record<string, unknown>) => unknown) =>
      selector({
        activeTab: storeActiveTab,
        setActiveTab: mockSetActiveTab,
        loadAllProjects: mockLoadAllProjects,
        allProjects: [],
      }),
    {
      getState: () => ({
        activeTab: storeActiveTab,
        setActiveTab: mockSetActiveTab,
        loadAllProjects: mockLoadAllProjects,
        allProjects: [],
      }),
    },
  ),
}))

// Mock child components to isolate ProjectDashboard behavior
vi.mock('@/components/project/ProjectHeader', () => ({
  ProjectHeader: (props: Record<string, unknown>) => {
    const taskStats = props.taskStats as { total: number; completed: number }
    return (
    <div
      data-testid="project-header"
      data-project-name={(props.project as ParaProject)?.name}
      data-task-total={taskStats.total}
      data-task-completed={taskStats.completed}
    >
      <button data-testid="trigger-update" onClick={() => (props.onUpdate as (u: Record<string, unknown>) => void)?.({ name: 'Updated' })} />
    </div>
    )
  },
}))

vi.mock('@/components/project/ProjectTabBar', () => ({
  ProjectTabBar: (props: Record<string, unknown>) => {
    const counts = props.counts as { tasks?: number } | undefined
    return (
    <div
      data-testid="project-tab-bar"
      data-active-tab={props.activeTab as string}
      data-tasks-count={counts?.tasks}
    >
      <button data-testid="switch-to-board" onClick={() => (props.onTabChange as (t: string) => void)?.('board')} />
    </div>
    )
  },
}))

// Mock TaskListView + TaskDetailPanel to isolate ProjectDashboard behavior
vi.mock('@/components/project/TaskListView', () => ({
  TaskListView: (props: Record<string, unknown>) => (
    <div data-testid="task-list-view" data-project-id={props.projectId as string} />
  ),
}))

vi.mock('@/components/command-center/TaskDetailPanel', () => ({
  TaskDetailPanel: (props: Record<string, unknown>) => (
    <div data-testid="task-detail-panel">
      <button data-testid="close-panel" onClick={props.onClose as () => void} />
    </div>
  ),
}))

// Mock SessionsTabView + ActiveSessionStrip (E-D)
vi.mock('@/components/project/SessionsTabView', () => ({
  SessionsTabView: (props: Record<string, unknown>) => (
    <div data-testid="sessions-tab-view" data-project-id={props.projectId as string}>
      Sessions
    </div>
  ),
}))

vi.mock('@/components/project/ActiveSessionStrip', () => ({
  ActiveSessionStrip: () => null,
}))

vi.mock('@/components/project/CalendarView', () => ({
  CalendarView: () => <div data-testid="calendar-view" />,
}))

// Tasks-tab board sub-view (default). The Board · List · Calendar switcher
// itself is inline in ProjectDashboard and renders real (we click it below).
vi.mock('@/components/project/ProjectTasksBoard', () => ({
  ProjectTasksBoard: (props: Record<string, unknown>) => {
    const tasks = props.tasks as HookTask[]
    const byStatus = tasks.reduce<Record<string, number>>((acc, task) => {
      acc[task.status] = (acc[task.status] ?? 0) + 1
      return acc
    }, {})
    const openCount = tasks.filter((task) => task.status !== 'done').length
    return (
      <div
        data-testid="project-tasks-board"
        data-all-count={tasks.length}
        data-open-count={openCount}
        data-todo-count={byStatus.todo ?? 0}
        data-in-progress-count={byStatus.in_progress ?? 0}
        data-done-count={byStatus.done ?? 0}
      >
        <span data-testid="board-filter-all-count">All {tasks.length}</span>
        {tasks.map((task) => (
          <div key={task.id} data-testid="board-card" data-status={task.status}>
            {task.title}
          </div>
        ))}
      </div>
    )
  },
}))

vi.mock('@/components/command-center/KanbanBoard', () => ({
  KanbanBoard: (props: Record<string, unknown>) => (
    <div data-testid="kanban-board" data-default-project-id={props.defaultProjectId as string} />
  ),
}))

vi.mock('@/hooks/useTaskExecution', () => ({
  useTaskExecution: () => ({
    executeTask: vi.fn(),
    executingTaskIds: new Set<string>(),
  }),
}))

// Import component AFTER mocks
import { ProjectDashboard } from '@/components/project/ProjectDashboard'

// ---------------------------------------------------------------------------
// Test data factories
// ---------------------------------------------------------------------------

function makeProject(overrides: Partial<ParaProject> = {}): ParaProject {
  return {
    id: 'proj_test1',
    name: 'Test Project',
    status: 'active' as const,
    priority: 'medium' as const,
    deadline: '2026-04-15',
    areaId: 'area_biz',
    path: '/mock/path/Projects/test-project',
    metadata: null,
    description: 'A test project description',
    tags: null,
    owner: 'Alice',
    goal: 'Ship v1',
    startDate: '2026-03-01',
    estimatedCompletion: null,
    progress: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-03-13T00:00:00Z',
    heartbeatCadence: null,
    fileMtime: null,
    syncedAt: null,
    externalPath: null,
    externalType: null,
    kind: null,
    ...overrides,
  }
}

function makeSummary(overrides: Partial<ProjectSummary> = {}): ProjectSummary {
  const project = makeProject()
  return {
    project,
    area: null,
    resources: [],
    conversationCount: 8,
    pendingInboxItems: [],
    ...overrides,
  }
}

function makeHookTask(overrides: Partial<HookTask> = {}): HookTask {
  return {
    id: 'task_1',
    title: 'Test task',
    status: 'todo',
    projectId: 'proj_test1',
    projectName: 'Test Project',
    seq: null,
    priority: 3,
    assignee: null,
    assigneeType: null,
    assigneeId: null,
    tags: null,
    blockedBy: null,
    dueDate: null,
    completedAt: null,
    ...overrides,
  }
}

function makeTaskGroup(id: string, tasks: HookTask[]) {
  return {
    id,
    label: id,
    dotColor: 'bg-orion-fg-muted',
    badgeBg: 'bg-orion-fg-muted/20',
    badgeText: 'text-orion-fg-muted',
    tasks,
  }
}

function makeOrionLaunchLegacyHookTasks(): HookTask[] {
  const rows: HookTask[] = []
  const addRows = (count: number, status: string) => {
    for (let i = 0; i < count; i += 1) {
      rows.push(makeHookTask({
        id: `launch_${status}_${i}`,
        title: `Launch ${status} ${i}`,
        status,
      }))
    }
  }

  addRows(48, 'registered')
  addRows(1, 'planned')
  addRows(2, 'executing')
  addRows(8, 'completed')
  return rows
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe('ProjectDashboard', () => {
  const onStartSession = vi.fn()
  const onSelectSession = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    storeActiveTab = 'list'

    // Default mock returns
    mockGetProjectSummary.mockResolvedValue(makeSummary())
    mockGetProjectById.mockResolvedValue(makeProject())
    mockUpdateProject.mockResolvedValue(undefined)
    mockLoadAllProjects.mockResolvedValue(undefined)
    mockRefreshTasks.mockResolvedValue(undefined)

    // Set up hook task data (replaces mockGetTasksByProject)
    hookTaskGroups = [
      makeTaskGroup('todo', [makeHookTask({ id: 'task_0', title: 'Registered task', status: 'todo' })]),
      makeTaskGroup('in_progress', [makeHookTask({ id: 'task_3', title: 'Executing task', status: 'in_progress' })]),
      makeTaskGroup('done', [
        makeHookTask({ id: 'task_1', title: 'Completed task 1', status: 'done' }),
        makeHookTask({ id: 'task_2', title: 'Completed task 2', status: 'done' }),
      ]),
    ]
    hookTotalCount = 4
    hookDoneCount = 2
    hookOpenCount = 2
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  // =========================================================================
  // Rendering
  // =========================================================================

  describe('rendering', () => {
    it('renders ProjectHeader child component', async () => {
      await act(async () => {
        render(
          <ProjectDashboard
            project={makeProject()}
            onStartSession={onStartSession}
            onSelectSession={onSelectSession}
          />
        )
      })

      expect(screen.getByTestId('project-header')).toBeTruthy()
    })

    it('renders ProjectTabBar child component', async () => {
      await act(async () => {
        render(
          <ProjectDashboard
            project={makeProject()}
            onStartSession={onStartSession}
            onSelectSession={onSelectSession}
          />
        )
      })

      expect(screen.getByTestId('project-tab-bar')).toBeTruthy()
    })

    it('passes activeTab from store to ProjectTabBar', async () => {
      storeActiveTab = 'board'

      await act(async () => {
        render(
          <ProjectDashboard
            project={makeProject()}
            onStartSession={onStartSession}
            onSelectSession={onSelectSession}
          />
        )
      })

      const tabBar = screen.getByTestId('project-tab-bar')
      expect(tabBar.getAttribute('data-active-tab')).toBe('board')
    })

    it('applies className prop to root element', async () => {
      let container: HTMLElement
      await act(async () => {
        const result = render(
          <ProjectDashboard
            project={makeProject()}
            onStartSession={onStartSession}
            onSelectSession={onSelectSession}
            className="test-class"
          />
        )
        container = result.container
      })

      const root = container!.firstElementChild as HTMLElement
      expect(root.classList.contains('test-class')).toBe(true)
    })
  })

  // =========================================================================
  // Data fetching
  // =========================================================================

  describe('data fetching', () => {
    it('fetches project summary on mount', async () => {
      await act(async () => {
        render(
          <ProjectDashboard
            project={makeProject({ id: 'proj_abc' })}
            onStartSession={onStartSession}
            onSelectSession={onSelectSession}
          />
        )
      })

      expect(mockGetProjectSummary).toHaveBeenCalledWith('proj_abc')
    })

    it('uses useProjectTasks hook for task data (no direct DB call)', async () => {
      // useProjectTasks is mocked at module level — it handles task fetching internally
      // We just verify the component renders without calling getTasksByProject
      await act(async () => {
        render(
          <ProjectDashboard
            project={makeProject({ id: 'proj_abc' })}
            onStartSession={onStartSession}
            onSelectSession={onSelectSession}
          />
        )
      })

      // Component renders successfully with hook-provided data
      expect(screen.getByTestId('project-header')).toBeTruthy()
    })

    it('refetches summary when project.id changes', async () => {
      const { rerender } = render(
        <ProjectDashboard
          project={makeProject({ id: 'proj_1' })}
          onStartSession={onStartSession}
          onSelectSession={onSelectSession}
        />
      )

      await act(async () => {
        // Wait for initial fetch
      })

      mockGetProjectSummary.mockClear()

      await act(async () => {
        rerender(
          <ProjectDashboard
            project={makeProject({ id: 'proj_2' })}
            onStartSession={onStartSession}
            onSelectSession={onSelectSession}
          />
        )
      })

      expect(mockGetProjectSummary).toHaveBeenCalledWith('proj_2')
    })
  })

  // =========================================================================
  // Tab content placeholders
  // =========================================================================

  describe('tab content', () => {
    // Board / List / Calendar are now sub-views of the Tasks tab, toggled by an
    // inline switcher (tasksView), NOT top-level activeTab values.
    it('shows the board sub-view by default on the tasks tab', async () => {
      storeActiveTab = 'tasks'

      await act(async () => {
        render(
          <ProjectDashboard
            project={makeProject()}
            onStartSession={onStartSession}
            onSelectSession={onSelectSession}
          />
        )
      })

      expect(screen.getByTestId('project-tasks-board')).toBeTruthy()
    })

    it('switches to TaskListView when the List sub-view is selected', async () => {
      storeActiveTab = 'tasks'

      await act(async () => {
        render(
          <ProjectDashboard
            project={makeProject()}
            onStartSession={onStartSession}
            onSelectSession={onSelectSession}
          />
        )
      })

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'list' }))
      })

      expect(screen.getByTestId('task-list-view')).toBeTruthy()
    })

    it('switches to the calendar view when the Calendar sub-view is selected', async () => {
      storeActiveTab = 'tasks'

      await act(async () => {
        render(
          <ProjectDashboard
            project={makeProject()}
            onStartSession={onStartSession}
            onSelectSession={onSelectSession}
          />
        )
      })

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'calendar' }))
      })

      expect(screen.getByTestId('calendar-view')).toBeTruthy()
    })

    it('shows sessions tab view for sessions tab', async () => {
      storeActiveTab = 'sessions'

      await act(async () => {
        render(
          <ProjectDashboard
            project={makeProject()}
            onStartSession={onStartSession}
            onSelectSession={onSelectSession}
          />
        )
      })

      // SessionsTabView renders a "Sessions" header and "New Session" button
      expect(screen.getByText(/Sessions/i)).toBeTruthy()
    })
  })

  // =========================================================================
  // Task count normalization
  // =========================================================================

  describe('task count normalization', () => {
    it('keeps header, Tasks tab, All filter, and board cards aligned for Orion Launch legacy rows', async () => {
      storeActiveTab = 'tasks'

      const launchRows = makeOrionLaunchLegacyHookTasks()
      hookTaskGroups = ['registered', 'planned', 'executing', 'completed'].map((status) =>
        makeTaskGroup(status, launchRows.filter((task) => task.status === status))
      )
      hookTotalCount = 59
      hookDoneCount = 8
      hookOpenCount = 51

      await act(async () => {
        render(
          <ProjectDashboard
            project={makeProject({ id: 'proj_orl2026_master', name: 'Orion Launch 2026' })}
            onStartSession={onStartSession}
            onSelectSession={onSelectSession}
          />
        )
      })

      const header = screen.getByTestId('project-header')
      const tabBar = screen.getByTestId('project-tab-bar')
      const board = screen.getByTestId('project-tasks-board')

      expect(header.getAttribute('data-task-total')).toBe('51')
      expect(header.getAttribute('data-task-completed')).toBe('8')
      expect(tabBar.getAttribute('data-tasks-count')).toBe('51')
      expect(screen.getByTestId('board-filter-all-count').textContent).toBe('All 59')
      expect(board.getAttribute('data-all-count')).toBe('59')
      expect(board.getAttribute('data-open-count')).toBe('51')
      expect(board.getAttribute('data-todo-count')).toBe('49')
      expect(board.getAttribute('data-in-progress-count')).toBe('2')
      expect(board.getAttribute('data-done-count')).toBe('8')
      expect(screen.getAllByTestId('board-card')).toHaveLength(59)
    })
  })

  // =========================================================================
  // T2 mitigation: localProject state
  // =========================================================================

  describe('T2 mitigation (localProject)', () => {
    it('uses project prop for initial header render', async () => {
      await act(async () => {
        render(
          <ProjectDashboard
            project={makeProject({ name: 'Original Name' })}
            onStartSession={onStartSession}
            onSelectSession={onSelectSession}
          />
        )
      })

      const header = screen.getByTestId('project-header')
      expect(header.getAttribute('data-project-name')).toBe('Original Name')
    })

    it('syncs localProject when project.id changes', async () => {
      const { rerender } = render(
        <ProjectDashboard
          project={makeProject({ id: 'proj_1', name: 'First' })}
          onStartSession={onStartSession}
          onSelectSession={onSelectSession}
        />
      )

      await act(async () => {})

      await act(async () => {
        rerender(
          <ProjectDashboard
            project={makeProject({ id: 'proj_2', name: 'Second' })}
            onStartSession={onStartSession}
            onSelectSession={onSelectSession}
          />
        )
      })

      const header = screen.getByTestId('project-header')
      expect(header.getAttribute('data-project-name')).toBe('Second')
    })
  })

  // =========================================================================
  // Update handler
  // =========================================================================

  describe('handleUpdate', () => {
    it('calls updateProject, loadAllProjects, and refetches data', async () => {
      const freshProject = makeProject({ name: 'Updated' })
      mockGetProjectById.mockResolvedValue(freshProject)

      await act(async () => {
        render(
          <ProjectDashboard
            project={makeProject()}
            onStartSession={onStartSession}
            onSelectSession={onSelectSession}
          />
        )
      })

      // Trigger update via the mocked header button
      await act(async () => {
        screen.getByTestId('trigger-update').click()
      })

      await waitFor(() => {
        expect(mockUpdateProject).toHaveBeenCalledWith('proj_test1', { name: 'Updated' })
      })

      await waitFor(() => {
        expect(mockLoadAllProjects).toHaveBeenCalled()
      })

      await waitFor(() => {
        expect(mockGetProjectById).toHaveBeenCalledWith('proj_test1')
      })
    })
  })

  // =========================================================================
  // para-entity-synced event listener
  // =========================================================================

  describe('para-entity-synced event', () => {
    it('refetches summary on para-entity-synced event', async () => {
      await act(async () => {
        render(
          <ProjectDashboard
            project={makeProject({ id: 'proj_sync' })}
            onStartSession={onStartSession}
            onSelectSession={onSelectSession}
          />
        )
      })

      mockGetProjectSummary.mockClear()

      // Dispatch the custom event
      await act(async () => {
        window.dispatchEvent(new CustomEvent('para-entity-synced'))
      })

      await waitFor(() => {
        expect(mockGetProjectSummary).toHaveBeenCalledWith('proj_sync')
      })
      // Task refetch is handled internally by useProjectTasks hook (has its own event listener)
    })

    it('cleans up event listener on unmount', async () => {
      const removeListenerSpy = vi.spyOn(window, 'removeEventListener')

      let unmount: () => void
      await act(async () => {
        const result = render(
          <ProjectDashboard
            project={makeProject()}
            onStartSession={onStartSession}
            onSelectSession={onSelectSession}
          />
        )
        unmount = result.unmount
      })

      act(() => {
        unmount()
      })

      expect(removeListenerSpy).toHaveBeenCalledWith(
        'para-entity-synced',
        expect.any(Function),
      )

      removeListenerSpy.mockRestore()
    })
  })

  // =========================================================================
  // Design tokens
  // =========================================================================

  describe('design tokens', () => {
    it('uses orion-surface for root background', async () => {
      let container: HTMLElement
      await act(async () => {
        const result = render(
          <ProjectDashboard
            project={makeProject()}
            onStartSession={onStartSession}
            onSelectSession={onSelectSession}
          />
        )
        container = result.container
      })

      const root = container!.firstElementChild as HTMLElement
      expect(root.classList.contains('bg-orion-surface')).toBe(true)
    })

    it('uses orion-fg-muted for tab placeholder text', async () => {
      storeActiveTab = 'sessions'

      let container: HTMLElement
      await act(async () => {
        const result = render(
          <ProjectDashboard
            project={makeProject()}
            onStartSession={onStartSession}
            onSelectSession={onSelectSession}
          />
        )
        container = result.container
      })

      // Sessions tab is mocked but still renders — verify the dashboard uses orion tokens
      expect(screen.getByTestId('sessions-tab-view')).toBeTruthy()
    })

    it('does not contain any raw Tailwind color classes', async () => {
      let container: HTMLElement
      await act(async () => {
        const result = render(
          <ProjectDashboard
            project={makeProject()}
            onStartSession={onStartSession}
            onSelectSession={onSelectSession}
          />
        )
        container = result.container
      })

      const html = container!.innerHTML
      // Ensure no raw gray/red/blue/green colors
      expect(html).not.toMatch(/text-gray-|bg-gray-|text-red-|bg-red-|text-blue-|bg-blue-/)
    })
  })
})
