'use client'

import { cn } from '@/lib/utils'

/**
 * Type filter for the marketplace Browse surface.
 *
 * The pills filter by CONTRIBUTION TYPE — All · Plugins · Agents ·
 * Skills · Connectors — NOT by the legacy `BrowseCategory` taxonomy. "Commands"
 * is deliberately absent (commands are purged from the product). This is a
 * UI-local filter (state owned by MarketplaceBrowse) so it never touches the
 * store's `activeCategory` (BrowseCategory).
 */
export type BrowseTypeFilter = 'all' | 'plugins' | 'agents' | 'skills' | 'connectors'

const TYPE_FILTERS: { id: BrowseTypeFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'plugins', label: 'Plugins' },
  { id: 'agents', label: 'Agents' },
  { id: 'skills', label: 'Skills' },
  { id: 'connectors', label: 'Connectors' },
]

interface CategoryPillsProps {
  active: BrowseTypeFilter
  onChange: (filter: BrowseTypeFilter) => void
}

export function CategoryPills({ active, onChange }: CategoryPillsProps) {
  return (
    <div className="flex gap-2 flex-wrap">
      {TYPE_FILTERS.map((f) => (
        <button
          key={f.id}
          onClick={() => onChange(f.id)}
          className={cn(
            'rounded-pill px-3 py-1.5 text-[11.5px] font-medium transition-colors border',
            active === f.id
              ? 'bg-orion-bg-tertiary border-orion-border text-orion-fg'
              : 'bg-orion-bg-secondary border-transparent text-orion-fg-subtle hover:text-orion-fg-muted',
          )}
          data-testid={`browse-type-${f.id}`}
        >
          {f.label}
        </button>
      ))}
    </div>
  )
}
