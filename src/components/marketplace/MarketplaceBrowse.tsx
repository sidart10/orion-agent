'use client';

import { useEffect, useMemo, useState } from 'react';
import { useMarketplaceStore } from '@/stores/marketplaceStore';
import type { MarketplaceItem } from '@/lib/plugins/types';
import { marketplaceSourceKind } from '@/lib/plugins/marketplace-item-state';
import { MarketplaceHeader } from './MarketplaceHeader';
import { InstalledTab } from './InstalledTab';
import { CategoryPills, type BrowseTypeFilter } from './CategoryPills';
import { GithubInstallInput } from './GithubInstallInput';
import { FeaturedSection } from './FeaturedSection';
import { SectionGrid } from './SectionGrid';
import { ComingSoonSection, BrowseEmptyState } from './BrowseExtras';

/** Search-glass icon. */
function SearchIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="w-[13px] h-[13px] text-orion-fg-subtle shrink-0"
      aria-hidden="true"
    >
      <circle cx="11" cy="11" r="8" />
      <path d="M21 21l-4.3-4.3" />
    </svg>
  );
}

/**
 * Does an item satisfy the UI-local contribution-type filter? "Plugins" =
 * plugin-kind items; "Agents"/"Skills"/"Connectors" = items that contribute at
 * least one of that thing. This is a local filter (never touches the store's
 * `activeCategory`).
 */
function matchesTypeFilter(item: MarketplaceItem, filter: BrowseTypeFilter): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'plugins':
      return item.kind === 'plugin';
    case 'agents':
      return (item.agentCount ?? 0) > 0;
    case 'skills':
      return item.kind === 'skill' || (item.skillCount ?? 0) > 0;
    case 'connectors':
      return (item.connectorCount ?? 0) > 0;
    default:
      return true;
  }
}

/** Verified/curated = synced from a marketplace. */
function isCurated(item: MarketplaceItem): boolean {
  return marketplaceSourceKind(item) === 'curated-marketplace';
}

function isCommunityGithub(item: MarketplaceItem): boolean {
  return marketplaceSourceKind(item) === 'github';
}

export function MarketplaceBrowse() {
  const activeTab = useMarketplaceStore((s) => s.activeTab);
  const loadPlugins = useMarketplaceStore((s) => s.loadPlugins);
  const loadBrowseItems = useMarketplaceStore((s) => s.loadBrowseItems);

  // Browse tab state — subscribe to stable refs, compute via useMemo
  // (useShallow + filteredBrowseItems() causes infinite loop because .filter() creates new arrays)
  const browseLoading = useMarketplaceStore((s) => s.browseLoading);
  const browseItems = useMarketplaceStore((s) => s.browseItems);
  const selectBrowseItem = useMarketplaceStore((s) => s.selectBrowseItem);
  const searchQuery = useMarketplaceStore((s) => s.searchQuery);
  const setSearchQuery = useMarketplaceStore((s) => s.setSearchQuery);
  const browseError = useMarketplaceStore((s) => s.browseError);

  // Contribution-type filter is UI-local (the pills filter by type, not
  // by the legacy BrowseCategory taxonomy the store holds).
  const [typeFilter, setTypeFilter] = useState<BrowseTypeFilter>('all');

  const { curated, community } = useMemo(() => {
    let filtered = browseItems.filter((item) => matchesTypeFilter(item, typeFilter));
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      filtered = filtered.filter(
        (item) =>
          item.name.toLowerCase().includes(q) ||
          item.description.toLowerCase().includes(q) ||
          item.keywords.some((k) => k.toLowerCase().includes(q)) ||
          item.creator.name.toLowerCase().includes(q),
      );
    }
    return {
      curated: filtered.filter(isCurated),
      community: filtered.filter(isCommunityGithub),
    };
  }, [browseItems, typeFilter, searchQuery]);

  useEffect(() => {
    loadPlugins();
  }, [loadPlugins]);
  useEffect(() => {
    if (activeTab === 'browse') loadBrowseItems();
  }, [activeTab, loadBrowseItems]);

  const isEmpty = curated.length === 0 && community.length === 0;

  return (
    <div className="px-12 py-11 max-w-[1280px] mx-auto">
      <MarketplaceHeader />

      {activeTab === 'installed' && <InstalledTab />}

      {activeTab === 'browse' && (
        <>
          {/* Bring your own (GitHub) — first-class but secondary to curated */}
          <div className="mb-10">
            <GithubInstallInput />
          </div>

          {/* Toolbar: type pills + search */}
          <div className="flex items-center gap-2.5 flex-wrap mb-6">
            <CategoryPills active={typeFilter} onChange={setTypeFilter} />
            <div className="ml-auto flex items-center gap-2 rounded-card bg-orion-bg-tertiary border border-orion-border px-3 py-1.5 min-w-[240px]">
              <SearchIcon />
              <input
                type="text"
                placeholder="Search by name or capability..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="flex-1 bg-transparent border-none outline-hidden text-[12px] text-orion-fg placeholder:text-orion-fg-faint"
                data-testid="marketplace-search"
              />
            </div>
          </div>

          {/* Loading */}
          {browseLoading && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
              {[1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="rounded-10 border border-orion-border bg-orion-bg-secondary p-5 animate-pulse h-56"
                />
              ))}
            </div>
          )}

          {/* Error state */}
          {browseError && (
            <div className="rounded-card bg-orion-error/10 border border-orion-error/30 px-4 py-3">
              <p className="text-sm text-orion-error">{browseError}</p>
              <button onClick={loadBrowseItems} className="text-xs text-orion-error underline mt-1">
                Retry
              </button>
            </div>
          )}

          {/* Content */}
          {!browseLoading && !browseError && (
            <>
              {isEmpty ? (
                <BrowseEmptyState searching={Boolean(searchQuery)} query={searchQuery} />
              ) : (
                <>
                  {/* Curated (verified) — the trustworthy default, shown first */}
                  <FeaturedSection items={curated} onSelect={selectBrowseItem} />

                  {/* Community (GitHub) — unverified, user owns the trust call */}
                  <SectionGrid
                    kind="plugin"
                    items={community}
                    onSelect={selectBrowseItem}
                    label="Community · GitHub"
                    sublabel="Plugins from public GitHub repos. Orion can't verify these publishers — each is pinned to a commit, and you review what it accesses before installing."
                  />
                </>
              )}

              {/* Coming soon — muted verticals, no install (honest forward signal) */}
              <ComingSoonSection />
            </>
          )}
        </>
      )}
    </div>
  );
}
