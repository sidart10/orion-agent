'use client'

import { Bot } from 'lucide-react'
import { useMarketplaceStore } from '@/stores/marketplaceStore'
import { pluginDisplayName } from '@/lib/plugins/display-name'
import { ContentViewer } from '../ContentViewer'
import { cn } from '@/lib/utils'

export function AgentsSection() {
  const detail = useMarketplaceStore((s) => s.selectedDetail)
  const expandedItem = useMarketplaceStore((s) => s.expandedItem)
  const loadFileContent = useMarketplaceStore((s) => s.loadFileContent)

  if (!detail) return null

  if (detail.agents.length === 0) {
    return (
      <div className="text-center py-12">
        <Bot className="w-8 h-8 text-orion-fg-subtle mx-auto mb-3" />
        <p className="text-sm text-orion-fg-muted">No agents in this pack</p>
      </div>
    )
  }

  return (
    <div>
      <h2 className="text-[10px] uppercase tracking-ultra font-bold text-orion-gold mb-4">
        Agents
      </h2>
      <div className="space-y-2">
        {detail.agents.map((agent) => {
          const displayName = pluginDisplayName(agent.name)
          const isExpanded = expandedItem?.kind === 'agent' && expandedItem.name === agent.name
          return (
            <div key={agent.name} data-testid={`agent-${agent.name}`}>
              <button
                onClick={() => loadFileContent('agent', agent.name)}
                className={cn(
                  'w-full flex items-center gap-3 border px-4 py-3 text-left transition-colors',
                  isExpanded
                    ? 'border-orion-gold/40 bg-orion-primary-light'
                    : 'border-orion-border hover:border-orion-gold/20'
                )}
              >
                <Bot className="w-4 h-4 text-orion-fg-subtle shrink-0" />
                <span className="text-sm text-orion-fg">{displayName}</span>
              </button>
              {isExpanded && <ContentViewer />}
            </div>
          )
        })}
      </div>
    </div>
  )
}
