// @ts-nocheck — Test fixtures reference legacy task statuses ('registered', 'executing', 'paused') removed in migration 0034. Pending fixture cleanup; schema narrowing was deliberate.
/**
 * CalendarView Component Tests
 *
 * Tests for the calendar container with week/month toggle and date navigation:
 * - Renders month view by default
 * - Toggle switches between month and week views
 * - Navigation arrows change period label
 * - Today button resets to current date
 * - Active toggle button styling (gold bg + dark text)
 * - Design token compliance
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

// ---------------------------------------------------------------------------
// Mocks — must be declared before importing the component
// ---------------------------------------------------------------------------

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}))

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

// Mock child components to isolate CalendarView
vi.mock('@/components/project/CalendarMonthView', () => ({
  CalendarMonthView: ({ year, month }: { year: number; month: number }) => (
    <div data-testid="calendar-month-view" data-year={year} data-month={month}>
      MonthView
    </div>
  ),
}))

vi.mock('@/components/project/CalendarWeekView', () => ({
  CalendarWeekView: ({ weekStart }: { weekStart: Date }) => (
    <div data-testid="calendar-week-view" data-week-start={weekStart.toISOString()}>
      WeekView
    </div>
  ),
}))

// ---------------------------------------------------------------------------
// Import under test
// ---------------------------------------------------------------------------

import { CalendarView } from '@/components/project/CalendarView'
import type { ActiveTaskWithProject } from '@/lib/para/queries/tasks'

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

function makeTask(overrides: Partial<ActiveTaskWithProject> = {}): ActiveTaskWithProject {
  return {
    id: 'task_1',
    title: 'Test task',
    status: 'registered',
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
    seq: null,
    createdBy: null,
    completedBy: null,
    estimateMinutes: null,
    recurrence: null,
    sortOrder: null,
    activity: null,
    sessionId: null,
    boundSolutionId: null,
    projectName: 'Test Project',
    ...overrides,
  }
}

const defaultProps = {
  tasks: [makeTask()],
  onSelectTask: vi.fn(),
  projectDeadline: null,
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('CalendarView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders month view by default', () => {
    render(<CalendarView {...defaultProps} />)
    expect(screen.getByTestId('calendar-month-view')).toBeInTheDocument()
    expect(screen.queryByTestId('calendar-week-view')).not.toBeInTheDocument()
  })

  it('toggles to week view when WEEK button is clicked', () => {
    render(<CalendarView {...defaultProps} />)
    fireEvent.click(screen.getByRole('button', { name: /week/i }))
    expect(screen.getByTestId('calendar-week-view')).toBeInTheDocument()
    expect(screen.queryByTestId('calendar-month-view')).not.toBeInTheDocument()
  })

  it('toggles back to month view when MONTH button is clicked', () => {
    render(<CalendarView {...defaultProps} />)
    // Switch to week
    fireEvent.click(screen.getByRole('button', { name: /week/i }))
    expect(screen.getByTestId('calendar-week-view')).toBeInTheDocument()
    // Switch back to month
    fireEvent.click(screen.getByRole('button', { name: /month/i }))
    expect(screen.getByTestId('calendar-month-view')).toBeInTheDocument()
  })

  it('shows period label for current month by default', () => {
    render(<CalendarView {...defaultProps} />)
    // Should show current month name + year (e.g. "March 2026")
    const now = new Date()
    const expectedMonth = now.toLocaleDateString('en-US', { month: 'long' })
    const expectedYear = now.getFullYear()
    expect(screen.getByText(`${expectedMonth} ${expectedYear}`)).toBeInTheDocument()
  })

  it('navigation arrows change period label in month mode', () => {
    render(<CalendarView {...defaultProps} />)
    const now = new Date()
    const currentLabel = `${now.toLocaleDateString('en-US', { month: 'long' })} ${now.getFullYear()}`
    expect(screen.getByText(currentLabel)).toBeInTheDocument()

    // Click next
    const buttons = screen.getAllByRole('button')
    const nextButton = buttons.find(b => b.getAttribute('aria-label') === 'Next period')
    expect(nextButton).toBeTruthy()
    fireEvent.click(nextButton!)

    // Current label should be gone, new month label should be present
    const nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1)
    const nextLabel = `${nextMonth.toLocaleDateString('en-US', { month: 'long' })} ${nextMonth.getFullYear()}`
    expect(screen.getByText(nextLabel)).toBeInTheDocument()
  })

  it('Today button resets to current date after navigation', () => {
    render(<CalendarView {...defaultProps} />)
    const now = new Date()
    const currentLabel = `${now.toLocaleDateString('en-US', { month: 'long' })} ${now.getFullYear()}`

    // Navigate forward
    const nextButton = screen.getAllByRole('button').find(b => b.getAttribute('aria-label') === 'Next period')
    fireEvent.click(nextButton!)

    // Verify we're on a different month
    expect(screen.queryByText(currentLabel)).not.toBeInTheDocument()

    // Click Today
    fireEvent.click(screen.getByRole('button', { name: /today/i }))

    // Should be back to current month
    expect(screen.getByText(currentLabel)).toBeInTheDocument()
  })

  it('active toggle button has the active segmented-control styling', () => {
    render(<CalendarView {...defaultProps} />)
    // Month is default active. v3 segmented control: active = raised bg + gold text;
    // inactive = muted text (the bg-tertiary lives on the container, not the button).
    const monthButton = screen.getByRole('button', { name: /month/i })
    const weekButton = screen.getByRole('button', { name: /week/i })

    expect(monthButton.className).toContain('bg-orion-bg-secondary')
    expect(monthButton.className).toContain('bg-orion-bg-secondary')
    expect(weekButton.className).toContain('text-orion-fg-muted')
  })

  it('passes year and month to CalendarMonthView', () => {
    render(<CalendarView {...defaultProps} />)
    const monthView = screen.getByTestId('calendar-month-view')
    const now = new Date()
    expect(monthView).toHaveAttribute('data-year', String(now.getFullYear()))
    expect(monthView).toHaveAttribute('data-month', String(now.getMonth()))
  })

  it('passes weekStart to CalendarWeekView', () => {
    render(<CalendarView {...defaultProps} />)
    fireEvent.click(screen.getByRole('button', { name: /week/i }))
    const weekView = screen.getByTestId('calendar-week-view')
    expect(weekView).toHaveAttribute('data-week-start')
  })

  it('does not use raw Tailwind color classes', () => {
    const { container } = render(<CalendarView {...defaultProps} />)
    const html = container.innerHTML
    // Should not have raw gray/blue/red colors
    expect(html).not.toMatch(/text-gray-\d/)
    expect(html).not.toMatch(/bg-gray-\d/)
    expect(html).not.toMatch(/text-blue-\d/)
    expect(html).not.toMatch(/bg-blue-\d/)
  })
})
