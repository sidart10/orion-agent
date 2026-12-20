'use client';

import { useMarketplaceStore } from '@/stores/marketplaceStore';
import { marketplaceSourceChip, marketplaceVerified } from '@/lib/plugins/marketplace-item-state';
import { PreInstallSidebar } from './PreInstallSidebar';
import { ArrowLeft } from 'lucide-react';
import { VerifiedChip, SourceTypeChip, ContributionSummary, ConnectorLogoCluster } from './trust';

export function PreInstallDetail() {
  const item = useMarketplaceStore((s) => s.selectedBrowseItem);
  const selectBrowseItem = useMarketplaceStore((s) => s.selectBrowseItem);

  if (!item) return null;

  const sourceType = marketplaceSourceChip(item);
  const verified = marketplaceVerified(item);
  const monogram = item.name.charAt(0).toUpperCase();

  return (
    <div className="px-10 py-10">
      {/* Back breadcrumb */}
      <button
        onClick={() => selectBrowseItem(null)}
        className="flex items-center gap-1.5 text-xs text-orion-fg-muted hover:text-orion-fg transition-colors mb-8"
      >
        <ArrowLeft className="w-3.5 h-3.5" />
        Browse
      </button>

      <div className="flex gap-10">
        {/* Left column (65%) */}
        <div className="flex-[65] min-w-0">
          {/* Hero: icon + name */}
          <div className="flex items-start gap-4 mb-4">
            <div className="w-16 h-16 rounded-card bg-orion-gold/[0.12] text-orion-gold flex items-center justify-center text-[24px] font-light leading-none shrink-0">
              {item.icon && item.icon.length <= 2 ? item.icon : monogram}
            </div>
            <div className="min-w-0">
              <h1 className="font-serif text-[32px] leading-tight text-orion-fg mb-1.5">
                {item.name}
              </h1>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px] text-orion-fg-muted">
                <span>
                  by <span className="text-orion-fg-muted">{item.creator.name}</span>
                </span>
                <span aria-hidden="true" className="text-orion-fg-faint">
                  ·
                </span>
                <SourceTypeChip type={sourceType} />
                <VerifiedChip verified={verified} />
                {item.version && (
                  <span className="rounded-pill border border-orion-border bg-orion-bg-tertiary px-2 py-0.5 text-[10.5px] text-orion-fg-subtle tabular-nums">
                    v{item.version}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Contribution summary (honest counts, no install metrics) */}
          <div className="mb-6">
            <ContributionSummary
              agentCount={item.agentCount}
              skillCount={item.skillCount}
              connectorCount={item.connectorCount}
            />
          </div>

          {/* Tags */}
          {item.categories.length > 0 && (
            <div className="flex flex-wrap gap-1.5 mb-6">
              {item.categories
                .filter((c) => c !== 'all')
                .map((cat) => (
                  <span
                    key={cat}
                    className="rounded-pill text-[10px] bg-orion-bg-tertiary px-2 py-0.5 text-orion-fg-muted border border-orion-border capitalize"
                  >
                    {cat}
                  </span>
                ))}
            </div>
          )}

          {/* Description */}
          <div className="mb-8">
            <p className="text-sm text-orion-fg-muted leading-relaxed">{item.description}</p>
          </div>

          {/* What's Included — honest contribution manifest */}
          {(item.connectorCount || item.skillCount || item.agentCount) && (
            <section className="mb-8">
              <div className="text-[10px] uppercase tracking-luxury font-semibold text-orion-fg-subtle mb-3.5">
                What you get
              </div>
              <div className="space-y-3">
                {item.agentCount ? (
                  <IncludedRow
                    count={item.agentCount}
                    noun="agent"
                    desc="Autonomous task handlers"
                  />
                ) : null}
                {item.skillCount ? (
                  <IncludedRow count={item.skillCount} noun="skill" desc="Available in any chat" />
                ) : null}
                {item.connectorCount ? (
                  <div className="flex items-center gap-3">
                    <ConnectorLogoCluster connectors={[]} emptyNote="" size={18} />
                    <span className="text-sm text-orion-fg font-medium">
                      {item.connectorCount} connector{item.connectorCount === 1 ? '' : 's'}
                    </span>
                    <span className="text-[11px] text-orion-fg-subtle">Service integrations</span>
                  </div>
                ) : null}
              </div>
            </section>
          )}
        </div>

        {/* Right sidebar (35%) */}
        <PreInstallSidebar item={item} />
      </div>
    </div>
  );
}

/** One "What you get" row for the pre-install manifest. */
function IncludedRow({ count, noun, desc }: { count: number; noun: string; desc: string }) {
  return (
    <div className="flex items-baseline gap-3">
      <span className="text-sm text-orion-fg font-medium tabular-nums">
        {count} {noun}
        {count === 1 ? '' : 's'}
      </span>
      <span className="text-[11px] text-orion-fg-subtle">{desc}</span>
    </div>
  );
}
