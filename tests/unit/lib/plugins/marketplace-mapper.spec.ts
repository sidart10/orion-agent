/**
 * Marketplace Mapper Tests
 *
 * Maps curated marketplace listings (sidecar plugin_list_marketplace) to the
 * Browse tab's MarketplaceItem shape.
 *
 * @see src/lib/plugins/marketplace-mapper.ts
 */

import { describe, it, expect } from 'vitest';
import { curatedListingToMarketplaceItem } from '@/lib/plugins/marketplace-mapper';
import { marketplaceCanInstall, marketplaceSourceKind } from '@/lib/plugins/marketplace-item-state';
import type { MarketplacePluginListing } from '@/lib/ipc/plugins';

const FULL_LISTING: MarketplacePluginListing = {
  name: 'productivity-suite',
  dirName: 'productivity',
  description: 'Email triage and calendar management',
  version: '1.2.0',
  author: 'Orion Team',
  keywords: ['email', 'calendar'],
  agentCount: 2,
  skillCount: 3,
  commandCount: 1,
};

describe('curatedListingToMarketplaceItem', () => {
  it('uses the manifest name as id (never dirName) so isInstalled cross-ref works', () => {
    const item = curatedListingToMarketplaceItem(FULL_LISTING);

    expect(item.id).toBe('productivity-suite');
    expect(item.id).not.toBe(item.dirName);
    expect(item.dirName).toBe('productivity');
  });

  it('maps all enriched fields', () => {
    const item = curatedListingToMarketplaceItem(FULL_LISTING);

    expect(item.kind).toBe('plugin');
    expect(item.name).toBe('productivity-suite');
    expect(item.description).toBe('Email triage and calendar management');
    expect(item.creator).toEqual({ name: 'Orion Team' });
    expect(item.keywords).toEqual(['email', 'calendar']);
    expect(item.version).toBe('1.2.0');
    expect(item.marketplace).toBe('orion-official');
    expect(item.agentCount).toBe(2);
    expect(item.skillCount).toBe(3);
    expect(item.isFeatured).toBe(true);
    expect(item.isInstalled).toBe(false);
    expect(item.installCount).toBe(0);
    expect(item.categories).toEqual([]);
  });

  it('produces an installable free item (pricing must not gate install)', () => {
    const item = curatedListingToMarketplaceItem(FULL_LISTING);

    expect(item.pricing).toEqual({ display: 'FREE', priceCents: 0, variant: 'free' });
    expect(item.sourceKind).toBe('curated-marketplace');
    expect(item.installState).toBe('installable');
    expect(marketplaceSourceKind(item)).toBe('curated-marketplace');
    expect(marketplaceCanInstall(item)).toBe(true);
  });

  it('tolerates missing optional fields', () => {
    const item = curatedListingToMarketplaceItem({ name: 'bare', dirName: 'bare-dir' });

    expect(item.id).toBe('bare');
    expect(item.description).toBe('');
    expect(item.creator).toEqual({ name: 'Orion' });
    expect(item.keywords).toEqual([]);
    expect(item.version).toBeUndefined();
    expect(item.agentCount).toBe(0);
    expect(item.skillCount).toBe(0);
    expect(item.connectorCount).toBe(0);
    expect(marketplaceCanInstall(item)).toBe(true);
  });
});
