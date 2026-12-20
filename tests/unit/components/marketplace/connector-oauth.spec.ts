/**
 * resolveConnectorOAuth — pure mapping from a plugin's disclosure connectors +
 * a live OAuth status snapshot to the connect-step view.
 *
 * Asserts the honesty invariants (TASK-007):
 *   - Only connectors whose slug matches a real OAuth server are ELIGIBLE.
 *   - Matching is CASE-INSENSITIVE (slug `notion` ⇄ server `"Notion"`).
 *   - A connector with no matching OAuth server is EXCLUDED (needs no account).
 *   - An OAuth server that isn't a plugin connector never appears.
 *   - `connectedSlugs` contains a slug ONLY when its real status === 'connected'.
 *   - The eligible row carries the REAL `serverName` (verbatim casing) for IPC.
 *
 * @see src/components/marketplace/install-dialog/install-data.ts
 */

import { describe, it, expect } from 'vitest'
import {
  resolveConnectorOAuth,
  type DisclosureConnector,
} from '@/components/marketplace/install-dialog/install-data'
import type { OAuthStatus } from '@/lib/ipc/mcp'

describe('resolveConnectorOAuth', () => {
  const connectors: DisclosureConnector[] = [
    { slug: 'github', name: 'GitHub' },
    { slug: 'notion', name: 'Notion' },
    { slug: 'made-up-tool', name: 'Made Up Tool' },
  ]

  const statuses: OAuthStatus[] = [
    { server: 'github', status: 'needs_auth' },
    { server: 'Notion', status: 'connected' }, // note the capital N — case-insensitive match
    { server: 'slack', status: 'needs_auth' }, // an OAuth server that is NOT a plugin connector
  ]

  it('includes only connectors whose slug matches an OAuth server (case-insensitive)', () => {
    const { oauthConnectors } = resolveConnectorOAuth(connectors, statuses)
    const slugs = oauthConnectors.map((c) => c.slug).sort()
    // github (exact) + notion (via case-insensitive "Notion") are eligible.
    expect(slugs).toEqual(['github', 'notion'])
  })

  it('excludes a connector that is not an OAuth server', () => {
    const { oauthConnectors } = resolveConnectorOAuth(connectors, statuses)
    expect(oauthConnectors.some((c) => c.slug === 'made-up-tool')).toBe(false)
  })

  it('never surfaces an OAuth server that is not a plugin connector', () => {
    const { oauthConnectors } = resolveConnectorOAuth(connectors, statuses)
    expect(oauthConnectors.some((c) => c.slug === 'slack')).toBe(false)
    expect(oauthConnectors.some((c) => c.serverName === 'slack')).toBe(false)
  })

  it('connectedSlugs reflects only the real connected status', () => {
    const { connectedSlugs } = resolveConnectorOAuth(connectors, statuses)
    // Notion is the only 'connected' one; github is 'needs_auth'.
    expect([...connectedSlugs]).toEqual(['notion'])
    expect(connectedSlugs.has('github')).toBe(false)
  })

  it('annotates the eligible connector with the REAL serverName (verbatim casing)', () => {
    const { oauthConnectors } = resolveConnectorOAuth(connectors, statuses)
    const notion = oauthConnectors.find((c) => c.slug === 'notion')
    const github = oauthConnectors.find((c) => c.slug === 'github')
    // The slug is lowercase 'notion' but the IPC server name keeps its casing.
    expect(notion?.serverName).toBe('Notion')
    expect(notion?.status).toBe('connected')
    expect(github?.serverName).toBe('github')
    expect(github?.status).toBe('needs_auth')
  })

  it('preserves connector display fields (name/category) on the eligible row', () => {
    const withCategory: DisclosureConnector[] = [
      { slug: 'github', name: 'GitHub', category: 'Dev' },
    ]
    const { oauthConnectors } = resolveConnectorOAuth(withCategory, statuses)
    expect(oauthConnectors[0]).toMatchObject({
      slug: 'github',
      name: 'GitHub',
      category: 'Dev',
      serverName: 'github',
      status: 'needs_auth',
    })
  })

  it('returns empty results for empty connectors', () => {
    const { oauthConnectors, connectedSlugs } = resolveConnectorOAuth([], statuses)
    expect(oauthConnectors).toEqual([])
    expect(connectedSlugs.size).toBe(0)
  })

  it('returns empty results for empty statuses (nothing eligible)', () => {
    const { oauthConnectors, connectedSlugs } = resolveConnectorOAuth(connectors, [])
    expect(oauthConnectors).toEqual([])
    expect(connectedSlugs.size).toBe(0)
  })

  it('handles both inputs empty', () => {
    const { oauthConnectors, connectedSlugs } = resolveConnectorOAuth([], [])
    expect(oauthConnectors).toEqual([])
    expect(connectedSlugs.size).toBe(0)
  })

  it('matches an uppercase connector slug against a lowercase server', () => {
    const upper: DisclosureConnector[] = [{ slug: 'GitHub', name: 'GitHub' }]
    const { oauthConnectors, connectedSlugs } = resolveConnectorOAuth(upper, statuses)
    expect(oauthConnectors).toHaveLength(1)
    expect(oauthConnectors[0].serverName).toBe('github') // verbatim server casing
    // connectedSlugs uses the CONNECTOR's slug verbatim (the set is keyed by what
    // the connect step's `connectedSlugs.has(c.slug)` will look up).
    expect(connectedSlugs.size).toBe(0) // github is needs_auth, not connected
  })
})
