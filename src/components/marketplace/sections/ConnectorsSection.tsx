'use client'

import { Plug } from 'lucide-react'
import { useMarketplaceStore } from '@/stores/marketplaceStore'
import { ConnectorLogoCluster } from '../trust'
import { connectorSlug } from '../connector-slug'

const TYPE_LABEL: Record<string, string> = {
  'mcp-http': 'MCP · HTTP',
  'mcp-stdio': 'MCP · stdio',
}

export function ConnectorsSection() {
  const detail = useMarketplaceStore((s) => s.selectedDetail)

  if (!detail) return null

  if (detail.connectors.length === 0) {
    return (
      <div>
        <h2 className="text-[10px] uppercase tracking-luxury font-semibold text-orion-fg-subtle mb-4">
          Connectors
        </h2>
        <div className="flex items-center gap-2.5 text-sm text-orion-fg-muted py-3">
          <Plug className="w-4 h-4 text-orion-fg-subtle shrink-0" />
          <ConnectorLogoCluster connectors={[]} />
        </div>
      </div>
    )
  }

  return (
    <div>
      <h2 className="text-[10px] uppercase tracking-luxury font-semibold text-orion-fg-subtle mb-4">
        Connectors
      </h2>
      <div className="space-y-1" data-testid="connectors-table">
        {detail.connectors.map((conn) => {
          const slug = connectorSlug(conn.included, conn.category)
          return (
            <div
              key={`${conn.category}-${conn.included}`}
              className="flex items-center gap-3 py-2.5"
            >
              <div className="w-7 h-7 rounded-4 border border-orion-border bg-orion-bg-tertiary flex items-center justify-center shrink-0">
                <ConnectorLogoCluster
                  connectors={[{ slug, name: conn.included || conn.category }]}
                  size={18}
                />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[13px] text-orion-fg font-medium">
                  {conn.included || conn.category}
                </div>
                <div className="text-[11px] text-orion-fg-subtle">{conn.category}</div>
              </div>
              <span className="rounded-pill border border-orion-border bg-orion-bg-tertiary px-2 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-orion-fg-subtle shrink-0">
                {TYPE_LABEL[conn.includedType] ?? conn.includedType}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
