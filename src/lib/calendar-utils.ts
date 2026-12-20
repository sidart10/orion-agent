/**
 * Calendar Utility Functions
 *
 * Pure, stateless utilities for calendar grid computation.
 * Zero React dependencies. All functions are pure (no side effects).
 */

/** Day object for grid rendering */
export interface CalendarDay {
  date: Date
  dateStr: string        // YYYY-MM-DD
  isCurrentMonth: boolean
  isToday: boolean
  isWeekend: boolean     // Saturday or Sunday
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Format a Date as YYYY-MM-DD using local timezone values */
function toDateStr(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/**
 * YYYY-MM-DD in the USER'S timezone — the single correct way to derive "today"
 * (or stringify any local date). `due_date` / `do_date` are local-intent date
 * strings; comparing them against the UTC date (`toISOString().slice(0, 10)`)
 * misclassifies everything between local evening and midnight UTC. Defined here
 * (pure, no db import) so presentational components can use it; re-exported
 * from `lib/para/queries/tasks` for existing consumers.
 */
export function localDateString(d: Date = new Date()): string {
  return toDateStr(d)
}

/** Get today's YYYY-MM-DD string using local timezone */
function todayStr(): string {
  return toDateStr(new Date())
}

/**
 * Convert JS getDay() (0=Sun, 1=Mon, ..., 6=Sat) to Monday-first index
 * (0=Mon, 1=Tue, ..., 6=Sun)
 */
function mondayIndex(jsDay: number): number {
  return jsDay === 0 ? 6 : jsDay - 1
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Build a 6-week (42-day) grid for a given month, Monday-first.
 *
 * Always produces exactly 6 rows of 7 columns. Cells before the first day
 * of the month are padded with previous-month days; cells after the last day
 * are padded with next-month days.
 *
 * @param year  Full year (e.g. 2026)
 * @param month 0-indexed month (0 = January, 11 = December)
 */
export function getMonthGrid(year: number, month: number): CalendarDay[][] {
  const today = todayStr()

  // Find the first day of the month and its Monday-first column index
  const firstOfMonth = new Date(year, month, 1)
  const startCol = mondayIndex(firstOfMonth.getDay())

  // The grid starts on the Monday of the week containing the 1st
  const gridStart = new Date(year, month, 1 - startCol)

  const grid: CalendarDay[][] = []
  for (let row = 0; row < 6; row++) {
    const week: CalendarDay[] = []
    for (let col = 0; col < 7; col++) {
      const d = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + row * 7 + col)
      const ds = toDateStr(d)
      week.push({
        date: d,
        dateStr: ds,
        isCurrentMonth: d.getMonth() === month && d.getFullYear() === year,
        isToday: ds === today,
        isWeekend: col >= 5, // col 5 = Saturday, col 6 = Sunday
      })
    }
    grid.push(week)
  }

  return grid
}

/**
 * Get 7 days for the week containing `date`, Monday-first.
 */
export function getWeekDays(date: Date): CalendarDay[] {
  const monday = getWeekStart(date)
  const today = todayStr()

  const days: CalendarDay[] = []
  for (let i = 0; i < 7; i++) {
    const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i)
    const ds = toDateStr(d)
    days.push({
      date: d,
      dateStr: ds,
      isCurrentMonth: d.getMonth() === date.getMonth() && d.getFullYear() === date.getFullYear(),
      isToday: ds === today,
      isWeekend: i >= 5, // index 5 = Saturday, 6 = Sunday
    })
  }

  return days
}

/**
 * Group tasks by dueDate into a Map<YYYY-MM-DD, tasks[]>.
 * Tasks with null dueDate are excluded.
 */
export function groupTasksByDate<T extends { dueDate: string | null }>(
  tasks: T[]
): Map<string, T[]> {
  const map = new Map<string, T[]>()
  for (const task of tasks) {
    if (task.dueDate == null) continue
    const existing = map.get(task.dueDate)
    if (existing) {
      existing.push(task)
    } else {
      map.set(task.dueDate, [task])
    }
  }
  return map
}

/**
 * Check if a date is today (local timezone comparison).
 *
 * @param date  The date to check
 * @param today Reference date for "today" (defaults to new Date())
 */
export function isToday(date: Date, today: Date = new Date()): boolean {
  return (
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate()
  )
}

/**
 * Check if two dates are in the same month and year.
 */
export function isSameMonth(date: Date, reference: Date): boolean {
  return (
    date.getFullYear() === reference.getFullYear() &&
    date.getMonth() === reference.getMonth()
  )
}

/**
 * Format a week range string.
 *
 * Same month: "Mar 9 - 15, 2026"
 * Different months, same year: "Mar 30 - Apr 5, 2026"
 * Different years: "Dec 29, 2025 - Jan 4, 2026"
 *
 * Uses en-dash (\u2013) as separator.
 */
export function formatWeekRange(startDate: Date): string {
  const endDate = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + 6)

  const startMonth = startDate.toLocaleDateString('en-US', { month: 'short' })
  const endMonth = endDate.toLocaleDateString('en-US', { month: 'short' })
  const startDay = startDate.getDate()
  const endDay = endDate.getDate()
  const startYear = startDate.getFullYear()
  const endYear = endDate.getFullYear()

  if (startYear !== endYear) {
    // "Dec 29, 2025 - Jan 4, 2026"
    return `${startMonth} ${startDay}, ${startYear} \u2013 ${endMonth} ${endDay}, ${endYear}`
  }
  if (startDate.getMonth() !== endDate.getMonth()) {
    // "Mar 30 - Apr 5, 2026"
    return `${startMonth} ${startDay} \u2013 ${endMonth} ${endDay}, ${endYear}`
  }
  // "Mar 9 - 15, 2026"
  return `${startMonth} ${startDay} \u2013 ${endDay}, ${endYear}`
}

/**
 * Format as "March 2026".
 *
 * @param year  Full year
 * @param month 0-indexed month
 */
export function formatMonthYear(year: number, month: number): string {
  const d = new Date(year, month, 1)
  const monthName = d.toLocaleDateString('en-US', { month: 'long' })
  return `${monthName} ${year}`
}

/**
 * Navigate months: get the year/month after shifting by `delta` months.
 *
 * @param delta Positive = forward, negative = backward
 */
export function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const d = new Date(year, month + delta, 1)
  return { year: d.getFullYear(), month: d.getMonth() }
}

/**
 * Navigate weeks: get the Monday of the week `delta` weeks away.
 *
 * @param date  Any date in the current week
 * @param delta Positive = forward, negative = backward
 */
export function shiftWeek(date: Date, delta: number): Date {
  const monday = getWeekStart(date)
  return new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + delta * 7)
}

/**
 * Get the Monday of the week containing `date`.
 *
 * Uses Monday-first convention: Sunday is treated as the last day of
 * the previous week (goes back 6 days).
 */
export function getWeekStart(date: Date): Date {
  const day = date.getDay() // 0=Sun, 1=Mon, ..., 6=Sat
  const diff = mondayIndex(day) // 0=Mon, ..., 6=Sun
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - diff)
}
