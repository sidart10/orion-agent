// @ts-nocheck — Dormant alongside its source (see WFS-ui-revert-2026-04-23, AGENTS.md (Repo workflow)). Source already has @ts-nocheck.
/**
 * CalendarWeekView Component Tests
 *
 * Tests for the 7-column week grid with task chips:
 * - 7 columns with correct day headers
 * - Today column gold square on date number
 * - Task chip shows priority dot + title
 * - Doing task gold left border
 * - Blocked task red left border
 * - Done task opacity-55
 * - Empty day blank (no placeholder text)
 * - Chip click calls onSelectTask
 * - Unscheduled tasks footer
 * - Design token compliance
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}))

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

// ---------------------------------------------------------------------------
// Import under test
// ---------------------------------------------------------------------------

import { CalendarWeekView } from '@/components/project/CalendarWeekView'
import type { ActiveTaskWithProject } from '@/lib/para/queries/tasks'

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

function makeTask(overrides: Partial<ActiveTaskWithProject> = {}): ActiveTaskWithProject {
  return {
    id: 'task_1',
    title: 'Test task',
    status: 'todo',
    priority: 3,
    dueDate: '2026-03-16',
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
    projectName: 'Test Project',
    ...overrides,
  }
}

// Monday March 16, 2026
const weekStart = new Date(2026, 2, 16) // March 16 is a Monday

const defaultProps = {
  tasks: [] as ActiveTaskWithProject[],
  weekStart,
  onSelectTask: vi.fn(),
  projectDeadline: null as string | null,
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('CalendarWeekView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders 7 columns with day name headers', () => {
    render(<CalendarWeekView {...defaultProps} />)
    const dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
    for (const name of dayNames) {
      expect(screen.getByText(name)).toBeInTheDocument()
    }
  })

  it('renders date numbers for the week', () => {
    render(<CalendarWeekView {...defaultProps} />)
    // March 16 (Mon) through March 22 (Sun)
    for (let day = 16; day <= 22; day++) {
      expect(screen.getByText(String(day))).toBeInTheDocument()
    }
  })

  it('renders 7 day columns', () => {
    const { container } = render(<CalendarWeekView {...defaultProps} />)
    const columns = container.querySelectorAll('[data-testid="week-column"]')
    expect(columns).toHaveLength(7)
  })

  it('renders task card with status dot and title', () => {
    const task = makeTask({ dueDate: '2026-03-17', priority: 2 })
    render(<CalendarWeekView {...defaultProps} tasks={[task]} />)
    expect(screen.getByText('Test task')).toBeInTheDocument()
    // Status dot (todo = open ring — cards signal status, not priority)
    const chip = screen.getByText('Test task').closest('[data-testid="task-chip"]')
    expect(chip).toBeTruthy()
    const dot = within(chip! as HTMLElement).getByTestId('chip-dot')
    expect(dot.className).toContain('border-orion-fg-muted')
  })

  // v3: status shows via the chip's leading dot color, not a left-border strip.
  it('doing task has a gold status dot', () => {
    const task = makeTask({
      dueDate: '2026-03-17',
      status: 'in_progress',
      title: 'In progress',
    })
    render(<CalendarWeekView {...defaultProps} tasks={[task]} />)
    const chip = screen.getByText('In progress').closest('[data-testid="task-chip"]')
    const dot = within(chip! as HTMLElement).getByTestId('chip-dot')
    expect(dot.className).toContain('bg-orion-gold')
  })

  it('blocked task has an error status dot', () => {
    const task = makeTask({
      dueDate: '2026-03-17',
      status: 'blocked',
      title: 'Blocked task',
    })
    render(<CalendarWeekView {...defaultProps} tasks={[task]} />)
    const chip = screen.getByText('Blocked task').closest('[data-testid="task-chip"]')
    const dot = within(chip! as HTMLElement).getByTestId('chip-dot')
    expect(dot.className).toContain('border-orion-error')
  })

  it('done task has opacity-55', () => {
    const task = makeTask({
      dueDate: '2026-03-17',
      status: 'done',
      title: 'Done task',
      completedAt: '2026-03-16T00:00:00Z',
    })
    render(<CalendarWeekView {...defaultProps} tasks={[task]} />)
    const chip = screen.getByText('Done task').closest('[data-testid="task-chip"]')
    expect(chip!.className).toContain('opacity-55')
  })

  it('empty day columns have no placeholder text', () => {
    const { container } = render(<CalendarWeekView {...defaultProps} tasks={[]} />)
    // No "No tasks" or similar placeholder
    expect(container.textContent).not.toContain('No tasks')
    expect(container.textContent).not.toContain('Empty')
  })

  it('calls onSelectTask when a task chip is clicked', () => {
    const task = makeTask({ dueDate: '2026-03-17' })
    const onSelectTask = vi.fn()
    render(<CalendarWeekView {...defaultProps} tasks={[task]} onSelectTask={onSelectTask} />)
    fireEvent.click(screen.getByText('Test task'))
    expect(onSelectTask).toHaveBeenCalledWith(task)
  })

  it('shows unscheduled tasks footer when tasks lack due dates', () => {
    const tasks = [
      makeTask({ id: 't1', dueDate: null }),
      makeTask({ id: 't2', dueDate: '2026-03-17' }),
    ]
    render(<CalendarWeekView {...defaultProps} tasks={tasks} />)
    expect(screen.getByText(/1 task without dates/)).toBeInTheDocument()
  })

  it('does not show unscheduled footer when all tasks have due dates', () => {
    const tasks = [makeTask({ dueDate: '2026-03-17' })]
    render(<CalendarWeekView {...defaultProps} tasks={tasks} />)
    expect(screen.queryByText(/tasks? without dates/)).not.toBeInTheDocument()
  })

  it('shows the gold deadline card on the deadline day', () => {
    // March 18 (Wednesday) is in the week of March 16-22
    render(<CalendarWeekView {...defaultProps} projectDeadline="2026-03-18" />)
    const marker = screen.getByTestId('deadline-marker')
    expect(marker).toBeInTheDocument()
    expect(marker.className).toContain('bg-orion-gold/12')
    expect(within(marker).getByText('Deadline')).toBeInTheDocument()
  })

  it('does not show deadline marker when projectDeadline is null', () => {
    render(<CalendarWeekView {...defaultProps} projectDeadline={null} />)
    expect(screen.queryByTestId('deadline-marker')).not.toBeInTheDocument()
  })

  it('does not use raw Tailwind color classes', () => {
    const task = makeTask({ dueDate: '2026-03-17' })
    const { container } = render(<CalendarWeekView {...defaultProps} tasks={[task]} />)
    const html = container.innerHTML
    expect(html).not.toMatch(/text-gray-\d/)
    expect(html).not.toMatch(/bg-gray-\d/)
    expect(html).not.toMatch(/text-blue-\d/)
    expect(html).not.toMatch(/bg-blue-\d/)
    expect(html).not.toMatch(/text-red-\d/)
    expect(html).not.toMatch(/bg-red-\d/)
  })
})
