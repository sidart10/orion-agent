'use client'

/**
 * AutomationFilters
 *
 * Count-bearing filter pills for the Automations home (replaces the segmented
 * status control):
 *   All · Active · Paused · Failing  (status, from the store filter)
 * The active pill's count turns gold. Keeps the search input + sort select.
 *
 * @see src/stores/cronStore.ts — filter / setFilter
 */

import { Search } from 'lucide-react'
import { useCronStore } from '@/stores/cronStore'
import { cn } from '@/lib/utils'

type FilterStatus = 'all' | 'active' | 'paused' | 'erroring'

export type SortKey = 'nextRun' | 'name' | 'lastRun' | 'errors'

const SORT_OPTIONS: { value: SortKey; label: string }[] = [
  { value: 'nextRun', label: 'Next Run' },
  { value: 'name', label: 'Name' },
  { value: 'lastRun', label: 'Last Run' },
  { value: 'errors', label: 'Errors' },
]

/** Counts feeding the pill labels (computed from allJobs in AutomationsSection). */
export interface FilterCounts {
  all: number
  active: number
  paused: number
  failing: number
}

interface AutomationFiltersProps {
  sortKey: SortKey
  onSortChange: (key: SortKey) => void
  counts: FilterCounts
}

// =============================================================================
// Pill
// =============================================================================

function FilterPill({
  label,
  count,
  active,
  onClick,
}: {
  label: string
  count: number
  active: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'inline-flex items-center gap-1.5 px-3 py-1 text-[11.5px] rounded-pill border transition-colors cursor-pointer',
        active
          ? 'bg-orion-bg-tertiary border-orion-border text-orion-fg'
          : 'bg-orion-bg-secondary border-transparent text-orion-fg-subtle hover:text-orion-fg-muted',
      )}
    >
      {label}
      <span className={cn('text-[11px]', active ? 'text-orion-gold' : 'text-orion-fg-faint')}>
        {count}
      </span>
    </button>
  )
}

// =============================================================================
// Component
// =============================================================================

export function AutomationFilters({ sortKey, onSortChange, counts }: AutomationFiltersProps) {
  const filter = useCronStore((s) => s.filter)
  const setFilter = useCronStore((s) => s.setFilter)

  const activeStatus = (filter.status ?? 'all') as FilterStatus

  const onStatus = (status: FilterStatus) => {
    setFilter({ status })
  }

  const statusPillActive = (s: FilterStatus) => activeStatus === s

  return (
    <div className="flex flex-wrap items-center gap-2.5">
      <FilterPill label="All" count={counts.all} active={statusPillActive('all')} onClick={() => onStatus('all')} />
      <FilterPill label="Active" count={counts.active} active={statusPillActive('active')} onClick={() => onStatus('active')} />
      <FilterPill label="Paused" count={counts.paused} active={statusPillActive('paused')} onClick={() => onStatus('paused')} />
      <FilterPill label="Failing" count={counts.failing} active={statusPillActive('erroring')} onClick={() => onStatus('erroring')} />

      {/* Search (pushed right) */}
      <div className="ml-auto flex items-center gap-2 px-2.5 py-1.5 min-w-[240px] bg-orion-bg-secondary border border-orion-border rounded-card">
        <Search className="w-3.5 h-3.5 text-orion-fg-subtle shrink-0" />
        <input
          type="text"
          placeholder="Search automations…"
          value={filter.search ?? ''}
          onChange={(e) => setFilter({ search: e.target.value })}
          className="flex-1 min-w-0 bg-transparent border-none outline-hidden text-xs text-orion-fg placeholder:text-orion-fg-faint"
          aria-label="Search automations"
        />
      </div>

      {/* Sort */}
      <select
        value={sortKey}
        onChange={(e) => onSortChange(e.target.value as SortKey)}
        aria-label="Sort automations"
        className="text-[11px] uppercase tracking-wider text-orion-fg-muted bg-transparent border border-orion-border rounded-card px-3 py-1.5 cursor-pointer focus:border-orion-gold focus:ring-0 outline-hidden"
      >
        {SORT_OPTIONS.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
    </div>
  )
}
