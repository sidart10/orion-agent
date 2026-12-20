'use client'

/**
 * useConnectorOAuth — wires the post-install "Connect your accounts" step to the
 * REAL MCP OAuth singleton (TASK-007).
 *
 * Reuses the existing OAuth IPC (`src/lib/ipc/mcp.ts`) and replicates the proven
 * connect semantics from `src/components/studio/ToolsTab.tsx`:
 *   - `listOAuthStatus()` for the live status snapshot (loaded only when `active`).
 *   - `subscribeOAuthEvents` to refresh on redirect/success/error and clear the
 *     busy state on success/error.
 *   - `startOAuthFlow(serverName)` to begin a flow — the browser is Rust-owned
 *     (we NEVER spawn a browser here). The three flow statuses are handled exactly
 *     like ToolsTab's `handleConnect`.
 *
 * HONESTY INVARIANTS (per docs/architecture/mcp-oauth-singleton-ownership.md +
 * AI-WITH-YOU): "Connected" reflects ONLY a real `status === 'connected'` from the
 * IPC — never optimistic. A connector that is not an OAuth server is EXCLUDED from
 * `oauthConnectors` (it needs no account), so it can never appear as connectable.
 *
 * @module components/marketplace/install-dialog/useConnectorOAuth
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  listOAuthStatus,
  startOAuthFlow,
  disconnectOAuth,
  subscribeOAuthEvents,
  type OAuthStatus,
} from '@/lib/ipc/mcp'
import {
  resolveConnectorOAuth,
  type DisclosureConnector,
  type OAuthConnector,
} from './install-data'

export interface UseConnectorOAuthResult {
  /** OAuth-ELIGIBLE connectors (slug matched a real OAuth server), with serverName + status. */
  oauthConnectors: OAuthConnector[]
  /** Eligible connector slugs whose real status === 'connected' (never faked). */
  connectedSlugs: Set<string>
  /** Slug of the connector currently mid-authorization (browser open / awaiting event). */
  connectingSlug: string | null
  /** Start the OAuth flow for the connector with this slug. */
  connect: (slug: string) => void
  /** Disconnect (revoke + clear) the connector with this slug. */
  disconnect: (slug: string) => void
}

/**
 * @param connectors The plugin's disclosure connectors.
 * @param active Whether the connect step is currently showing. Status is only
 *   loaded/subscribed while `active` — installing/confirm states do no OAuth IPC.
 */
export function useConnectorOAuth(
  connectors: DisclosureConnector[],
  active: boolean,
): UseConnectorOAuthResult {
  const [statuses, setStatuses] = useState<OAuthStatus[]>([])
  const [connectingSlug, setConnectingSlug] = useState<string | null>(null)

  // Guard against setState-after-unmount across the async IPC round-trips.
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const refresh = useCallback(async () => {
    try {
      const list = await listOAuthStatus()
      if (mountedRef.current) setStatuses(list)
    } catch {
      // A failed snapshot leaves the last-known status — the connect step is a
      // best-effort convenience; it must never throw out of the install flow.
    }
  }, [])

  // Load the status snapshot when the connect step becomes active.
  useEffect(() => {
    if (!active) return
    void refresh()
  }, [active, refresh])

  // Subscribe to OAuth lifecycle events while active. Mirrors ToolsTab exactly:
  // onRedirect refreshes (so the backend's transient 'authenticating' hydrates),
  // onSuccess/onError clear the busy state AND refresh.
  useEffect(() => {
    if (!active) return
    let alive = true
    let unsub: (() => void) | undefined
    void subscribeOAuthEvents({
      onRedirect: () => {
        void refresh()
      },
      onSuccess: () => {
        if (mountedRef.current) setConnectingSlug(null)
        void refresh()
      },
      onError: () => {
        if (mountedRef.current) setConnectingSlug(null)
        void refresh()
      },
    }).then((fn) => {
      if (alive) unsub = fn
      else fn() // unmounted/deactivated before the async subscribe resolved.
    })
    return () => {
      alive = false
      unsub?.()
    }
  }, [active, refresh])

  // Derive the eligible connectors + connected slugs from the real status snapshot.
  const { oauthConnectors, connectedSlugs } = resolveConnectorOAuth(
    connectors,
    statuses,
  )

  const connect = useCallback(
    (slug: string) => {
      if (connectingSlug) return // re-entrancy guard (rapid repeat clicks).
      // Resolve the slug → its REAL server name (verbatim casing for the IPC).
      const target = oauthConnectors.find((c) => c.slug === slug)
      if (!target) {
        // Not an OAuth server (shouldn't happen — only eligible rows render a
        // Connect button), so there's nothing to authorize.
        toast.error("That connector doesn't need an account.")
        return
      }
      setConnectingSlug(slug)
      startOAuthFlow(target.serverName)
        .then((status) => {
          if (!mountedRef.current) return
          if (status === 'requires_registered_client') {
            // The endpoint issued no OAuth challenge (e.g. Google's API-gated MCP)
            // — it needs its own registered OAuth client Orion can't supply yet.
            // Terminal: no later success/error event → clear the spinner now.
            toast.error(
              `${target.name} needs its own registered OAuth client — Orion can't sign in to it yet.`,
            )
            setConnectingSlug(null)
          } else if (status === 'already_authorized') {
            // Valid tokens already on disk — no browser, no later event. Clear +
            // refresh so the row flips to "Connected".
            setConnectingSlug(null)
            void refresh()
          }
          // status === 'started': the browser is opening (Rust-owned). KEEP
          // connectingSlug set so the row reads a disabled "Connecting…" through
          // the WHOLE consent flow — startOAuthFlow resolves the instant the
          // browser opens, NOT on completion. subscribeOAuthEvents clears it when
          // the flow actually completes or fails.
        })
        .catch((err) => {
          // Tauri rejects `invoke` with a STRING (the Rust Err), not an Error, so
          // `err instanceof Error` is false — use String(err) so the real cause
          // (timeout / unknown server / browser_launch_failed) is diagnosable.
          const msg = err instanceof Error ? err.message : String(err)
          if (mountedRef.current) {
            toast.error(msg || "Couldn't start sign-in.")
            setConnectingSlug(null)
          }
        })
    },
    [connectingSlug, oauthConnectors, refresh],
  )

  const disconnect = useCallback(
    (slug: string) => {
      const target = oauthConnectors.find((c) => c.slug === slug)
      if (!target) return
      disconnectOAuth(target.serverName)
        .then(() => {
          void refresh()
        })
        .catch((err) => {
          const msg = err instanceof Error ? err.message : String(err)
          if (mountedRef.current) toast.error(msg || "Couldn't disconnect.")
        })
    },
    [oauthConnectors, refresh],
  )

  return {
    oauthConnectors,
    connectedSlugs,
    connectingSlug,
    connect,
    disconnect,
  }
}
