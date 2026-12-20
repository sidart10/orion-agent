/**
 * Browse Catalog
 *
 * Static Browse entries. This list is intentionally empty. Curated rows come
 * from `listMarketplacePlugins()` (`src/lib/ipc/plugins.ts`, sidecar command
 * `plugin_list_marketplace`, backed by `plugins/marketplace-sync.mjs`) in
 * `marketplaceStore.loadBrowseItems`, which merges them ahead of this list; a
 * curated plugin supersedes a static entry with the same id.
 *
 * NOTE: Any future static entry's `id` MUST match the `name` field in
 * installed_plugins.json so `isInstalled` cross-referencing works at runtime.
 */

import type { MarketplaceItem } from './types';

export const BROWSE_CATALOG: MarketplaceItem[] = [];
