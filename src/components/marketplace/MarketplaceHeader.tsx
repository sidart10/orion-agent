'use client'

import { useMarketplaceStore } from '@/stores/marketplaceStore'
import { cn } from '@/lib/utils'

/**
 * Marketplace hero header.
 *
 * H1 "Marketplace" + an HONEST one-liner subtitle (no counts, no
 * fabricated stats) + a secondary "Installed" / "Browse" tab toggle on the
 * right. The toggle is a ghost button (NOT a gold action — gold is reserved for
 * the single Install action on cards/detail).
 */
export function MarketplaceHeader() {
  const activeTab = useMarketplaceStore((s) => s.activeTab)
  const setActiveTab = useMarketplaceStore((s) => s.setActiveTab)

  // The ghost button swaps the user between the two surfaces. When browsing it
  // offers "Installed"; when managing it offers "Browse".
  const toggleTo = activeTab === 'browse' ? 'installed' : 'browse'
  const toggleLabel = toggleTo === 'installed' ? 'Installed' : 'Browse'

  return (
    <header className="flex items-end justify-between gap-6 pb-6 mb-8">
      <div className="flex-1 min-w-0">
        <h1 className="font-serif text-[32px] leading-tight tracking-tight text-orion-fg mb-2">
          Marketplace
        </h1>
        <p className="text-[13.5px] text-orion-fg-muted leading-relaxed max-w-[720px]">
          Curated plugins, plus any GitHub plugin you trust.
        </p>
      </div>
      <button
        onClick={() => setActiveTab(toggleTo)}
        className={cn(
          'rounded-card text-[12px] text-orion-fg-muted bg-transparent border border-orion-border px-3.5 py-2 transition-colors',
          'hover:text-orion-fg hover:border-orion-fg-subtle',
        )}
        data-testid={`marketplace-tab-${toggleTo}`}
      >
        {toggleLabel}
      </button>
    </header>
  )
}
