'use client'

import { useMarketplaceStore } from '@/stores/marketplaceStore'
import { ConnectorsSection } from './ConnectorsSection'
import { SkillsSection } from './SkillsSection'
import { AgentsSection } from './AgentsSection'

/**
 * Capabilities — the folded detail section. Connectors, Skills, and Agents that
 * used to be separate tabs are now labeled sub-blocks within one scannable
 * section. Each sub-block keeps its own empty state + content-viewer wiring.
 *
 * Sub-blocks are separated by whitespace + small-caps labels only (no decorative
 * divider hairlines, per the no-decorative-lines rule).
 */
export function CapabilitiesSection() {
  const detail = useMarketplaceStore((s) => s.selectedDetail)

  if (!detail) return null

  return (
    <div className="space-y-12" data-testid="capabilities-section">
      {/* Connectors */}
      <section>
        <ConnectorsSection />
      </section>

      {/* Skills */}
      <section>
        <SkillsSection />
      </section>

      {/* Agents */}
      <section>
        <AgentsSection />
      </section>
    </div>
  )
}
