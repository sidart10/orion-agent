'use client'

import { useMarketplaceStore } from '@/stores/marketplaceStore'
import { AgentDetailSidebar } from './AgentDetailSidebar'
import { OverviewSection } from './sections/OverviewSection'
import { CapabilitiesSection } from './sections/CapabilitiesSection'
import { ChangelogSection } from './sections/ChangelogSection'
import { StatusBanner } from './StatusBanner'

export function AgentDetailPage() {
  const detailLoading = useMarketplaceStore((s) => s.detailLoading)
  const selectedDetail = useMarketplaceStore((s) => s.selectedDetail)
  const detailSection = useMarketplaceStore((s) => s.detailSection)
  const detailError = useMarketplaceStore((s) => s.detailError)
  const selectPlugin = useMarketplaceStore((s) => s.selectPlugin)

  if (detailLoading) {
    return (
      <div className="px-12 py-16">
        <div className="animate-pulse space-y-4">
          <div className="h-6 bg-orion-border w-1/4" />
          <div className="h-10 bg-orion-border w-1/2" />
          <div className="h-4 bg-orion-border-subtle w-3/4" />
        </div>
      </div>
    )
  }

  if (!selectedDetail) {
    return (
      <div className="px-12 py-16 text-center">
        <p className="text-sm text-orion-error mb-4">
          {detailError ?? 'Agent pack not found'}
        </p>
        <button
          onClick={() => selectPlugin(null)}
          className="text-xs uppercase tracking-luxury text-orion-gold hover:text-orion-gold-bright"
          data-testid="back-to-marketplace-error"
        >
          Back to Marketplace
        </button>
      </div>
    )
  }

  return (
    <div className="flex">
      <AgentDetailSidebar />
      <div className="flex-1 min-w-0 px-12 py-16">
        <div className="max-w-(--max-width-content-wide)">
          <StatusBanner active={selectedDetail.enabled} />
          {detailSection === 'overview' && <OverviewSection />}
          {detailSection === 'capabilities' && <CapabilitiesSection />}
          {detailSection === 'changelog' && <ChangelogSection />}
        </div>
      </div>
    </div>
  )
}
