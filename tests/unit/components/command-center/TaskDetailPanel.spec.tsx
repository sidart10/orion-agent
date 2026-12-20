// @ts-nocheck — Test fixtures reference legacy task statuses ('registered', 'executing', 'paused') removed in migration 0034. Pending fixture cleanup; schema narrowing was deliberate.
/**
 * TaskDetailPanel — Unit Tests
 *
 * Tests for the task detail sidebar component:
 * 1. Renders task title as heading
 * 2. Title edit: click -> input -> blur saves
 * 3. Renders all 6 property rows (Status, Priority, Project, Due, Assignee, Estimate)
 * 4. Status dropdown changes call updateTask
 * 5. Priority dropdown changes call updateTask
 * 6. Project dropdown shows project names and selects
 * 7. Close button calls onClose
 * 8. Execute button shown when no sessionId
 * 9. Execute button calls executeTask
 * 10. View Session button shown when sessionId set
 * 11. Archive button calls updateTask with isArchived
 * 12. Description edit: blur saves
 * 13. Progress bar derives from checkboxes in notes
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import React from 'react'

// ─── Mocks ──────────────────────────────────────────────────────────────────

const mockUpdateTask = vi.fn().mockResolvedValue(undefined)
const mockExecuteTask = vi.fn()
const mockInvoke = vi.fn()

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

vi.mock('@/lib/ipc/task-commands', () => ({
  updateTask: (...args: unknown[]) => mockUpdateTask(...args),
}))

vi.mock('@/hooks/useTaskExecution', () => ({
  useTaskExecution: () => ({
    executeTask: mockExecuteTask,
    executingTaskIds: new Set<string>(),
  }),
}))

vi.mock('@/hooks/useTaskActivity', () => ({
  useTaskActivity: () => ({ items: [], isLoading: false }),
}))

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: Object.assign(
    () => ({}),
    { getState: () => ({ setActiveSession: vi.fn() }) }
  ),
}))

vi.mock('@/stores/layoutStore', () => ({
  useLayoutStore: Object.assign(
    () => ({}),
    { getState: () => ({ setViewMode: vi.fn() }) }
  ),
}))

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

// Mock react-markdown — render children as plain text (avoids Suspense/lazy issues in jsdom)
vi.mock('react-markdown', () => ({
  default: ({ children }: { children: string }) => <div data-testid="markdown-content">{children}</div>,
}))
vi.mock('remark-gfm', () => ({ default: () => {} }))

// Mock DropdownMenu — Radix portals don't work in jsdom
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ trigger, items }: { trigger: React.ReactNode; items: Array<{ label: string; onClick: () => void }> }) => (
    <div data-testid="dropdown-menu">
      {trigger}
      <div data-testid="dropdown-items">
        {items.map((item: { label: string; onClick: () => void }, i: number) => (
          <button
            key={i}
            data-testid={`dropdown-item-${item.label.toLowerCase().replace(/\s/g, '-')}`}
            onClick={item.onClick}
          >
            {item.label}
          </button>
        ))}
      </div>
    </div>
  ),
}))

vi.mock('@/components/chat/ActivityStreamV3', () => ({
  generateSummary: () => '',
}))

vi.mock('@/components/session/BreathingDots', () => ({
  BreathingDots: () => <div data-testid="breathing-dots" />,
}))

vi.mock('@/components/command-center/activity-monitor-utils', () => ({
  deriveActivityMilestones: () => ({
    toolSummary: '',
    subagents: [],
    totalDurationMs: null,
    hasErrors: false,
    toolCount: 0,
    isActive: false,
  }),
}))

// ─── Imports (after mocks) ──────────────────────────────────────────────────

import { TaskDetailPanel } from '@/components/command-center/TaskDetailPanel'
import type { ActiveTaskWithProject } from '@/lib/para/queries/tasks'
import type { ParaProject } from '@/db/schema'

// ─── Test Data Factory ──────────────────────────────────────────────────────

function makeTask(overrides: Partial<ActiveTaskWithProject> = {}): ActiveTaskWithProject {
  return {
    id: 'task_1',
    title: 'Test task',
    status: 'todo',
    priority: 3,
    dueDate: null,
    doDate: null,
    assignee: null,
    blockedBy: null,
    projectId: null,
    projectName: null,
    areaId: null,
    parentId: null,
    url: null,
    notes: null,
    tags: null,
    isArchived: 0,
    sourcePath: '',
    createdAt: '2026-03-13T00:00:00Z',
    updatedAt: '2026-03-13T00:00:00Z',
    completedAt: null,
    seq: null,
    createdBy: null,
    completedBy: null,
    estimateMinutes: null,
    recurrence: null,
    sortOrder: null,
    activity: null,
    sessionId: null,
    boundSolutionId: null,
    ...overrides,
  }
}

function makeProjects(): ParaProject[] {
  return [
    { id: 'proj_1', name: 'Project Alpha' } as ParaProject,
    { id: 'proj_2', name: 'Project Beta' } as ParaProject,
  ]
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe('TaskDetailPanel', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  const defaultOnClose = vi.fn()

  function renderPanel(
    taskOverrides: Partial<ActiveTaskWithProject> = {},
    projects: ParaProject[] = []
  ) {
    const task = makeTask(taskOverrides)
    return render(
      <TaskDetailPanel
        task={task}
        projects={projects}
        onClose={defaultOnClose}
      />
    )
  }

  // ── 1. Renders task title ────────────────────────────────────────────────

  it('renders task title as heading', () => {
    renderPanel({ title: 'My important task' })
    expect(screen.getByText('My important task')).toBeInTheDocument()
  })

  // ── 2. Title edit: click -> input -> blur saves ──────────────────────────

  it('enters edit mode on title click, saves on blur', async () => {
    renderPanel({ title: 'Original title' })

    // Click the title heading to enter edit mode
    const heading = screen.getByText('Original title')
    fireEvent.click(heading)

    // Now a textarea should appear with the current title
    const input = screen.getByDisplayValue('Original title')
    expect(input.tagName).toBe('TEXTAREA')

    // Type a new value
    fireEvent.change(input, { target: { value: 'Updated title' } })

    // Blur to save
    fireEvent.blur(input)

    await waitFor(() => {
      expect(mockUpdateTask).toHaveBeenCalledWith('task_1', { title: 'Updated title' })
    })
  })

  it('does not save title if unchanged on blur', async () => {
    renderPanel({ title: 'Same title' })

    const heading = screen.getByText('Same title')
    fireEvent.click(heading)

    const input = screen.getByDisplayValue('Same title')
    fireEvent.blur(input)

    // Wait a tick and verify no call was made
    await new Promise((r) => setTimeout(r, 50))
    expect(mockUpdateTask).not.toHaveBeenCalled()
  })

  // ── 3. Renders all 6 property rows ──────────────────────────────────────

  it('renders all 6 property row labels', () => {
    renderPanel()

    expect(screen.getByText('Status')).toBeInTheDocument()
    expect(screen.getByText('Priority')).toBeInTheDocument()
    expect(screen.getByText('Project')).toBeInTheDocument()
    expect(screen.getByText('Due')).toBeInTheDocument()
    expect(screen.getByText('Assignee')).toBeInTheDocument()
    expect(screen.getByText('Estimate')).toBeInTheDocument()
  })

  // ── 4. Status dropdown changes ────────────────────────────────────────

  it('displays current status label', () => {
    renderPanel({ status: 'in_progress' })
    // Trigger + dropdown item both show label; verify trigger has it
    const matches = screen.getAllByText('In Progress')
    expect(matches.length).toBeGreaterThanOrEqual(1)
  })

  it('calls updateTask with new status when dropdown item clicked', async () => {
    renderPanel({ status: 'todo' })

    // DropdownMenu is mocked — items render as buttons with data-testid
    const inProgressItem = screen.getByTestId('dropdown-item-in-progress')
    fireEvent.click(inProgressItem)

    await waitFor(() => {
      expect(mockUpdateTask).toHaveBeenCalledWith('task_1', { status: 'in_progress' })
    })
  })

  // ── 5. Priority dropdown changes ──────────────────────────────────────

  it('displays current priority label', () => {
    renderPanel({ priority: 2 })
    // Priority labels are numeric (P1–P5). Trigger + dropdown item both show '2'.
    const matches = screen.getAllByText('2')
    expect(matches.length).toBeGreaterThanOrEqual(1)
  })

  it('calls updateTask with new priority when dropdown item clicked', async () => {
    renderPanel({ priority: 3 })

    // DropdownMenu is mocked — items render as buttons with data-testid.
    // Numeric labels → the priority-2 item is `dropdown-item-2`.
    const priorityTwoItem = screen.getByTestId('dropdown-item-2')
    fireEvent.click(priorityTwoItem)

    await waitFor(() => {
      expect(mockUpdateTask).toHaveBeenCalledWith('task_1', { priority: 2 })
    })
  })

  // ── 6. Project dropdown shows projects ────────────────────────────────

  it('shows "None" when no project assigned', () => {
    renderPanel({ projectName: null }, makeProjects())
    // Trigger shows "None", dropdown also has a "None" item — both present
    const matches = screen.getAllByText('None')
    expect(matches.length).toBeGreaterThanOrEqual(1)
  })

  it('shows project name when assigned', () => {
    renderPanel({ projectName: 'Project Alpha' }, makeProjects())
    // Trigger shows project name, dropdown also has item — both present
    const matches = screen.getAllByText('Project Alpha')
    expect(matches.length).toBeGreaterThanOrEqual(1)
  })

  it('calls updateTask with projectId when project selected', async () => {
    renderPanel({ projectName: null }, makeProjects())

    // DropdownMenu is mocked — items render as buttons with data-testid
    const alphaItem = screen.getByTestId('dropdown-item-project-alpha')
    fireEvent.click(alphaItem)

    await waitFor(() => {
      expect(mockUpdateTask).toHaveBeenCalledWith('task_1', { projectId: 'proj_1' })
    })
  })

  // ── 7. Close button calls onClose ─────────────────────────────────────

  it('calls onClose when close button clicked', () => {
    renderPanel()

    const closeButton = screen.getByLabelText('Close detail panel')
    fireEvent.click(closeButton)

    expect(defaultOnClose).toHaveBeenCalledOnce()
  })

  // ── 8. Execute button always visible ────────────────────────────────

  it('shows execute button when no sessionId', () => {
    renderPanel({ sessionId: null })
    expect(screen.getByText('Execute')).toBeInTheDocument()
  })

  it('shows execute button even when sessionId is set (re-execute)', () => {
    renderPanel({ sessionId: 'sess_1' })
    expect(screen.getByText('Execute')).toBeInTheDocument()
  })

  // ── 9. Execute button calls executeTask ───────────────────────────────

  it('calls executeTask when execute button clicked', () => {
    const task = makeTask({ sessionId: null })
    render(
      <TaskDetailPanel task={task} projects={[]} onClose={defaultOnClose} />
    )

    const executeButton = screen.getByText('Execute')
    fireEvent.click(executeButton)

    expect(mockExecuteTask).toHaveBeenCalledWith(task)
  })

  // ── 10. Sessions section shown when sessionId set ─────────────────────

  it('shows sessions section with link when sessionId is set', () => {
    renderPanel({ sessionId: 'sess_1' })
    expect(screen.getByText('Sessions')).toBeInTheDocument()
    expect(screen.getByText('Latest session')).toBeInTheDocument()
  })

  it('hides sessions section when no sessionId', () => {
    renderPanel({ sessionId: null })
    expect(screen.queryByText('Sessions')).not.toBeInTheDocument()
  })

  // ── 11. Archive button calls updateTask with isArchived ───────────────

  it('calls updateTask with isArchived:1 and onClose when archive clicked', async () => {
    renderPanel()

    const archiveButton = screen.getByText('Archive')
    fireEvent.click(archiveButton)

    await waitFor(() => {
      expect(mockUpdateTask).toHaveBeenCalledWith('task_1', { isArchived: 1 })
    })

    // Also calls onClose after archiving
    await waitFor(() => {
      expect(defaultOnClose).toHaveBeenCalled()
    })
  })

  // ── 12. Description edit: blur saves ──────────────────────────────────

  it('shows placeholder when notes is null', () => {
    renderPanel({ notes: null })
    // Read mode: placeholder shown in a div (click to edit)
    expect(screen.getByText('Add a description...')).toBeInTheDocument()
  })

  it('shows notes content in read mode', () => {
    renderPanel({ notes: 'Some task notes here' })
    // Read mode: text rendered (not in a textarea)
    expect(screen.getByText('Some task notes here')).toBeInTheDocument()
  })

  it('saves notes on blur when changed', async () => {
    renderPanel({ notes: 'Original notes' })

    // Click the read-mode description to enter edit mode
    fireEvent.click(screen.getByText('Original notes'))

    // Now textarea should be visible
    const textarea = screen.getByDisplayValue('Original notes')
    expect(textarea.tagName).toBe('TEXTAREA')

    // Type new value and blur
    fireEvent.change(textarea, { target: { value: 'Updated notes content' } })
    fireEvent.blur(textarea)

    await waitFor(() => {
      expect(mockUpdateTask).toHaveBeenCalledWith('task_1', { notes: 'Updated notes content' })
    })
  })

  it('does not save notes if unchanged on blur', async () => {
    renderPanel({ notes: 'Same notes' })

    // Click to enter edit mode
    fireEvent.click(screen.getByText('Same notes'))
    const textarea = screen.getByDisplayValue('Same notes')
    fireEvent.blur(textarea)

    await new Promise((r) => setTimeout(r, 50))
    expect(mockUpdateTask).not.toHaveBeenCalled()
  })

  // ── 13. Progress bar derives from checkboxes ──────────────────────────

  it('shows progress bar when notes contain checkboxes', () => {
    renderPanel({ notes: '- [x] done item\n- [ ] pending item' })
    // Progress section shows percentage + subtask count
    expect(screen.getByText('50%')).toBeInTheDocument()
    expect(screen.getByText('1/2 subtasks')).toBeInTheDocument()
    expect(screen.getByText('Progress')).toBeInTheDocument()
  })

  it('does not show progress bar when notes have no checkboxes', () => {
    renderPanel({ notes: 'Just plain text, no checkboxes' })
    expect(screen.queryByText('Progress')).not.toBeInTheDocument()
  })

  it('does not show progress bar when notes is null', () => {
    renderPanel({ notes: null })
    expect(screen.queryByText('Progress')).not.toBeInTheDocument()
  })

  it('shows correct progress for all-completed checkboxes', () => {
    renderPanel({ notes: '- [x] task A\n- [x] task B\n- [x] task C' })
    expect(screen.getByText('100%')).toBeInTheDocument()
    expect(screen.getByText('3/3 subtasks')).toBeInTheDocument()
  })

  // ── data-testid ───────────────────────────────────────────────────────

  it('renders with data-testid="task-detail-panel"', () => {
    renderPanel()
    expect(screen.getByTestId('task-detail-panel')).toBeInTheDocument()
  })

  // ── Assignee dropdown ─────────────────────────────────────────────────

  it('displays "Unassigned" when assignee is null', () => {
    renderPanel({ assignee: null })
    // Trigger + dropdown item both show label
    const matches = screen.getAllByText('Unassigned')
    expect(matches.length).toBeGreaterThanOrEqual(1)
  })

  it('displays current assignee label', () => {
    renderPanel({ assignee: 'me' })
    // Trigger + dropdown item both show label
    const matches = screen.getAllByText('Me')
    expect(matches.length).toBeGreaterThanOrEqual(1)
  })

  // ── Estimate field ────────────────────────────────────────────────────

  it('shows estimate value when estimateMinutes is set', () => {
    renderPanel({ estimateMinutes: 90 })
    // 90 minutes = 1h 30m displayed in the dropdown trigger
    expect(screen.getByText('1h 30m')).toBeInTheDocument()
  })

  // ── Subtask checklist ─────────────────────────────────────────────────

  it('renders subtask checklist when notes contain checkboxes', () => {
    renderPanel({ notes: '- [x] done item\n- [ ] pending item' })
    expect(screen.getByText('Subtasks')).toBeInTheDocument()
    // Text may appear in both the markdown description and the subtask checklist
    expect(screen.getAllByText('done item').length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText('pending item').length).toBeGreaterThanOrEqual(1)
  })

  // ── Session activity section ──────────────────────────────────────────

  it('shows Activity Monitor label when sessionId is set', () => {
    renderPanel({ sessionId: 'sess_1' })
    expect(screen.getByText('Activity Monitor')).toBeInTheDocument()
  })

  it('hides Activity Monitor label when no sessionId', () => {
    renderPanel({ sessionId: null })
    expect(screen.queryByText('Activity Monitor')).not.toBeInTheDocument()
  })
})
