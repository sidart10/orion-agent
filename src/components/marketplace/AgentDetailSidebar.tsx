'use client'

import { ChevronLeft, LayoutDashboard, Boxes, History } from 'lucide-react'
import { useMarketplaceStore } from '@/stores/marketplaceStore'
import type { DetailSection } from '@/stores/marketplaceStore'
import { pluginDisplayName } from '@/lib/plugins/display-name'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { uninstallPlugin, updatePlugin } from '@/lib/ipc/plugins'
import { toast } from 'sonner'
import { useState } from 'react'

const SECTIONS: { id: DetailSection; label: string; icon: typeof LayoutDashboard }[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'capabilities', label: 'Capabilities', icon: Boxes },
  { id: 'changelog', label: 'Changelog', icon: History },
]

export function AgentDetailSidebar() {
  const activeSection = useMarketplaceStore((s) => s.detailSection)
  const setSection = useMarketplaceStore((s) => s.setDetailSection)
  const selectPlugin = useMarketplaceStore((s) => s.selectPlugin)
  const selectedDetail = useMarketplaceStore((s) => s.selectedDetail)

  const displayName = selectedDetail?.name
    ? pluginDisplayName(selectedDetail.name)
    : ''

  const [updating, setUpdating] = useState(false)

  const handleCheckUpdates = async () => {
    if (!selectedDetail) return
    setUpdating(true)
    try {
      await updatePlugin(selectedDetail.name)
      toast.success('Plugin is up to date')
    } catch (_err) {
      toast.error('Update check failed')
    } finally {
      setUpdating(false)
    }
  }

  const handleUninstall = async () => {
    if (!selectedDetail) return
    const confirmed = window.confirm(`Uninstall ${displayName}? This cannot be undone.`)
    if (!confirmed) return
    try {
      await uninstallPlugin(selectedDetail.name)
      toast.success(`${displayName} uninstalled`)
      selectPlugin(null)
    } catch (_err) {
      toast.error('Uninstall failed')
    }
  }

  return (
    <aside className="w-[200px] shrink-0 border-r border-orion-border flex flex-col py-8">
      {/* Pack name with back breadcrumb */}
      <div className="px-5 mb-6">
        <button
          onClick={() => selectPlugin(null)}
          className="flex items-center gap-0.5 text-[10px] text-orion-fg-subtle hover:text-orion-gold transition-colors duration-200 mb-1.5"
          data-testid="back-to-marketplace"
        >
          <ChevronLeft className="w-3 h-3" />
          <span>All packs</span>
        </button>
        <h2 className="text-sm font-semibold text-orion-fg">{displayName}</h2>
      </div>

      {/* Section nav */}
      <nav className="flex-1 px-2 space-y-0.5">
        {SECTIONS.map((section) => {
          const Icon = section.icon
          const isActive = section.id === activeSection
          return (
            <button
              key={section.id}
              onClick={() => setSection(section.id)}
              className={cn(
                'w-full flex items-center gap-3 rounded-4 px-3 py-2 text-[11px] uppercase tracking-luxury transition-colors duration-200',
                isActive
                  ? 'bg-orion-gold/[0.12] text-orion-gold font-semibold'
                  : 'text-orion-fg-muted hover:text-orion-gold hover:bg-orion-gold/[0.04]'
              )}
              data-testid={`detail-nav-${section.id}`}
            >
              <Icon className="w-[18px] h-[18px]" />
              {section.label}
            </button>
          )
        })}
      </nav>

      {/* Sidebar actions */}
      <div className="px-5 mt-auto pt-6 space-y-3">
        <Button variant="secondary" size="sm" className="w-full" onClick={handleCheckUpdates} disabled={updating}>
          {updating ? 'Checking...' : 'Check for Updates'}
        </Button>
        <button
          onClick={handleUninstall}
          className="text-[11px] text-orion-error hover:text-orion-error/80 transition-colors w-full text-center"
        >
          Uninstall
        </button>
      </div>
    </aside>
  )
}
