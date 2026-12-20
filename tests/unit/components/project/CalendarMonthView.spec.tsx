// @ts-nocheck — Dormant alongside its source (see WFS-ui-revert-2026-04-23, AGENTS.md (Repo workflow)). Source already has @ts-nocheck.
/**
 * CalendarMonthView Component Tests
 *
 * Tests for the month grid with task chips:
 * - 7 column headers (Mon-Sun)
 * - 6 rows of day cells
 * - Today cell gold square marker
 * - Task chip on correct date
 * - Done task chip opacity
 * - "+N more" overflow for >3 tasks per cell
 * - Chip click calls onSelectTask
 * - Previous/next month days muted text
 * - Priority border colors on chips
 * - Project deadline diamond marker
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

import { CalendarMonthView } from '@/components/project/CalendarMonthView'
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
    dueDate: '2026-03-15',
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

const defaultProps = {
  tasks: [] as ActiveTaskWithProject[],
  year: 2026,
  month: 2, // March (0-indexed)
  onSelectTask: vi.fn(),
  onDayClick: vi.fn(),
  projectDeadline: null as string | null,
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('CalendarMonthView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders 7 day-of-week column headers (Mon-Sun)', () => {
    render(<CalendarMonthView {...defaultProps} />)
    const headers = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
    for (const header of headers) {
      expect(screen.getByText(header)).toBeInTheDocument()
    }
  })

  it('renders exactly 42 day cells (6 rows x 7 columns)', () => {
    const { container } = render(<CalendarMonthView {...defaultProps} />)
    const dayCells = container.querySelectorAll('[data-testid^="day-cell-"]')
    expect(dayCells).toHaveLength(42)
  })

  it('renders task chip on correct date cell', () => {
    const task = makeTask({ dueDate: '2026-03-15' })
    render(<CalendarMonthView {...defaultProps} tasks={[task]} />)
    // The task chip should be in the cell for March 15
    const cell = screen.getByTestId('day-cell-2026-03-15')
    expect(within(cell).getByText('Test task')).toBeInTheDocument()
  })

  it('done task chip is faded with a line-through title', () => {
    const task = makeTask({
      dueDate: '2026-03-15',
      status: 'done',
      title: 'Completed task',
      completedAt: '2026-03-14T00:00:00Z',
    })
    render(<CalendarMonthView {...defaultProps} tasks={[task]} />)
    const chip = screen.getByText('Completed task').closest('[data-testid="task-chip"]')
    expect(chip).toBeTruthy()
    expect(chip!.className).toContain('opacity-55')
    // line-through sits on the title span (the chip itself stays unstruck)
    expect(screen.getByText('Completed task').className).toContain('line-through')
  })

  it('shows "+N more" when more than 3 tasks on a single day', () => {
    const tasks = [
      makeTask({ id: 't1', title: 'Task 1', dueDate: '2026-03-15' }),
      makeTask({ id: 't2', title: 'Task 2', dueDate: '2026-03-15' }),
      makeTask({ id: 't3', title: 'Task 3', dueDate: '2026-03-15' }),
      makeTask({ id: 't4', title: 'Task 4', dueDate: '2026-03-15' }),
      makeTask({ id: 't5', title: 'Task 5', dueDate: '2026-03-15' }),
    ]
    render(<CalendarMonthView {...defaultProps} tasks={tasks} />)
    const cell = screen.getByTestId('day-cell-2026-03-15')
    expect(within(cell).getByText('+2 more')).toBeInTheDocument()
    // Only 3 task titles visible
    expect(within(cell).getByText('Task 1')).toBeInTheDocument()
    expect(within(cell).getByText('Task 2')).toBeInTheDocument()
    expect(within(cell).getByText('Task 3')).toBeInTheDocument()
    expect(within(cell).queryByText('Task 4')).not.toBeInTheDocument()
    expect(within(cell).queryByText('Task 5')).not.toBeInTheDocument()
  })

  it('calls onSelectTask when a task chip is clicked', () => {
    const task = makeTask({ dueDate: '2026-03-15' })
    const onSelectTask = vi.fn()
    render(<CalendarMonthView {...defaultProps} tasks={[task]} onSelectTask={onSelectTask} />)
    fireEvent.click(screen.getByText('Test task'))
    expect(onSelectTask).toHaveBeenCalledWith(task)
  })

  it('previous month days have muted text styling', () => {
    // March 2026 starts on Sunday. In a Monday-first grid, days before March 1
    // are February days. They should have subtle text.
    render(<CalendarMonthView {...defaultProps} />)
    // Feb 23 (Monday) should be in the grid as the first cell
    const feb23Cell = screen.getByTestId('day-cell-2026-02-23')
    const dayNumber = within(feb23Cell).getByTestId('day-number')
    expect(dayNumber.className).toContain('text-orion-fg-faint')
  })

  it('current month days have standard text styling', () => {
    render(<CalendarMonthView {...defaultProps} />)
    const mar15Cell = screen.getByTestId('day-cell-2026-03-15')
    const dayNumber = within(mar15Cell).getByTestId('day-number')
    expect(dayNumber.className).toContain('text-orion-fg-subtle')
  })

  // v3: status/priority shows as the chip's leading dot, not a left-border strip.
  it('doing task chip has a gold status dot', () => {
    const task = makeTask({
      dueDate: '2026-03-15',
      status: 'in_progress',
      title: 'In progress task',
    })
    render(<CalendarMonthView {...defaultProps} tasks={[task]} />)
    const chip = screen.getByText('In progress task').closest('[data-testid="task-chip"]')
    expect(chip!.querySelector('span')?.className).toContain('bg-orion-gold')
  })

  it('blocked task chip has an error-outlined status dot', () => {
    const task = makeTask({
      dueDate: '2026-03-15',
      status: 'blocked',
      title: 'Blocked task',
    })
    render(<CalendarMonthView {...defaultProps} tasks={[task]} />)
    const chip = screen.getByText('Blocked task').closest('[data-testid="task-chip"]')
    expect(within(chip! as HTMLElement).getByTestId('chip-dot').className).toContain('border-orion-error')
  })

  it('todo task chip has an open-ring status dot (chips signal status, not priority)', () => {
    const task = makeTask({
      dueDate: '2026-03-15',
      status: 'todo',
      priority: 1,
      title: 'Urgent task',
    })
    render(<CalendarMonthView {...defaultProps} tasks={[task]} />)
    const chip = screen.getByText('Urgent task').closest('[data-testid="task-chip"]')
    expect(within(chip! as HTMLElement).getByTestId('chip-dot').className).toContain('border-orion-fg-muted')
  })

  it('shows the gold deadline chip on the deadline day', () => {
    render(
      <CalendarMonthView {...defaultProps} projectDeadline="2026-03-20" />
    )
    const cell = screen.getByTestId('day-cell-2026-03-20')
    const marker = within(cell).getByTestId('deadline-marker')
    expect(marker).toBeInTheDocument()
    expect(marker.className).toContain('text-orion-gold')
    expect(within(cell).getByText('Deadline')).toBeInTheDocument()
  })

  it('shows unscheduled tasks footer when tasks lack due dates', () => {
    const tasks = [
      makeTask({ id: 't1', dueDate: null }),
      makeTask({ id: 't2', dueDate: null }),
      makeTask({ id: 't3', dueDate: '2026-03-15' }),
    ]
    render(<CalendarMonthView {...defaultProps} tasks={tasks} />)
    expect(screen.getByText(/2 tasks without dates/)).toBeInTheDocument()
  })

  it('does not show unscheduled footer when all tasks have due dates', () => {
    const tasks = [
      makeTask({ id: 't1', dueDate: '2026-03-15' }),
    ]
    render(<CalendarMonthView {...defaultProps} tasks={tasks} />)
    expect(screen.queryByText(/tasks without dates/)).not.toBeInTheDocument()
  })

  it('calls onDayClick when empty area of a day cell is clicked', () => {
    const onDayClick = vi.fn()
    render(<CalendarMonthView {...defaultProps} onDayClick={onDayClick} />)
    const cell = screen.getByTestId('day-cell-2026-03-15')
    fireEvent.click(cell)
    expect(onDayClick).toHaveBeenCalledWith(expect.any(Date))
    // Verify it's March 15
    const calledDate: Date = onDayClick.mock.calls[0][0]
    expect(calledDate.getDate()).toBe(15)
    expect(calledDate.getMonth()).toBe(2) // March
    expect(calledDate.getFullYear()).toBe(2026)
  })

  it('does not use raw Tailwind color classes', () => {
    const task = makeTask({ dueDate: '2026-03-15' })
    const { container } = render(<CalendarMonthView {...defaultProps} tasks={[task]} />)
    const html = container.innerHTML
    expect(html).not.toMatch(/text-gray-\d/)
    expect(html).not.toMatch(/bg-gray-\d/)
    expect(html).not.toMatch(/text-blue-\d/)
    expect(html).not.toMatch(/bg-blue-\d/)
    expect(html).not.toMatch(/text-red-\d/)
    expect(html).not.toMatch(/bg-red-\d/)
  })
})
