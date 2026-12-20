import { describe, expect, it } from 'vitest'
import { BROWSE_CATALOG } from '@/lib/plugins/browse-catalog'
import {
  marketplaceActionLabel,
  marketplaceCanInstall,
  marketplaceCanUseGithubInstall,
  marketplaceSourceKind,
} from '@/lib/plugins/marketplace-item-state'
import type { MarketplaceItem } from '@/lib/plugins/types'

describe('plugin browse catalog', () => {
  it('is intentionally empty until Browse is wired to the synced marketplace repo', () => {
    // Non-installable discovery lanes (300 registry candidates + 2 hosted-provider
    // cards) were removed 2026-07-12. Browse renders an honest empty state plus
    // the BYO GitHub install path instead of fabricated entries.
    expect(BROWSE_CATALOG).toEqual([])
  })

  it('preserves the explicit GitHub install path only for GitHub rows', () => {
    const githubItem: MarketplaceItem = {
      id: 'owner/repo',
      kind: 'plugin',
      name: 'GitHub plugin',
      description: 'Community plugin',
      creator: { name: 'Community' },
      pricing: { display: 'FREE', priceCents: 0, variant: 'free' },
      installCount: 0,
      categories: ['all', 'development'],
      keywords: ['github'],
      isInstalled: false,
      isFeatured: false,
      sourceKind: 'github',
      installState: 'installable',
    }

    expect(marketplaceSourceKind(githubItem)).toBe('github')
    expect(marketplaceCanInstall(githubItem)).toBe(true)
    expect(marketplaceCanUseGithubInstall(githubItem)).toBe(true)
    expect(marketplaceActionLabel(githubItem)).toBe('Install')
  })

  it('keeps curated marketplace rows on the verified marketplace install path', () => {
    const curatedItem: MarketplaceItem = {
      id: 'productivity',
      kind: 'plugin',
      name: 'Productivity',
      description: 'Curated plugin',
      creator: { name: 'Orion' },
      pricing: { display: 'FREE', priceCents: 0, variant: 'free' },
      installCount: 0,
      categories: ['all', 'productivity'],
      keywords: ['email'],
      isInstalled: false,
      isFeatured: true,
      marketplace: 'orion-marketplace',
    }

    expect(marketplaceSourceKind(curatedItem)).toBe('curated-marketplace')
    expect(marketplaceCanInstall(curatedItem)).toBe(true)
    expect(marketplaceCanUseGithubInstall(curatedItem)).toBe(false)
    expect(marketplaceActionLabel(curatedItem)).toBe('Install')
  })
})
