'use client'

/**
 * ConnectAccountsStep — post-install "connect your accounts" UI SHELL (state 5).
 *
 * After a plugin installs, its OAuth-eligible connectors are listed here with a
 * per-account Connect button. This is the AI-WITH-YOU seam: NOTHING connects
 * automatically — the user authorizes each one, and can defer. Each row reflects
 * its connected/not-connected state from a prop (`connectedSlugs`) so the real
 * MCP-OAuth wiring (TASK-007) can feed live status without changing this shell.
 *
 * THIS IS THE UI SHELL ONLY. The Connect buttons call a clearly-named placeholder
 * `onConnect(serverId)` — TASK-007 implements the real MCP OAuth there. We do NOT
 * fake a successful connect: a row only shows "Connected" when `connectedSlugs`
 * says so. A row currently being authorized (`connectingSlug`) shows a busy state.
 *
 * Exactly ONE gold action ("Done"). "Do this later" is tertiary.
 *
 * @module components/marketplace/install-dialog/ConnectAccountsStep
 */

import { Button } from '@/components/ui/button'
import { ConnectorLogo } from '@/components/studio/ConnectorLogo'
import { cn } from '@/lib/utils'
import { InstallDialogShell, DialogSectionLabel } from './dialog-shell'
import { ShieldCheckIcon, CheckIcon } from './dialog-icons'
import type { DisclosureConnector } from './install-data'

export interface ConnectAccountsStepProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Plugin name (for the "installed" eyebrow). */
  name: string
  /** The OAuth-eligible connectors this plugin needs. */
  connectors: DisclosureConnector[]
  /**
   * Slugs that are already connected (real status fed by TASK-007). A row only
   * shows "Connected" when its slug is in this set — never faked locally.
   */
  connectedSlugs?: ReadonlySet<string>
  /** Slug currently mid-authorization (shows a busy state on that one row). */
  connectingSlug?: string | null
  /**
   * PLACEHOLDER for TASK-007. Called when the user clicks Connect on a connector.
   * `serverId` is the connector slug (e.g. "gmail", "slack"). TASK-007 implements
   * the real MCP OAuth here; this shell only renders state.
   *
   * Signature TASK-007 must implement:  `(serverId: string) => void`
   */
  onConnect: (serverId: string) => void
  /** Finish the flow (gold "Done"). */
  onDone: () => void
  /** Defer the connect step (tertiary "Do this later"). */
  onLater: () => void
}

export function ConnectAccountsStep({
  open,
  onOpenChange,
  name,
  connectors,
  connectedSlugs,
  connectingSlug,
  onConnect,
  onDone,
  onLater,
}: ConnectAccountsStepProps) {
  const connected = connectedSlugs ?? new Set<string>()
  const connectedCount = connectors.filter((c) => connected.has(c.slug)).length

  return (
    <InstallDialogShell
      open={open}
      onOpenChange={onOpenChange}
      eyebrow={`${name} installed`}
      title="Connect your accounts"
      sub="Connect these so its skills can run. Nothing is connected automatically — you authorize each one, and you can do this later."
      icon={<ShieldCheckIcon className="text-[18px]" />}
      footerLeft={
        <span className="inline-flex items-center gap-1.5 text-orion-fg-subtle">
          <span
            className="h-1 w-1 rounded-dot bg-orion-fg-subtle"
            aria-hidden="true"
          />
          {connectedCount} of {connectors.length} connected
        </span>
      }
      footerRight={
        <>
          <Button variant="tertiary" onClick={onLater}>
            Do this later
          </Button>
          <Button variant="default" onClick={onDone}>
            Done
          </Button>
        </>
      }
    >
      <div className="mb-1.5">
        <DialogSectionLabel lead>Accounts this plugin uses</DialogSectionLabel>
        <div className="flex flex-col gap-1">
          {connectors.map((c) => {
            const isConnected = connected.has(c.slug)
            const isConnecting = connectingSlug === c.slug
            return (
              <div key={c.slug + c.name} className="flex items-center gap-3.5 py-3">
                <div className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-card border border-orion-border bg-orion-bg-secondary">
                  <ConnectorLogo slug={c.slug} name={c.name} size={18} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] text-orion-fg">{c.name}</div>
                  {c.category ? (
                    <div className="text-[11.5px] text-orion-fg-subtle">
                      {c.category}
                    </div>
                  ) : null}
                </div>
                {isConnected ? (
                  <span
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-pill px-2.5 py-1',
                      'bg-orion-success/20 text-[12px] text-orion-success',
                    )}
                  >
                    <CheckIcon className="text-[11px]" />
                    Connected
                  </span>
                ) : (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => onConnect(c.slug)}
                    loading={isConnecting}
                    disabled={isConnecting}
                  >
                    {isConnecting ? 'Connecting…' : 'Connect'}
                  </Button>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </InstallDialogShell>
  )
}
