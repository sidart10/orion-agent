/**
 * Honest data derivation for the install-dialog flow.
 *
 * The browse-time `MarketplaceItem` only carries COUNTS (agentCount / skillCount
 * / connectorCount) — not the per-item connector list. The richer `ConnectorEntry[]`
 * lives on `AgentPackDetail.connectors` and is passed into the flow as an optional
 * prop. These helpers map whatever real data we have into the shapes the dialog
 * sub-components render — and NEVER fabricate connectors/names that weren't given.
 *
 * @module components/marketplace/install-dialog/install-data
 */

import type { ConnectorEntry } from '@/lib/plugins/types'
import type { ConnectorLogoItem } from '@/components/marketplace/trust'
import type { OAuthStatus } from '@/lib/ipc/mcp'
import { connectorSlug } from '@/components/marketplace/connector-slug'

/** A connector the plugin wires, with its access scope, for the disclosure + connect step. */
export interface DisclosureConnector {
  /** Logo-resolution slug (case-insensitive). */
  slug: string
  /** Human label (the included tool / category name). */
  name: string
  /** Category label (e.g. "Support", "CRM") — shown as the secondary line when present. */
  category?: string
}

/**
 * An OAuth-ELIGIBLE connector: a {@link DisclosureConnector} whose slug matched a
 * real OAuth MCP server, annotated with the actual `serverName` (the verbatim
 * `OAuthStatus.server` string) to call the OAuth IPC with, and its live status.
 */
export interface OAuthConnector extends DisclosureConnector {
  /**
   * The REAL OAuth server name (verbatim from `OAuthStatus.server`) — pass THIS,
   * not the slug, to `startOAuthFlow`/`disconnectOAuth`. The slug matches the
   * server name case-insensitively (e.g. slug `notion` ⇄ server `"Notion"`), so
   * the casing of the actual IPC argument must come from the status, not the slug.
   */
  serverName: string
  /** The live OAuth status for this server (verbatim from the IPC). */
  status: OAuthStatus['status']
}

/** The connect-step view derived from real OAuth status — see {@link resolveConnectorOAuth}. */
export interface ConnectorOAuthResolution {
  /**
   * The subset of `connectors` that ARE OAuth servers (slug matched a status
   * server, case-insensitively), each annotated with its real `serverName` +
   * live `status`. Connectors that are NOT OAuth servers are EXCLUDED — they
   * need no account, so the honest connect step never shows them as connectable.
   */
  oauthConnectors: OAuthConnector[]
  /** The eligible connector slugs whose matched status === `'connected'`. */
  connectedSlugs: Set<string>
}

/**
 * PURE mapping from a plugin's disclosure connectors + a snapshot of OAuth status
 * to the connect-step view. No IPC, no React — unit-testable in isolation.
 *
 * Matching is CASE-INSENSITIVE on the connector slug vs the OAuth server name:
 * `listOAuthStatus()` keys servers exactly as `connectorSlug()` produces them,
 * except for casing (e.g. Notion is returned as `"Notion"` while its slug is
 * `notion`). A connector is "eligible" iff its lowercased slug equals some
 * lowercased `status.server`. Non-matching connectors are dropped (they need no
 * external account — showing them as connectable would be dishonest).
 *
 * `connectedSlugs` contains an eligible connector's slug ONLY when its matched
 * status is literally `'connected'` — never optimistic, always the real IPC truth.
 */
export function resolveConnectorOAuth(
  connectors: DisclosureConnector[],
  statuses: OAuthStatus[],
): ConnectorOAuthResolution {
  // Index statuses by lowercased server name for case-insensitive lookup.
  const byLowerServer = new Map<string, OAuthStatus>()
  for (const s of statuses) {
    byLowerServer.set(s.server.toLowerCase(), s)
  }

  const oauthConnectors: OAuthConnector[] = []
  const connectedSlugs = new Set<string>()

  for (const c of connectors) {
    const match = byLowerServer.get(c.slug.toLowerCase())
    if (!match) continue // not an OAuth server → not connectable, excluded.
    oauthConnectors.push({
      ...c,
      serverName: match.server, // verbatim casing for the IPC call.
      status: match.status,
    })
    if (match.status === 'connected') {
      connectedSlugs.add(c.slug)
    }
  }

  return { oauthConnectors, connectedSlugs }
}

/**
 * Derive a logo slug from a connector's included-tool name.
 *
 * Re-exports the SINGLE canonical {@link connectorSlug} (in `connector-slug.ts`)
 * so the install dialog and the detail sections produce IDENTICAL slugs — e.g.
 * "Google Calendar" → "google-calendar" (the form the ConnectorLogo resolver
 * knows). Unknown names fall back to a monogram tile downstream — never a
 * fabricated brand mark.
 */
export function slugForConnector(name: string): string {
  return connectorSlug(name)
}

/**
 * Map a plugin's real `ConnectorEntry[]` into the disclosure connector shape.
 * Returns [] when no connectors are known (the dialog then shows the honest
 * "Built-in tools — no external accounts" note instead of inventing logos).
 */
export function toDisclosureConnectors(
  connectors: ConnectorEntry[] | undefined,
): DisclosureConnector[] {
  if (!connectors || connectors.length === 0) return []
  return connectors.map((c) => ({
    slug: slugForConnector(c.included || c.category),
    name: c.included || c.category,
    category: c.category,
  }))
}

/** Map disclosure connectors to the {@link ConnectorLogoItem} shape for ConnectorLogoCluster. */
export function toLogoItems(connectors: DisclosureConnector[]): ConnectorLogoItem[] {
  return connectors.map((c) => ({ slug: c.slug, name: c.name }))
}
