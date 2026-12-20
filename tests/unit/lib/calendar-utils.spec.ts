/**
 * Calendar Utility Functions — Unit Tests
 *
 * Pure function tests with no side effects and no dependency on current date.
 * All assertions use fixed dates to prevent flakiness.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  getMonthGrid,
  getWeekDays,
  groupTasksByDate,
  isToday,
  isSameMonth,
  formatWeekRange,
  formatMonthYear,
  shiftMonth,
  shiftWeek,
  getWeekStart,
  type CalendarDay,
} from '@/lib/calendar-utils'

// =============================================================================
// getMonthGrid
// =============================================================================

describe('getMonthGrid', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 2, 13, 12, 0, 0)) // March 13, 2026 noon
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('returns 6 rows of 7 columns (42 cells)', () => {
    const grid = getMonthGrid(2026, 2) // March 2026
    expect(grid).toHaveLength(6)
    for (const row of grid) {
      expect(row).toHaveLength(7)
    }
  })

  it('March 2026: first cell is Monday Feb 23, last cell is Sunday Apr 5', () => {
    const grid = getMonthGrid(2026, 2)
    const firstCell = grid[0][0]
    expect(firstCell.dateStr).toBe('2026-02-23')
    expect(firstCell.date.getDay()).toBe(1) // Monday

    const lastCell = grid[5][6]
    expect(lastCell.dateStr).toBe('2026-04-05')
    expect(lastCell.date.getDay()).toBe(0) // Sunday
  })

  it('March 2026: March 1 (Sunday) appears at row 0, col 6', () => {
    const grid = getMonthGrid(2026, 2)
    const mar1 = grid[0][6]
    expect(mar1.dateStr).toBe('2026-03-01')
    expect(mar1.isCurrentMonth).toBe(true)
  })

  it('marks isCurrentMonth correctly for February padding days', () => {
    const grid = getMonthGrid(2026, 2)
    // First 6 cells of row 0 are Feb 23-28 (padding)
    for (let col = 0; col < 6; col++) {
      expect(grid[0][col].isCurrentMonth).toBe(false)
    }
    // Mar 1 (col 6) is current month
    expect(grid[0][6].isCurrentMonth).toBe(true)
  })

  it('marks isCurrentMonth correctly for April padding days', () => {
    const grid = getMonthGrid(2026, 2)
    // March 31 is Tuesday = col 1 of row 5
    // After that (col 2-6) are April days
    const row5 = grid[5]
    // row 5 starts Mon Mar 30
    expect(row5[0].dateStr).toBe('2026-03-30')
    expect(row5[0].isCurrentMonth).toBe(true)
    expect(row5[1].dateStr).toBe('2026-03-31')
    expect(row5[1].isCurrentMonth).toBe(true)
    // Apr 1 onward
    expect(row5[2].dateStr).toBe('2026-04-01')
    expect(row5[2].isCurrentMonth).toBe(false)
    expect(row5[6].dateStr).toBe('2026-04-05')
    expect(row5[6].isCurrentMonth).toBe(false)
  })

  it('marks isWeekend for Saturday (col 5) and Sunday (col 6)', () => {
    const grid = getMonthGrid(2026, 2)
    for (const row of grid) {
      // Monday through Friday should NOT be weekend
      for (let col = 0; col < 5; col++) {
        expect(row[col].isWeekend).toBe(false)
      }
      // Saturday and Sunday should be weekend
      expect(row[5].isWeekend).toBe(true)
      expect(row[6].isWeekend).toBe(true)
    }
  })

  it('marks isToday correctly for March 13, 2026', () => {
    const grid = getMonthGrid(2026, 2)
    let todayCount = 0
    for (const row of grid) {
      for (const cell of row) {
        if (cell.dateStr === '2026-03-13') {
          expect(cell.isToday).toBe(true)
          todayCount++
        } else {
          expect(cell.isToday).toBe(false)
        }
      }
    }
    expect(todayCount).toBe(1)
  })

  it('dateStr is in YYYY-MM-DD format with zero-padded months and days', () => {
    // January 2026 grid should produce '2026-01-01' not '2026-1-1'
    const grid = getMonthGrid(2026, 0) // January
    const allDateStrs = grid.flat().map(c => c.dateStr)
    for (const ds of allDateStrs) {
      expect(ds).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    }
  })

  it('handles month starting on Monday (no previous month padding in first row needed before col 0)', () => {
    // June 2026 starts on Monday
    const jun1 = new Date(2026, 5, 1)
    expect(jun1.getDay()).toBe(1) // Verify it's Monday
    const grid = getMonthGrid(2026, 5)
    expect(grid[0][0].dateStr).toBe('2026-06-01')
    expect(grid[0][0].isCurrentMonth).toBe(true)
  })

  it('always produces exactly 42 unique dates in ascending order', () => {
    const grid = getMonthGrid(2026, 2)
    const dates = grid.flat().map(c => c.dateStr)
    expect(dates).toHaveLength(42)
    expect(new Set(dates).size).toBe(42) // all unique
    // Ascending order
    for (let i = 1; i < dates.length; i++) {
      expect(dates[i] > dates[i - 1]).toBe(true)
    }
  })
})

// =============================================================================
// getWeekDays
// =============================================================================

describe('getWeekDays', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 2, 11, 12, 0, 0)) // March 11, 2026 (Wednesday)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('given a Wednesday, returns Mon-Sun of that week', () => {
    const wed = new Date(2026, 2, 11)
    const days = getWeekDays(wed)
    expect(days).toHaveLength(7)
    expect(days[0].dateStr).toBe('2026-03-09') // Monday
    expect(days[6].dateStr).toBe('2026-03-15') // Sunday
  })

  it('given a Monday, returns that Mon through Sun', () => {
    const mon = new Date(2026, 2, 9)
    const days = getWeekDays(mon)
    expect(days[0].dateStr).toBe('2026-03-09') // Same Monday
    expect(days[6].dateStr).toBe('2026-03-15') // Sunday
  })

  it('given a Sunday, returns the prior Mon through that Sun', () => {
    const sun = new Date(2026, 2, 15)
    const days = getWeekDays(sun)
    expect(days[0].dateStr).toBe('2026-03-09') // Prior Monday
    expect(days[6].dateStr).toBe('2026-03-15') // That Sunday
  })

  it('returns 7 entries with correct isWeekend flags', () => {
    const days = getWeekDays(new Date(2026, 2, 11))
    expect(days).toHaveLength(7)
    // Mon-Fri not weekend
    for (let i = 0; i < 5; i++) {
      expect(days[i].isWeekend).toBe(false)
    }
    // Sat-Sun are weekend
    expect(days[5].isWeekend).toBe(true)
    expect(days[6].isWeekend).toBe(true)
  })

  it('marks isToday correctly when today falls in the week', () => {
    // System time = March 11, 2026 (Wednesday)
    const days = getWeekDays(new Date(2026, 2, 12)) // Thursday same week
    const todayDay = days.find(d => d.dateStr === '2026-03-11')
    expect(todayDay?.isToday).toBe(true)
    // All other days are not today
    const otherDays = days.filter(d => d.dateStr !== '2026-03-11')
    for (const d of otherDays) {
      expect(d.isToday).toBe(false)
    }
  })

  it('handles week spanning month boundary', () => {
    // March 30, 2026 is Monday. Week = Mar 30 - Apr 5
    const days = getWeekDays(new Date(2026, 2, 31)) // Tuesday Mar 31
    expect(days[0].dateStr).toBe('2026-03-30') // Mon Mar 30
    expect(days[2].dateStr).toBe('2026-04-01') // Wed Apr 1
    expect(days[6].dateStr).toBe('2026-04-05') // Sun Apr 5
  })

  it('handles week spanning year boundary', () => {
    // Dec 29, 2025 is Monday. Week = Dec 29 - Jan 4, 2026
    const days = getWeekDays(new Date(2025, 11, 31)) // Wednesday Dec 31, 2025
    expect(days[0].dateStr).toBe('2025-12-29') // Mon Dec 29
    expect(days[3].dateStr).toBe('2026-01-01') // Thu Jan 1
    expect(days[6].dateStr).toBe('2026-01-04') // Sun Jan 4
  })
})

// =============================================================================
// groupTasksByDate
// =============================================================================

describe('groupTasksByDate', () => {
  it('returns empty map for empty array', () => {
    const result = groupTasksByDate([])
    expect(result.size).toBe(0)
  })

  it('excludes tasks with null dueDate', () => {
    const tasks = [
      { id: '1', title: 'No date', dueDate: null },
      { id: '2', title: 'Has date', dueDate: '2026-03-15' },
    ]
    const result = groupTasksByDate(tasks)
    expect(result.size).toBe(1)
    expect(result.has('2026-03-15')).toBe(true)
    expect(result.get('2026-03-15')).toHaveLength(1)
    expect(result.get('2026-03-15')![0].id).toBe('2')
  })

  it('groups multiple tasks on the same date', () => {
    const tasks = [
      { id: '1', title: 'Task A', dueDate: '2026-03-15' },
      { id: '2', title: 'Task B', dueDate: '2026-03-15' },
      { id: '3', title: 'Task C', dueDate: '2026-03-15' },
    ]
    const result = groupTasksByDate(tasks)
    expect(result.size).toBe(1)
    expect(result.get('2026-03-15')).toHaveLength(3)
  })

  it('separates tasks on different dates', () => {
    const tasks = [
      { id: '1', title: 'Task A', dueDate: '2026-03-10' },
      { id: '2', title: 'Task B', dueDate: '2026-03-15' },
      { id: '3', title: 'Task C', dueDate: '2026-03-20' },
    ]
    const result = groupTasksByDate(tasks)
    expect(result.size).toBe(3)
    expect(result.get('2026-03-10')).toHaveLength(1)
    expect(result.get('2026-03-15')).toHaveLength(1)
    expect(result.get('2026-03-20')).toHaveLength(1)
  })

  it('preserves task objects in grouped output', () => {
    const task = { id: '1', title: 'Important', dueDate: '2026-03-15', priority: 2 }
    const result = groupTasksByDate([task])
    const grouped = result.get('2026-03-15')!
    expect(grouped[0]).toBe(task) // Same reference
  })
})

// =============================================================================
// isToday
// =============================================================================

describe('isToday', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 2, 13, 15, 30, 0)) // March 13, 2026 3:30 PM
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('returns true for a date matching today (ignoring time)', () => {
    expect(isToday(new Date(2026, 2, 13))).toBe(true)
    expect(isToday(new Date(2026, 2, 13, 0, 0, 0))).toBe(true)
    expect(isToday(new Date(2026, 2, 13, 23, 59, 59))).toBe(true)
  })

  it('returns false for yesterday and tomorrow', () => {
    expect(isToday(new Date(2026, 2, 12))).toBe(false)
    expect(isToday(new Date(2026, 2, 14))).toBe(false)
  })

  it('returns false for same day in different month', () => {
    expect(isToday(new Date(2026, 3, 13))).toBe(false) // April 13
  })

  it('returns false for same day in different year', () => {
    expect(isToday(new Date(2025, 2, 13))).toBe(false)
  })
})

// =============================================================================
// isSameMonth
// =============================================================================

describe('isSameMonth', () => {
  it('returns true for dates in the same month and year', () => {
    expect(isSameMonth(new Date(2026, 2, 1), new Date(2026, 2, 31))).toBe(true)
  })

  it('returns false for dates in different months', () => {
    expect(isSameMonth(new Date(2026, 2, 1), new Date(2026, 3, 1))).toBe(false)
  })

  it('returns false for same month in different years', () => {
    expect(isSameMonth(new Date(2026, 2, 1), new Date(2025, 2, 1))).toBe(false)
  })
})

// =============================================================================
// formatWeekRange
// =============================================================================

describe('formatWeekRange', () => {
  it('formats a week within the same month', () => {
    const monday = new Date(2026, 2, 9) // Mon Mar 9
    expect(formatWeekRange(monday)).toBe('Mar 9 \u2013 15, 2026')
  })

  it('formats a week spanning two months', () => {
    const monday = new Date(2026, 2, 30) // Mon Mar 30
    // Mar 30 - Apr 5, 2026
    expect(formatWeekRange(monday)).toBe('Mar 30 \u2013 Apr 5, 2026')
  })

  it('formats a week spanning year boundary', () => {
    const monday = new Date(2025, 11, 29) // Mon Dec 29, 2025
    // Dec 29, 2025 - Jan 4, 2026
    expect(formatWeekRange(monday)).toBe('Dec 29, 2025 \u2013 Jan 4, 2026')
  })
})

// =============================================================================
// formatMonthYear
// =============================================================================

describe('formatMonthYear', () => {
  it('formats month names correctly', () => {
    expect(formatMonthYear(2026, 0)).toBe('January 2026')
    expect(formatMonthYear(2026, 2)).toBe('March 2026')
    expect(formatMonthYear(2026, 11)).toBe('December 2026')
  })

  it('handles different years', () => {
    expect(formatMonthYear(2025, 5)).toBe('June 2025')
    expect(formatMonthYear(2027, 0)).toBe('January 2027')
  })
})

// =============================================================================
// shiftMonth
// =============================================================================

describe('shiftMonth', () => {
  it('advances to next month', () => {
    expect(shiftMonth(2026, 2, 1)).toEqual({ year: 2026, month: 3 })
  })

  it('goes to previous month', () => {
    expect(shiftMonth(2026, 2, -1)).toEqual({ year: 2026, month: 1 })
  })

  it('wraps from December to January of next year', () => {
    expect(shiftMonth(2026, 11, 1)).toEqual({ year: 2027, month: 0 })
  })

  it('wraps from January to December of previous year', () => {
    expect(shiftMonth(2026, 0, -1)).toEqual({ year: 2025, month: 11 })
  })

  it('handles multi-month jumps', () => {
    expect(shiftMonth(2026, 2, 3)).toEqual({ year: 2026, month: 5 })
    expect(shiftMonth(2026, 2, -5)).toEqual({ year: 2025, month: 9 })
  })

  it('handles jumping more than 12 months', () => {
    expect(shiftMonth(2026, 0, 13)).toEqual({ year: 2027, month: 1 })
    expect(shiftMonth(2026, 0, -13)).toEqual({ year: 2024, month: 11 })
  })
})

// =============================================================================
// shiftWeek
// =============================================================================

describe('shiftWeek', () => {
  it('advances to next week (returns Monday)', () => {
    const mon = new Date(2026, 2, 9) // Monday Mar 9
    const next = shiftWeek(mon, 1)
    expect(next.getFullYear()).toBe(2026)
    expect(next.getMonth()).toBe(2) // March
    expect(next.getDate()).toBe(16) // Monday Mar 16
  })

  it('goes to previous week (returns Monday)', () => {
    const mon = new Date(2026, 2, 9)
    const prev = shiftWeek(mon, -1)
    expect(prev.getFullYear()).toBe(2026)
    expect(prev.getMonth()).toBe(2)
    expect(prev.getDate()).toBe(2) // Monday Mar 2
  })

  it('works from mid-week input (finds current Monday first)', () => {
    const wed = new Date(2026, 2, 11) // Wednesday Mar 11
    const next = shiftWeek(wed, 1)
    expect(next.getDate()).toBe(16) // Next Monday
  })

  it('crosses month boundary', () => {
    const mon = new Date(2026, 2, 30) // Monday Mar 30
    const next = shiftWeek(mon, 1)
    expect(next.getMonth()).toBe(3) // April
    expect(next.getDate()).toBe(6) // Monday Apr 6
  })

  it('crosses year boundary', () => {
    const mon = new Date(2025, 11, 29) // Monday Dec 29, 2025
    const next = shiftWeek(mon, 1)
    expect(next.getFullYear()).toBe(2026)
    expect(next.getMonth()).toBe(0) // January
    expect(next.getDate()).toBe(5) // Monday Jan 5, 2026
  })
})

// =============================================================================
// getWeekStart
// =============================================================================

describe('getWeekStart', () => {
  it('returns the same date when given a Monday', () => {
    const mon = new Date(2026, 2, 9) // Monday Mar 9
    const start = getWeekStart(mon)
    expect(start.getFullYear()).toBe(2026)
    expect(start.getMonth()).toBe(2)
    expect(start.getDate()).toBe(9)
  })

  it('returns Monday for a Wednesday input', () => {
    const wed = new Date(2026, 2, 11)
    const start = getWeekStart(wed)
    expect(start.getDate()).toBe(9)
  })

  it('returns Monday for a Sunday input (goes back 6 days)', () => {
    const sun = new Date(2026, 2, 15)
    const start = getWeekStart(sun)
    expect(start.getDate()).toBe(9) // Prior Monday
  })

  it('returns Monday for a Saturday input (goes back 5 days)', () => {
    const sat = new Date(2026, 2, 14)
    const start = getWeekStart(sat)
    expect(start.getDate()).toBe(9) // Prior Monday
  })

  it('crosses month boundary backwards', () => {
    // Apr 1, 2026 is Wednesday
    const apr1 = new Date(2026, 3, 1)
    const start = getWeekStart(apr1)
    expect(start.getMonth()).toBe(2) // March
    expect(start.getDate()).toBe(30) // Monday Mar 30
  })

  it('crosses year boundary backwards', () => {
    // Jan 1, 2026 is Thursday
    const jan1 = new Date(2026, 0, 1)
    const start = getWeekStart(jan1)
    expect(start.getFullYear()).toBe(2025)
    expect(start.getMonth()).toBe(11) // December
    expect(start.getDate()).toBe(29) // Monday Dec 29, 2025
  })
})
