/**
 * CalendarView — calendar container with month/week toggle and date navigation.
 *
 * Toolbar: ‹ June 2026 › (Inter — Cardo is H1+brand only) · ghost "Today" ·
 * Month/Week segmented control right-aligned. Renders CalendarMonthView or
 * CalendarWeekView below.
 */

'use client'

import { useState, useCallback } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  formatMonthYear,
  formatWeekRange,
  shiftMonth,
  shiftWeek,
  getWeekStart,
} from '@/lib/calendar-utils'
import { CalendarMonthView } from './CalendarMonthView'
import { CalendarWeekView } from './CalendarWeekView'
import type { ActiveTaskWithProject } from '@/lib/para/queries/tasks'

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface CalendarViewProps {
  tasks: ActiveTaskWithProject[]
  onSelectTask: (task: ActiveTaskWithProject) => void
  projectDeadline?: string | null
  showProjectName?: boolean
  /** Jump to the List view (unscheduled-tasks footer link in the sub-views). */
  onShowList?: () => void
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

type CalendarMode = 'week' | 'month'

export function CalendarView({
  tasks,
  onSelectTask,
  projectDeadline,
  showProjectName,
  onShowList,
}: CalendarViewProps) {
  const [calendarMode, setCalendarMode] = useState<CalendarMode>('month')
  const [currentDate, setCurrentDate] = useState(() => new Date())

  // ---------------------------------------------------------------------------
  // Navigation handlers
  // ---------------------------------------------------------------------------

  const handlePrev = useCallback(() => {
    if (calendarMode === 'month') {
      const { year, month } = shiftMonth(
        currentDate.getFullYear(),
        currentDate.getMonth(),
        -1,
      )
      setCurrentDate(new Date(year, month, 1))
    } else {
      setCurrentDate(shiftWeek(currentDate, -1))
    }
  }, [calendarMode, currentDate])

  const handleNext = useCallback(() => {
    if (calendarMode === 'month') {
      const { year, month } = shiftMonth(
        currentDate.getFullYear(),
        currentDate.getMonth(),
        1,
      )
      setCurrentDate(new Date(year, month, 1))
    } else {
      setCurrentDate(shiftWeek(currentDate, 1))
    }
  }, [calendarMode, currentDate])

  const handleToday = useCallback(() => {
    setCurrentDate(new Date())
  }, [])

  // ---------------------------------------------------------------------------
  // Period label
  // ---------------------------------------------------------------------------

  const periodLabel =
    calendarMode === 'month'
      ? formatMonthYear(currentDate.getFullYear(), currentDate.getMonth())
      : formatWeekRange(getWeekStart(currentDate))

  // ---------------------------------------------------------------------------
  // Day click handler (month view -> navigate to week)
  // ---------------------------------------------------------------------------

  const handleDayClick = useCallback((date: Date) => {
    setCurrentDate(date)
    setCalendarMode('week')
  }, [])

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  return (
    <div>
      {/* Toolbar */}
      <div className="mb-5 flex items-center gap-3.5">
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="Previous period"
            onClick={handlePrev}
            className="rounded-5 flex h-[26px] w-[26px] items-center justify-center text-orion-fg-subtle transition-colors hover:bg-orion-bg-secondary hover:text-orion-fg"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>

          <span className="min-w-[140px] text-center text-[14px] font-medium text-orion-fg">
            {periodLabel}
          </span>

          <button
            type="button"
            aria-label="Next period"
            onClick={handleNext}
            className="rounded-5 flex h-[26px] w-[26px] items-center justify-center text-orion-fg-subtle transition-colors hover:bg-orion-bg-secondary hover:text-orion-fg"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>

        <button
          type="button"
          onClick={handleToday}
          className="rounded-6 border border-orion-border px-3 py-[5px] text-[11.5px] text-orion-fg-muted transition-colors hover:border-orion-border-strong hover:text-orion-fg"
        >
          Today
        </button>

        {/* Mode toggle — segmented control, right-aligned */}
        <div
          className="rounded-6 ml-auto inline-flex items-center gap-0.5 bg-orion-bg-tertiary p-0.5"
          role="group"
          aria-label="Calendar view mode"
        >
          {(['month', 'week'] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={calendarMode === m}
              onClick={() => setCalendarMode(m)}
              className={cn(
                'rounded-5 px-3.5 py-1 text-[11.5px] font-medium capitalize transition-colors',
                calendarMode === m
                  ? 'bg-orion-bg-secondary text-orion-fg'
                  : 'text-orion-fg-muted hover:text-orion-fg',
              )}
            >
              {m}
            </button>
          ))}
        </div>
      </div>

      {/* Calendar content */}
      {calendarMode === 'month' ? (
        <CalendarMonthView
          tasks={tasks}
          year={currentDate.getFullYear()}
          month={currentDate.getMonth()}
          onSelectTask={onSelectTask}
          onDayClick={handleDayClick}
          projectDeadline={projectDeadline}
          showProjectName={showProjectName}
          onShowList={onShowList}
        />
      ) : (
        <CalendarWeekView
          tasks={tasks}
          weekStart={getWeekStart(currentDate)}
          onSelectTask={onSelectTask}
          projectDeadline={projectDeadline}
          showProjectName={showProjectName}
          onShowList={onShowList}
        />
      )}
    </div>
  )
}
