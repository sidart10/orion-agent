/**
 * Marketplace Listing → Browse Item Mapper
 *
 * Maps a curated marketplace listing (sidecar `plugin_list_marketplace`) to the
 * unified MarketplaceItem shape the Browse tab renders. The item `id` is the
 * manifest NAME (never dirName) — installed_plugins.json keys entries by name,
 * so the store's isInstalled cross-reference joins on it.
 */

import type { MarketplacePluginListing } from '@/lib/ipc/plugins';
import type { MarketplaceItem } from './types';

/**
 * Convert one curated marketplace listing into a Browse MarketplaceItem.
 * Tolerates missing optional fields (older manifest-index entries).
 */
export function curatedListingToMarketplaceItem(
  listing: MarketplacePluginListing,
): MarketplaceItem {
  return {
    id: listing.name,
    kind: 'plugin',
    name: listing.name,
    description: listing.description ?? '',
    creator: { name: listing.author ?? 'Orion' },
    pricing: { display: 'FREE', priceCents: 0, variant: 'free' },
    installCount: 0,
    categories: [],
    keywords: listing.keywords ?? [],
    version: listing.version,
    isInstalled: false,
    isFeatured: true,
    marketplace: 'orion-official',
    dirName: listing.dirName,
    sourceKind: 'curated-marketplace',
    installState: 'installable',
    agentCount: listing.agentCount ?? 0,
    skillCount: listing.skillCount ?? 0,
    connectorCount: listing.connectorCount ?? 0,
  };
}
