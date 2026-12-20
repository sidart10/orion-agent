import type { MarketplaceItem, MarketplaceSourceKind } from './types';

export function marketplaceSourceKind(item: MarketplaceItem): MarketplaceSourceKind {
  if (item.sourceKind) return item.sourceKind;
  if (item.marketplace) return 'curated-marketplace';
  return 'github';
}

export function marketplaceSourceChip(item: MarketplaceItem): string {
  switch (marketplaceSourceKind(item)) {
    case 'curated-marketplace':
      return 'marketplace';
    case 'github':
    default:
      return 'github';
  }
}

export function marketplaceVerified(item: MarketplaceItem): boolean {
  return marketplaceSourceKind(item) === 'curated-marketplace';
}

export function marketplaceCanUseGithubInstall(item: MarketplaceItem): boolean {
  return marketplaceSourceKind(item) === 'github' && !item.marketplace;
}

export function marketplaceCanInstall(item: MarketplaceItem): boolean {
  if (item.isInstalled) return false;
  if (item.pricing.variant === 'coming-soon') return false;
  return item.installState !== 'coming_soon';
}

export function marketplaceActionLabel(item: MarketplaceItem): string {
  if (item.isInstalled) return 'Installed';
  if (item.installState === 'coming_soon' || item.pricing.variant === 'coming-soon') {
    return 'Coming Soon';
  }
  return 'Install';
}
