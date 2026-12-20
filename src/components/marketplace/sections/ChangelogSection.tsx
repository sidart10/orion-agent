'use client'

import { History } from 'lucide-react'
import { useMarketplaceStore } from '@/stores/marketplaceStore'
import { PinnedShaPill } from '../trust'

/** Format an ISO date string into a short label (or "Unknown"). */
function formatDate(iso: string): string {
  const d = new Date(iso)
  return isNaN(d.getTime())
    ? 'Unknown'
    : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

/**
 * Changelog — honest version history for the installed pack.
 *
 * There is no per-version changelog backend, so this renders only the REAL
 * provenance facts we have: the currently-installed version + pinned commit and
 * when it was installed/updated. Advancing the pin is a user-owned action in the
 * sidebar (Check for Updates) — nothing auto-applies (AI-WITH-YOU seam).
 */
export function ChangelogSection() {
  const detail = useMarketplaceStore((s) => s.selectedDetail)

  if (!detail) return null

  const sha = detail.gitCommitSha

  return (
    <div data-testid="changelog-section">
      <div className="text-[10px] uppercase tracking-luxury font-semibold text-orion-fg-subtle mb-5">
        Recent changes
      </div>

      {/* Currently installed */}
      <div className="space-y-4">
        <div>
          <div className="flex items-center gap-3 mb-1.5">
            <span className="text-[16px] font-semibold text-orion-fg tabular-nums">
              {detail.version ? `v${detail.version}` : 'Installed'}
            </span>
            {sha && <PinnedShaPill sha={sha} />}
          </div>
          <p className="text-[12.5px] text-orion-fg-muted leading-relaxed">
            Installed {formatDate(detail.installedAt)}
            {detail.updatedAt && detail.updatedAt !== detail.installedAt
              ? ` · last updated ${formatDate(detail.updatedAt)}`
              : ''}
            .
          </p>
        </div>
      </div>

      {!detail.version && !sha && (
        <div className="flex items-center gap-2 text-[12px] text-orion-fg-subtle mt-6">
          <History className="w-4 h-4 text-orion-fg-subtle" />
          No version history recorded for this pack.
        </div>
      )}
    </div>
  )
}
