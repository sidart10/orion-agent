'use client';

import type { MarketplaceItem } from '@/lib/plugins/types';
import { Button } from '@/components/ui/button';
import {
  marketplaceActionLabel,
  marketplaceCanInstall,
  marketplaceCanUseGithubInstall,
} from '@/lib/plugins/marketplace-item-state';
import { useMemo, useState } from 'react';
import { InstallDialogFlow, type GithubInstallSource } from './install-dialog';
import { parseGithubInput } from './GithubInstallInput';

interface PreInstallSidebarProps {
  item: MarketplaceItem;
}

/**
 * Pre-install sidebar for the marketplace detail page.
 *
 * Renders the price / CTA / requirements / creator rail. The "Install" CTA opens
 * the multi-state install dialog flow (TASK-006 — the trust hero): install +
 * capability disclosure → progress (real cliDependencyResults) → connect accounts.
 * Dialog visibility is LOCAL component state, never the store.
 *
 * Trust is provenance, not popularity (mirrors MarketplaceItemCard). Curated
 * marketplace rows install via the marketplace path; explicit GitHub rows use
 * the unverified GitHub path.
 *
 * Props signature is intentionally STABLE (`{ item }`) so its caller
 * (PreInstallDetail) keeps compiling.
 */
export function PreInstallSidebar({ item }: PreInstallSidebarProps) {
  const [flowOpen, setFlowOpen] = useState(false);

  // Curated marketplace item → verified marketplace install (no githubSource).
  // Explicit community / github item → unverified github source derived from
  // its id (the documented owner/repo identity).
  const githubSource = useMemo<GithubInstallSource | undefined>(() => {
    if (!marketplaceCanUseGithubInstall(item)) return undefined;
    const parsed = parseGithubInput(item.id);
    return { repo: parsed?.repo ?? item.id, ref: parsed?.ref };
  }, [item]);

  const canInstall = marketplaceCanInstall(item);
  const actionLabel = marketplaceActionLabel(item);

  return (
    <div className="flex-[35] min-w-[280px]">
      <div className="sticky top-10 space-y-4">
        {/* Price */}
        <div className="border border-orion-border bg-orion-surface p-6">
          <p className="text-3xl font-serif text-orion-fg mb-1">{item.pricing.display}</p>
          {item.pricing.variant === 'free' && (
            <p className="text-[11px] text-orion-fg-muted">Included with Orion</p>
          )}
        </div>

        {/* CTA buttons */}
        <Button
          variant="default"
          className="w-full"
          onClick={() => setFlowOpen(true)}
          disabled={!canInstall}
        >
          {actionLabel === 'Install' ? 'Install Now' : actionLabel}
        </Button>

        {/* Requirements */}
        <div className="border border-orion-border p-4">
          <p className="text-[10px] uppercase tracking-wider text-orion-fg-subtle font-semibold mb-2">
            Requirements
          </p>
          <ul className="space-y-1.5">
            <li className="text-xs text-orion-fg-muted">Orion Agent v1.0+</li>
            {item.connectorCount && item.connectorCount > 0 && (
              <li className="text-xs text-orion-fg-muted">
                {item.connectorCount} service connections
              </li>
            )}
          </ul>
        </div>

        {/* Created By */}
        <div className="border border-orion-border p-4">
          <p className="text-[10px] uppercase tracking-wider text-orion-fg-subtle font-semibold mb-3">
            Created By
          </p>
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 bg-orion-gold/20 flex items-center justify-center rounded-dot">
              <span className="text-xs font-bold text-orion-gold">
                {item.creator.name.charAt(0).toUpperCase()}
              </span>
            </div>
            <span className="text-sm text-orion-gold font-medium">{item.creator.name}</span>
          </div>
        </div>
      </div>

      {/* The install / permission / update dialog flow (TASK-006). For a
          community/github item we pass the derived githubSource so the dialog
          renders Unverified (opt-in seam) + installs via the github path. */}
      {flowOpen && canInstall && (
        <InstallDialogFlow
          item={item}
          open={flowOpen}
          onClose={() => setFlowOpen(false)}
          githubSource={githubSource}
        />
      )}
    </div>
  );
}
