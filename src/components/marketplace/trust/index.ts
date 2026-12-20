/**
 * Marketplace trust + logo primitives (P4 plugin-trust model → v3 visuals).
 *
 * Shared, design-token-mapped presentational components consumed by the four
 * marketplace surfaces (browse / installed / detail / dialogs). Pure props in →
 * JSX out — no data fetching, no IPC.
 *
 * Import from the marketplace barrel:
 *   import { VerifiedChip, ConnectorLogoCluster } from "@/components/marketplace";
 *
 * @module components/marketplace/trust
 */

export {
  VerifiedChip,
  UnverifiedSourceChip,
  SourceTypeChip,
} from "./TrustChips";
export type {
  VerifiedChipProps,
  UnverifiedSourceChipProps,
  SourceTypeChipProps,
  PluginSourceType,
} from "./TrustChips";

export { PinnedShaPill, ShaAdvance, shortSha } from "./PinnedShaPill";
export type { PinnedShaPillProps, ShaAdvanceProps } from "./PinnedShaPill";

export { IntegrityBadge } from "./IntegrityBadge";
export type { IntegrityBadgeProps } from "./IntegrityBadge";

export { ContributionSummary } from "./ContributionSummary";
export type { ContributionSummaryProps } from "./ContributionSummary";

export { ConnectorLogoCluster } from "./ConnectorLogoCluster";
export type {
  ConnectorLogoClusterProps,
  ConnectorLogoItem,
} from "./ConnectorLogoCluster";
