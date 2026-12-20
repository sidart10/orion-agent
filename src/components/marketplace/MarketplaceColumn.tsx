'use client'

import { useMarketplaceStore } from '@/stores/marketplaceStore'
import { MarketplaceBrowse } from './MarketplaceBrowse'
import { AgentDetailPage } from './AgentDetailPage'
import { PreInstallDetail } from './PreInstallDetail'

export function MarketplaceColumn() {
  const selectedPluginName = useMarketplaceStore((s) => s.selectedPluginName)
  const selectedBrowseItem = useMarketplaceStore((s) => s.selectedBrowseItem)

  return (
    <div className="flex flex-1 h-full">
      <main className="flex-1 overflow-y-auto custom-scrollbar bg-orion-bg-secondary">
        {/* Browse item selected and not installed → pre-install detail */}
        {selectedBrowseItem && !selectedBrowseItem.isInstalled ? (
          <PreInstallDetail />
        ) : selectedPluginName ? (
          <AgentDetailPage />
        ) : (
          <MarketplaceBrowse />
        )}
      </main>
    </div>
  )
}
