/**
 * CalendarMonthView — full-pane month grid.
 *
 * Airy 7-column grid with hairline cell borders (structural containment — a
 * calendar IS a grid; not decorative dividers). Cells breathe: 128px min,
 * generous padding. Today = gold day-number badge + faint gold cell tint +
 * "TODAY" flag. Chips are quiet 26px fills showing the TITLE first (no T-id —
 * noise at chip width; the id lives in the detail panel). The project
 * deadline renders as a gold chip. Out-month days are faint.
 *
 * Footer: "N tasks without dates — see them in the list →" (real count).
 */

'use client'

import { useMemo } from 'react'
import { cn } from '@/lib/utils'
import { getMonthGrid, groupTasksByDate } from '@/lib/calendar-utils'
import type { CalendarDay } from '@/lib/calendar-utils'
import type { ActiveTaskWithProject } from '@/lib/para/queries/tasks'

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface CalendarMonthViewProps {
  tasks: ActiveTaskWithProject[]
  year: number
  month: number // 0-indexed (JS Date convention)
  onSelectTask: (task: ActiveTaskWithProject) => void
  onDayClick?: (date: Date) => void
  projectDeadline?: string | null
  showProjectName?: boolean
  /** Jump to the List view (the unscheduled-tasks footer link). */
  onShowList?: () => void
}

// ---------------------------------------------------------------------------
// Status dot — chip-leading status signal
// ---------------------------------------------------------------------------

export function ChipStatusDot({ status }: { status: string }) {
  if (status === 'in_progress') {
    return <span data-testid="chip-dot" className="rounded-dot h-[5px] w-[5px] shrink-0 animate-pulse bg-orion-gold" />
  }
  if (status === 'blocked') {
    return <span data-testid="chip-dot" className="rounded-dot h-1.5 w-1.5 shrink-0 border-[1.5px] border-orion-error/70" />
  }
  if (status === 'done') {
    return <span data-testid="chip-dot" className="rounded-dot h-[5px] w-[5px] shrink-0 bg-orion-fg-muted" />
  }
  // todo / queued — open ring
  return <span data-testid="chip-dot" className="rounded-dot h-1.5 w-1.5 shrink-0 border border-orion-fg-muted" />
}

const DAY_HEADERS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

const MAX_CHIPS = 3

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function CalendarMonthView({
  tasks,
  year,
  month,
  onSelectTask,
  onDayClick,
  projectDeadline,
  showProjectName,
  onShowList,
}: CalendarMonthViewProps) {
  const grid = useMemo(() => getMonthGrid(year, month), [year, month])
  const taskMap = useMemo(() => groupTasksByDate(tasks), [tasks])

  const unscheduledCount = useMemo(
    () => tasks.filter(t => !t.dueDate).length,
    [tasks],
  )

  return (
    <div>
      {/* Hairline month grid (structural containment) */}
      <div className="border-y border-orion-border-muted">
        {/* Day-of-week headers */}
        <div className="grid grid-cols-7">
          {DAY_HEADERS.map(name => (
            <div
              key={name}
              className="px-3 pb-2 pt-2.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-orion-fg-faint"
            >
              {name}
            </div>
          ))}
        </div>

        {/* 6-row grid */}
        {grid.map((week, wi) => (
          <div key={wi} className="grid grid-cols-7 border-t border-orion-border-muted">
            {week.map(day => (
              <DayCell
                key={day.dateStr}
                day={day}
                tasks={taskMap.get(day.dateStr) || []}
                isDeadline={projectDeadline === day.dateStr}
                onSelectTask={onSelectTask}
                onDayClick={onDayClick}
                showProjectName={showProjectName}
              />
            ))}
          </div>
        ))}
      </div>

      {/* Unscheduled tasks footer (E1 mitigation) */}
      {unscheduledCount > 0 && (
        <p className="mt-3 text-[11px] text-orion-fg-subtle">
          {unscheduledCount} {unscheduledCount === 1 ? 'task' : 'tasks'} without dates
          {onShowList && (
            <>
              {' — '}
              <button
                type="button"
                onClick={onShowList}
                className="text-orion-fg-muted transition-colors hover:text-orion-fg"
              >
                see them in the list →
              </button>
            </>
          )}
        </p>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// DayCell sub-component
// ---------------------------------------------------------------------------

function DayCell({
  day,
  tasks,
  isDeadline,
  onSelectTask,
  onDayClick,
  showProjectName,
}: {
  day: CalendarDay
  tasks: ActiveTaskWithProject[]
  isDeadline: boolean
  onSelectTask: (task: ActiveTaskWithProject) => void
  onDayClick?: (date: Date) => void
  showProjectName?: boolean
}) {
  const visibleTasks = tasks.slice(0, MAX_CHIPS)
  const overflowCount = tasks.length - MAX_CHIPS

  return (
    <div
      data-testid={`day-cell-${day.dateStr}`}
      className={cn(
        'flex min-h-[128px] min-w-0 cursor-pointer flex-col gap-[5px] border-r border-orion-border-muted p-2.5 pb-2 transition-colors first:border-l hover:bg-orion-gold/[0.04]',
        day.isToday && 'bg-orion-gold/[0.04]',
      )}
      onClick={() => onDayClick?.(day.date)}
    >
      {/* Day number row */}
      <div className="mb-0.5 flex items-center justify-between">
        {day.isToday ? (
          <span
            data-testid="day-number"
            className="rounded-dot flex h-[22px] w-[22px] items-center justify-center bg-orion-gold text-[12px] font-semibold text-[#1A1A1A]"
          >
            {day.date.getDate()}
          </span>
        ) : (
          <span
            data-testid="day-number"
            className={cn(
              'flex h-[22px] items-center px-0.5 text-[12px] font-medium',
              day.isCurrentMonth ? 'text-orion-fg-subtle' : 'text-orion-fg-faint',
            )}
          >
            {day.date.getDate()}
          </span>
        )}
        {day.isToday && (
          <span className="text-[9.5px] font-semibold uppercase tracking-[0.06em] text-orion-gold">Today</span>
        )}
      </div>

      {/* Deadline chip — the project's own date, gold */}
      {isDeadline && (
        <div
          data-testid="deadline-marker"
          className="rounded-5 flex h-[26px] items-center gap-1.5 bg-orion-gold/12 px-2 text-[11.5px] font-medium text-orion-gold"
        >
          <span className="rounded-dot h-[5px] w-[5px] shrink-0 bg-orion-gold" />
          <span className="truncate">Deadline</span>
        </div>
      )}

      {/* Task chips — title-first, quiet fills */}
      {visibleTasks.map(task => (
        <div
          key={task.id}
          data-testid="task-chip"
          className={cn(
            'rounded-5 flex h-[26px] min-w-0 cursor-pointer items-center gap-1.5 bg-orion-bg-secondary px-2 text-[11.5px] text-orion-fg-muted transition-colors hover:bg-orion-bg-tertiary hover:text-orion-fg',
            task.status === 'done' && 'opacity-55',
          )}
          onClick={(e) => {
            e.stopPropagation()
            onSelectTask(task)
          }}
        >
          <ChipStatusDot status={task.status} />
          {showProjectName && task.projectName && (
            <span className="max-w-[48px] shrink-0 truncate text-2xs text-orion-fg-subtle">
              {task.projectName}
            </span>
          )}
          <span className={cn('truncate', task.status === 'done' && 'line-through')}>{task.title}</span>
        </div>
      ))}
      {overflowCount > 0 && (
        <span className="px-2 text-[10.5px] text-orion-fg-subtle">+{overflowCount} more</span>
      )}
    </div>
  )
}

