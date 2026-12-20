'use client'

import type { MarketplaceItem } from '@/lib/plugins/types'
import { MarketplaceItemCard } from './MarketplaceItemCard'

interface FeaturedSectionProps {
  items: MarketplaceItem[]
  onSelect: (item: MarketplaceItem) => void
}

/**
 * "Curated by Orion" group.
 *
 * Verified, first-party plugins — the trustworthy default, shown first. Section
 * is delimited by a small-caps label + a sub-line and whitespace (NO decorative
 * hairline). Renders nothing when there are no curated items.
 */
export function FeaturedSection({ items, onSelect }: FeaturedSectionProps) {
  if (items.length === 0) return null

  return (
    <section className="mb-10">
      <div className="text-[10px] font-semibold uppercase tracking-luxury text-orion-fg-muted mb-1">
        Curated by Orion
      </div>
      <p className="text-[12px] text-orion-fg-subtle leading-relaxed mb-4 max-w-[640px]">
        Verified, first-party plugins. Each pins a known commit and discloses
        exactly what it adds and accesses.
      </p>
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
