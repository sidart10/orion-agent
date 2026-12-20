/**
 * Task Filter Utilities
 *
 * Shared time/project filter logic extracted from KanbanBoard.
 * Imported live by ProjectDashboard, FilterBar, and commandCenterStore.
 */

import type { ActiveTaskWithProject } from '@/lib/para/queries/tasks'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type TimeFilter = 'all' | 'today' | 'this-week' | 'overdue'

export const TIME_FILTERS: { id: TimeFilter; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: 'this-week', label: 'This Week' },
  { id: 'all', label: 'All' },
  { id: 'overdue', label: 'Overdue' },
]

// ---------------------------------------------------------------------------
// Filter Functions
// ---------------------------------------------------------------------------

/** Filter tasks by time scope. In-progress/blocked tasks always pass through. */
export function filterByTime(
  tasks: ActiveTaskWithProject[],
  filter: TimeFilter
): ActiveTaskWithProject[] {
  if (filter === 'all') return tasks
  const today = new Date().toISOString().slice(0, 10)

  return tasks.filter((t) => {
    if (t.status === 'in_progress' || t.status === 'blocked') return true
    if (t.status === 'done') return filter !== 'overdue'

    if (filter === 'today') {
      return t.dueDate === today || t.doDate === today
    }
    if (filter === 'this-week') {
      if (!t.dueDate) return false
      const end = new Date()
      end.setDate(end.getDate() + 7)
      return t.dueDate >= today && t.dueDate <= end.toISOString().slice(0, 10)
    }
    if (filter === 'overdue') {
      return t.dueDate != null && t.dueDate < today
    }
    return true
  })
}

/** Compute how many tasks each time filter would show. */
export function getFilterCounts(tasks: ActiveTaskWithProject[]): Record<TimeFilter, number> {
  return {
    all: tasks.length,
    today: filterByTime(tasks, 'today').length,
    'this-week': filterByTime(tasks, 'this-week').length,
    overdue: filterByTime(tasks, 'overdue').length,
  }
}
