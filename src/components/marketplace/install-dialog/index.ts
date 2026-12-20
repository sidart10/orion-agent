/**
 * Marketplace install / permission / update dialog flow (P4 — the trust hero).
 *
 * The five-state install dialog flow + its sub-components. Local component state
 * only (no store). Renders for the ACTUAL plugin being installed and surfaces
 * real server-side outcomes (cliDependencyResults, connector status) honestly.
 *
 * @module components/marketplace/install-dialog
 */

export { InstallDialogFlow } from './InstallDialogFlow'
export type {
  InstallDialogFlowProps,
  GithubInstallSource,
} from './InstallDialogFlow'

export { InstallConfirmDialog } from './InstallConfirmDialog'
export type { InstallConfirmDialogProps } from './InstallConfirmDialog'

export { UpdateConfirmDialog } from './UpdateConfirmDialog'
export type { UpdateConfirmDialogProps, ChangelogGroup } from './UpdateConfirmDialog'

export { InstallProgress } from './InstallProgress'
export type { InstallProgressProps } from './InstallProgress'

export { ConnectAccountsStep } from './ConnectAccountsStep'
export type { ConnectAccountsStepProps } from './ConnectAccountsStep'

export { UnverifiedOptIn } from './UnverifiedOptIn'

export {
  toDisclosureConnectors,
  toLogoItems,
  slugForConnector,
  resolveConnectorOAuth,
} from './install-data'
export type {
  DisclosureConnector,
  OAuthConnector,
  ConnectorOAuthResolution,
} from './install-data'

export { useConnectorOAuth } from './useConnectorOAuth'
export type { UseConnectorOAuthResult } from './useConnectorOAuth'
