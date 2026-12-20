/**
 * CalendarWeekView — 7-column week.
 *
 * Hairline-bordered columns (structural grid). Column head = DOW + day number
 * (today: gold circle + tinted head). Tasks render as proper mini cards
 * (surface + shadow, title + "T-{seq} · assignee" meta) — the week has room
 * for real cards, unlike the month's one-line chips. The project deadline
 * renders as a gold card.
 */

'use client'

import { useMemo } from 'react'
import { cn } from '@/lib/utils'
import { getWeekDays, groupTasksByDate } from '@/lib/calendar-utils'
import type { ActiveTaskWithProject } from '@/lib/para/queries/tasks'
import { isOrionAssignee } from '@/lib/para/assignee-menu'
import { ChipStatusDot } from './CalendarMonthView'

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface CalendarWeekViewProps {
  tasks: ActiveTaskWithProject[]
  weekStart: Date // Monday of the visible week
  onSelectTask: (task: ActiveTaskWithProject) => void
  projectDeadline?: string | null
  showProjectName?: boolean
  /** Jump to the List view (the unscheduled-tasks footer link). */
  onShowList?: () => void
}

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

/** "T-42 · Orion" / "T-29 · research-analyst" / "you" meta line. */
function taskMeta(task: ActiveTaskWithProject): string {
  const tid = typeof task.seq === 'number' ? `T-${task.seq}` : task.identifier
  const who = isOrionAssignee(task)
    ? 'Orion'
    : task.assigneeType === 'agent' && task.assignee
      ? task.assignee
      : task.assigneeType === 'user' || task.assignee === 'user' || task.assignee === 'me'
        ? 'you'
        : task.assignee || null
  return [tid, who].filter(Boolean).join(' · ')
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function CalendarWeekView({
  tasks,
  weekStart,
  onSelectTask,
  projectDeadline,
  showProjectName,
  onShowList,
}: CalendarWeekViewProps) {
  const days = useMemo(() => getWeekDays(weekStart), [weekStart])
  const taskMap = useMemo(() => groupTasksByDate(tasks), [tasks])

  const unscheduledCount = useMemo(
    () => tasks.filter(t => !t.dueDate).length,
    [tasks],
  )

  return (
    <div>
      <div className="grid grid-cols-7 border border-orion-border-muted">
        {days.map((day, idx) => {
          const dayTasks = taskMap.get(day.dateStr) || []

          return (
            <div
              key={day.dateStr}
              data-testid="week-column"
              className="flex min-h-[360px] min-w-0 flex-col border-r border-orion-border-muted last:border-r-0"
            >
              {/* Column header */}
              <div
                className={cn(
                  'flex items-baseline gap-2 border-b border-orion-border-muted px-3 pb-2.5 pt-3',
                  day.isToday && 'bg-orion-gold/[0.04]',
                )}
              >
                <span
                  className={cn(
                    'text-[10px] font-semibold uppercase tracking-[0.1em]',
                    day.isToday ? 'text-orion-gold' : 'text-orion-fg-faint',
                  )}
                >
                  {DAY_NAMES[idx]}
                </span>
                {day.isToday ? (
                  <span className="rounded-dot flex h-6 w-6 items-center justify-center self-center bg-orion-gold text-[13px] font-semibold text-[#1A1A1A]">
                    {day.date.getDate()}
                  </span>
                ) : (
                  <span className="text-[15px] font-medium text-orion-fg-muted">
                    {day.date.getDate()}
                  </span>
                )}
              </div>

              {/* Column body — mini cards */}
              <div className="flex flex-1 flex-col gap-[7px] p-2">
                {projectDeadline === day.dateStr && (
                  <div
                    data-testid="deadline-marker"
                    className="rounded-card bg-orion-gold/12 px-[11px] py-[9px]"
                  >
                    <div className="text-[12px] font-medium leading-[1.4] text-orion-gold">Deadline</div>
                  </div>
                )}
                {dayTasks.map(task => (
                  <div
                    key={task.id}
                    data-testid="task-chip"
                    className={cn(
                      'rounded-card cursor-pointer border border-orion-border-subtle bg-orion-surface px-[11px] py-[9px] shadow-card transition-colors hover:border-orion-border-strong',
                      task.status === 'done' && 'opacity-55',
                    )}
                    onClick={() => onSelectTask(task)}
                  >
                    <div className="mb-1 text-[12px] font-medium leading-[1.4] text-orion-fg">
                      {task.title}
                    </div>
                    <div className="flex items-center gap-[7px] text-[10.5px] text-orion-fg-subtle">
                      <ChipStatusDot status={task.status} />
                      <span className="truncate tabular-nums">
                        {showProjectName && task.projectName
                          ? `${task.projectName} · ${taskMeta(task)}`
                          : taskMeta(task)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )
        })}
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
