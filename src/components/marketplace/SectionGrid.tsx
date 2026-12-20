'use client'

import type { MarketplaceItem, MarketplaceItemKind } from '@/lib/plugins/types'
import { MarketplaceItemCard } from './MarketplaceItemCard'

interface SectionGridProps {
  kind: MarketplaceItemKind
  items: MarketplaceItem[]
  onSelect: (item: MarketplaceItem) => void
  /** Optional small-caps group label (defaults from `kind`). */
  label?: string
  /** Optional sub-line under the label. */
  sublabel?: string
}

/**
 * A labeled grid section of marketplace cards. Sections are separated by a
 * small-caps label + whitespace — NO decorative hairline (per the
 * no-decorative-lines rule). Renders nothing when empty.
 */
export function SectionGrid({ kind, items, onSelect, label, sublabel }: SectionGridProps) {
  if (items.length === 0) return null

  const heading = label ?? (kind === 'plugin' ? 'Plugins' : 'Skills')

  return (
    <section className="mb-10">
      <div className="text-[10px] font-semibold uppercase tracking-luxury text-orion-fg-muted mb-1">
        {heading}
      </div>
      {sublabel ? (
        <p className="text-[12px] text-orion-fg-subtle leading-relaxed mb-4 max-w-[640px]">
          {sublabel}
        </p>
      ) : (
        <div className="mb-3" />
      )}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
        {items.map((item) => (
          <MarketplaceItemCard
            key={item.id}
            item={item}
            onSelect={() => onSelect(item)}
          />
        ))}
      </div>
    </section>
  )
}
