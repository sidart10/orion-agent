'use client'

/**
 * InstallDialogFlow — the marketplace install / permission / update hero flow.
 *
 * A single component that owns the LOCAL dialog state machine (useState, NOT the
 * store) and drives the five dialog states off the real `item` + the real
 * install/update IPC:
 *
 *   confirm → installing → connect → (done)
 *   update  → installing → (done)        [for the update entry-point]
 *
 * State → real data/IPC mapping:
 *   1. confirm (verified)   → `installFromMarketplace(item.marketplace, item.dirName)`
 *   2. confirm (unverified) → `installPluginGithub(repo, ref, undefined, true)` after
 *                             the explicit `allowUnverifiedSource` opt-in.
 *   3. update               → `updatePlugin(name, true)` (the user-owned pin advance).
 *   4. installing           → renders the install result's REAL `cliDependencyResults`
 *                             (installed / failed / deferred — never faked).
 *   5. connect              → lists the OAuth-ELIGIBLE connectors (slug matched a
 *                             real OAuth MCP server) and wires each Connect button
 *                             to the REAL MCP OAuth singleton via `useConnectorOAuth`
 *                             (TASK-007). "Connected" reflects the live IPC status
 *                             only — never faked. Browser-open is Rust-owned.
 *
 * The dialog is opened by the parent (PreInstallSidebar) via `open`/`onClose`.
 * Connectors for the disclosure + connect step come from the optional
 * `connectors` prop (real `ConnectorEntry[]` from AgentPackDetail when available);
 * when absent, the disclosure simply omits the connector rows — never invents them.
 *
 * @module components/marketplace/install-dialog/InstallDialogFlow
 */

import { useCallback, useMemo, useState } from 'react'
import { toast } from 'sonner'
import type { MarketplaceItem, ConnectorEntry } from '@/lib/plugins/types'
import {
  installFromMarketplace,
  installPluginGithub,
  updatePlugin,
  type InstalledPluginResult,
  type PluginCliDependencyResult,
} from '@/lib/ipc/plugins'
import { useMarketplaceStore } from '@/stores/marketplaceStore'
import { InstallConfirmDialog } from './InstallConfirmDialog'
import { UpdateConfirmDialog, type ChangelogGroup } from './UpdateConfirmDialog'
import { InstallProgress } from './InstallProgress'
import { ConnectAccountsStep } from './ConnectAccountsStep'
import { toDisclosureConnectors } from './install-data'
import { useConnectorOAuth } from './useConnectorOAuth'

/** Which dialog state is currently showing. */
type FlowState = 'confirm' | 'update' | 'installing' | 'connect' | 'closed'

/** An optional explicit github source (for the unverified-install + update flows). */
export interface GithubInstallSource {
  /** owner/repo. */
  repo: string
  /** Optional git ref (branch/tag/sha). */
  ref?: string
  /** Pre-resolved short SHA, when known. */
  pinnedSha?: string
}

export interface InstallDialogFlowProps {
  /** The plugin being installed (real browse item). */
  item: MarketplaceItem
  /** Whether the flow dialog is open. */
  open: boolean
  /** Close the flow (returns control to the parent). */
  onClose: () => void
  /**
   * Real connector entries (from AgentPackDetail.connectors) when available. Drives
   * the disclosure + connect-accounts rows. Absent → connector rows are omitted
   * (never fabricated).
   */
  connectors?: ConnectorEntry[]
  /**
   * Optional explicit github source. When present, the confirm dialog renders the
   * UNVERIFIED variant (provenance banner + opt-in) and installs via
   * `installPluginGithub(..., allowUnverifiedSource)`. When absent, the marketplace
   * install path is used (verified curated).
   */
  githubSource?: GithubInstallSource
  /**
   * Start the flow in "update" mode (state 3) using this descriptor. The parent
   * obtains it from a prior `updatePlugin(name, false)` call (P4-b updateAvailable).
   */
  updateDescriptor?: {
    fromSha: string
    toSha: string
    pushedWhen?: string
    changelog?: ChangelogGroup[]
    unverified?: boolean
  }
}

export function InstallDialogFlow({
  item,
  open,
  onClose,
  connectors,
  githubSource,
  updateDescriptor,
}: InstallDialogFlowProps) {
  const loadPlugins = useMarketplaceStore((s) => s.loadPlugins)

  const initialState: FlowState = updateDescriptor ? 'update' : 'confirm'
  const [state, setState] = useState<FlowState>(initialState)
  const [busy, setBusy] = useState(false)
  const [errored, setErrored] = useState(false)
  const [cliResults, setCliResults] = useState<PluginCliDependencyResult[]>([])

  const verified = !githubSource
  const disclosureConnectors = useMemo(
    () => toDisclosureConnectors(connectors),
    [connectors],
  )

  // Wire the connect step to the REAL MCP OAuth singleton. Only active while the
  // connect step is showing — installing/confirm states do no OAuth IPC. The hook
  // exposes ONLY the OAuth-eligible connectors (slug matched a real OAuth server);
  // non-OAuth connectors are excluded (they need no account). "Connected" reflects
  // the live IPC status only, never a faked/optimistic state.
  const oauth = useConnectorOAuth(disclosureConnectors, state === 'connect')

  const origin = githubSource
    ? `github.com/${githubSource.repo}`
    : 'Curated marketplace'
  const pinnedSha = githubSource?.pinnedSha ?? undefined

  // The flow dialog is closed when the parent closes it OR after the user finishes.
  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (!next) {
        setState('closed')
        onClose()
      }
    },
    [onClose],
  )

  // ── Install (state 1/2 → 4) ────────────────────────────────────────────────
  const runInstall = useCallback(
    async (opts: { allowUnverifiedSource: boolean }) => {
      setBusy(true)
      setErrored(false)
      setCliResults([])
      setState('installing')
      try {
        let result: InstalledPluginResult
        if (githubSource) {
          result = await installPluginGithub(
            githubSource.repo,
            githubSource.ref,
            undefined,
            opts.allowUnverifiedSource,
          )
        } else {
          if (!item.marketplace || !item.dirName) {
            throw new Error('Missing marketplace coordinates for this plugin')
          }
          result = await installFromMarketplace(item.marketplace, item.dirName)
        }
        // Surface the REAL per-dependency outcomes honestly.
        setCliResults(result.cliDependencyResults ?? [])
        await loadPlugins()
        setBusy(false)
        // Advance to the connect step if there are accounts to authorize;
        // otherwise finish (nothing to connect).
        if (disclosureConnectors.length > 0) {
          setState('connect')
        } else {
          toast.success(`Installed "${result.name}"`)
          setState('closed')
          onClose()
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unknown error'
        setErrored(true)
        setBusy(false)
        toast.error(`Install failed: ${message}`)
      }
    },
    [githubSource, item.marketplace, item.dirName, loadPlugins, disclosureConnectors.length, onClose],
  )

  // ── Update (state 3 → 4) ───────────────────────────────────────────────────
  const runUpdate = useCallback(async () => {
    setBusy(true)
    setErrored(false)
    setCliResults([])
    setState('installing')
    try {
      const result = await updatePlugin(item.name, true)
      setCliResults(result.cliDependencyResults ?? [])
      await loadPlugins()
      setBusy(false)
      toast.success(`Updated "${result.name}"`)
      setState('closed')
      onClose()
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error'
      setErrored(true)
      setBusy(false)
      toast.error(`Update failed: ${message}`)
    }
  }, [item.name, loadPlugins, onClose])

  const finishConnect = useCallback(() => {
    setState('closed')
    onClose()
  }, [onClose])

  if (!open || state === 'closed') return null

  if (state === 'update' && updateDescriptor) {
    return (
      <UpdateConfirmDialog
        open
        onOpenChange={handleOpenChange}
        name={item.name}
        publisher={item.creator.name}
        fromSha={updateDescriptor.fromSha}
        toSha={updateDescriptor.toSha}
        pushedWhen={updateDescriptor.pushedWhen}
        changelog={updateDescriptor.changelog}
        unverified={updateDescriptor.unverified}
        onConfirm={runUpdate}
        busy={busy}
      />
    )
  }

  if (state === 'installing') {
    return (
      <InstallProgress
        open
        onOpenChange={handleOpenChange}
        name={item.name}
        origin={origin}
        pinnedSha={pinnedSha}
        running={busy}
        cliResults={cliResults}
        connectorCount={item.connectorCount ?? disclosureConnectors.length}
        onCancel={() => {
          // Cancel returns to confirm; the server-side install is best-effort
          // (the parent can re-open). We don't claim to abort a running clone.
          setBusy(false)
          setState('confirm')
        }}
        errored={errored}
      />
    )
  }

  if (state === 'connect') {
    return (
      <ConnectAccountsStep
        open
        onOpenChange={handleOpenChange}
        name={item.name}
        // ONLY the OAuth-eligible connectors render a Connect button. When none
        // are OAuth servers, this is empty and the step shows the honest "no
        // external accounts" note instead of fake Connect buttons.
        connectors={oauth.oauthConnectors}
        connectedSlugs={oauth.connectedSlugs}
        connectingSlug={oauth.connectingSlug}
        onConnect={oauth.connect}
        onDone={finishConnect}
        onLater={finishConnect}
      />
    )
  }

  // Default: confirm (states 1 & 2)
  return (
    <InstallConfirmDialog
      open
      onOpenChange={handleOpenChange}
      name={item.name}
      publisher={item.creator.name}
      version={item.version}
      verified={verified}
      sourceType={githubSource ? 'github' : 'marketplace'}
      pinnedSha={pinnedSha}
      description={item.description}
      agentCount={item.agentCount}
      skillCount={item.skillCount}
      connectorCount={item.connectorCount}
      connectors={disclosureConnectors}
      unverifiedOrigin={githubSource ? origin : undefined}
      onConfirm={runInstall}
      busy={busy}
    />
  )
}
