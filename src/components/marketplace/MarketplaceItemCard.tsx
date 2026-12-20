'use client';

import type { MarketplaceItem } from '@/lib/plugins/types';
import {
  marketplaceActionLabel,
  marketplaceSourceChip,
  marketplaceVerified,
} from '@/lib/plugins/marketplace-item-state';
import { cn } from '@/lib/utils';
import {
  SourceTypeChip,
  VerifiedChip,
  ContributionSummary,
  ConnectorLogoCluster,
  type PluginSourceType,
} from './trust';

interface MarketplaceItemCardProps {
  item: MarketplaceItem;
  onSelect: () => void;
}

/**
 * Browse plugin card — trust-first.
 *
 * Shows: monogram icon · name · author · source chip · verified /
 * unverified chip · one-line contribution summary · connector logo cluster ·
 * version + pinned SHA anchor · ONE action (Install / Installed).
 *
 * Provenance replaces social proof — no popularity metrics are shown.
 */
export function MarketplaceItemCard({ item, onSelect }: MarketplaceItemCardProps) {
  const sourceType: PluginSourceType | string = marketplaceSourceChip(item);
  const verified = marketplaceVerified(item);
  const actionLabel = marketplaceActionLabel(item);
  const installAction = actionLabel === 'Install';
  const initial = item.name.charAt(0).toUpperCase();

  // Monogram tint — deterministic per item so it's stable, gold reserved for
  // the single primary action (the tile tints are NOT gold actions).
  const tint = ICON_TINTS[hashIndex(item.id, ICON_TINTS.length)];

  return (
    <button
      onClick={onSelect}
      className="text-left rounded-10 bg-orion-bg-secondary border border-orion-border p-5 flex flex-col gap-3.5 transition-colors hover:border-orion-border hover:bg-orion-gold/[0.04]"
      data-testid={`marketplace-card-${item.id}`}
    >
      {/* Header: monogram + name + author */}
      <div className="flex items-start gap-3">
        <div
          className={cn(
            'rounded-card w-10 h-10 shrink-0 flex items-center justify-center',
            tint.bg,
            tint.fg,
          )}
        >
          <span className="font-serif text-base leading-none">{initial}</span>
        </div>
        <div className="flex-1 min-w-0">
          <div className="font-serif text-lg leading-tight text-orion-fg">{item.name}</div>
          <div className="text-[11px] text-orion-fg-subtle">
            by <span className="text-orion-fg-muted font-medium">{item.creator.name}</span>
          </div>
        </div>
      </div>

      {/* Provenance chips */}
      <div className="flex items-center gap-1.5 flex-wrap">
        <SourceTypeChip type={sourceType} />
        <VerifiedChip verified={verified} />
      </div>

      {/* Description */}
      <p className="text-[12.5px] text-orion-fg-muted leading-relaxed line-clamp-2 flex-1">
        {item.description}
      </p>

      {/* One-line contribution summary */}
      <ContributionSummary
        agentCount={item.agentCount}
        skillCount={item.skillCount}
        connectorCount={item.connectorCount}
        emphasizeFirst
      />

      {/* Connector cluster (real brand marks, or the honest built-in note) */}
      <ConnectorLogoCluster />

      {/* Footer: version anchor · single action */}
      <div className="flex items-center gap-3 pt-1">
        {item.version && (
          <span className="text-[11px] text-orion-fg-subtle tabular-nums">v{item.version}</span>
        )}
        <span className="ml-auto" />
        {item.isInstalled ? (
          <span className="rounded-card text-[11.5px] font-medium px-3 py-1.5 border border-orion-border text-orion-fg-subtle">
            {actionLabel}
          </span>
        ) : (
          <span
            className={cn(
              'rounded-card text-[11.5px] font-medium px-3 py-1.5',
              installAction
                ? 'bg-orion-gold text-[#1A1A1A]'
                : 'border border-orion-border text-orion-fg-subtle bg-orion-bg-tertiary',
            )}
          >
            {actionLabel}
          </span>
        )}
      </div>
    </button>
  );
}

/** Deterministic small hash → tile-tint index (stable per item id). */
function hashIndex(key: string, mod: number): number {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) | 0;
  return Math.abs(h) % mod;
}

/** Monogram tile tints (token-only, NOT gold actions — gold stays scarce). */
const ICON_TINTS: { bg: string; fg: string }[] = [
  { bg: 'bg-orion-gold/[0.12]', fg: 'text-orion-gold' },
  { bg: 'bg-orion-info/[0.16]', fg: 'text-orion-info' },
  { bg: 'bg-orion-success/[0.16]', fg: 'text-orion-success' },
  { bg: 'bg-orion-bg-tertiary', fg: 'text-orion-fg-muted' },
];
