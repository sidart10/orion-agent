'use client'

/**
 * InstallConfirmDialog — install confirmation + capability disclosure.
 *
 * Covers BOTH state 1 (verified curated plugin) and state 2 (unverified GitHub
 * plugin) of the marketplace install hero flow, since they share the shape and
 * differ only by the unverified provenance banner + opt-in:
 *
 *   - The contribution manifest (what it ADDS — agents/skills/connectors, via
 *     ContributionSummary, real counts from the item).
 *   - THE disclosure: "This plugin can access" — the visual focus. Real connectors
 *     (brand logos + scope) when known; the CLI deps it will install; the vault
 *     folder scope. NEVER invents accesses — shows only what we were given.
 *   - The source + verified provenance line (VerifiedChip / UnverifiedSourceChip,
 *     SourceTypeChip, PinnedShaPill).
 *   - For unverified: a NEUTRAL provenance banner + a required opt-in checkbox that
 *     gates the single gold action (`allowUnverifiedSource: true`).
 *
 * Exactly ONE gold action ("Install" / "Install anyway"). Cancel is tertiary.
 *
 * Pure presentational + a confirm callback — no IPC here (the flow orchestrator
 * owns the install call). State (opt-in checkbox) is local.
 *
 * @module components/marketplace/install-dialog/InstallConfirmDialog
 */

import { useState } from 'react'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import {
  VerifiedChip,
  SourceTypeChip,
  PinnedShaPill,
  ContributionSummary,
  shortSha,
} from '@/components/marketplace/trust'
import { ConnectorLogo } from '@/components/studio/ConnectorLogo'
import { cn } from '@/lib/utils'
import { InstallDialogShell, DialogSectionLabel } from './dialog-shell'
import {
  DownloadIcon,
  BotIcon,
  ZapIcon,
  FolderIcon,
  TerminalIcon,
} from './dialog-icons'
import { UnverifiedOptIn } from './UnverifiedOptIn'
import type { DisclosureConnector } from './install-data'

export interface InstallConfirmDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Plugin display name. */
  name: string
  /** Publisher / creator name. */
  publisher: string
  /** Version string (optional). */
  version?: string
  /** Short one-letter monogram seed (defaults to first char of name). */
  monogram?: string
  /** Trust tier — true = verified curated/bundled, false = unverified github/local. */
  verified: boolean
  /** Source kind chip ("marketplace" | "bundled" | "github" | "local" | …). */
  sourceType: string
  /** Pinned commit SHA (when known — github/marketplace sources). */
  pinnedSha?: string
  /** Serif sub-line describing the plugin. */
  description?: ReactNode
  /** Contribution counts (real, from the item). */
  agentCount?: number
  skillCount?: number
  connectorCount?: number
  /** The connectors this plugin wires, for the disclosure (real ConnectorEntry-derived). */
  connectors: DisclosureConnector[]
  /** CLI tools the plugin will install (manifest cliDependencies → display strings). */
  cliTools?: { ref: string; source: string }[]
  /** Vault folder scope copy, when the plugin writes to the vault. Omit if unknown. */
  vaultScope?: { label: string; detail: string; scope: string }
  /** Unverified-source provenance origin (e.g. "github.com/acme/standup-bot"). */
  unverifiedOrigin?: string
  /**
   * Confirm handler. `allowUnverifiedSource` is true only after the user opts in
   * (unverified flow). The orchestrator passes this through to the IPC call.
   */
  onConfirm: (opts: { allowUnverifiedSource: boolean }) => void
  /** Whether an install is in flight (disables the action). */
  busy?: boolean
}

export function InstallConfirmDialog({
  open,
  onOpenChange,
  name,
  publisher,
  version,
  monogram,
  verified,
  sourceType,
  pinnedSha,
  description,
  agentCount = 0,
  skillCount = 0,
  connectorCount = 0,
  connectors,
  cliTools = [],
  vaultScope,
  unverifiedOrigin,
  onConfirm,
  busy = false,
}: InstallConfirmDialogProps) {
  const [acknowledged, setAcknowledged] = useState(false)

  const hasContributions =
    agentCount > 0 || skillCount > 0 || connectorCount > 0
  const hasDisclosure =
    connectors.length > 0 || cliTools.length > 0 || !!vaultScope

  const canConfirm = verified || acknowledged
  const mark = (monogram ?? name.charAt(0) ?? '?').toUpperCase()

  return (
    <InstallDialogShell
      open={open}
      onOpenChange={onOpenChange}
      eyebrow="Install plugin"
      title={`Install ${name}?`}
      sub={description}
      icon={<DownloadIcon className="text-[18px]" />}
      footerLeft={
        verified ? undefined : (
          <UnverifiedOptIn checked={acknowledged} onChange={setAcknowledged} />
        )
      }
      footerRight={
        <>
          <Button
            variant="tertiary"
            onClick={() => onOpenChange(false)}
            disabled={busy}
          >
            Cancel
          </Button>
          <Button
            variant="default"
            onClick={() => onConfirm({ allowUnverifiedSource: !verified })}
            disabled={busy || !canConfirm}
            loading={busy}
          >
            {verified ? 'Install' : 'Install anyway'}
          </Button>
        </>
      }
    >
      {/* Plugin identity */}
      <div className="mb-[18px] flex items-start gap-3.5 rounded-card bg-orion-bg-secondary p-3.5">
        <div
          className={cn(
            'flex h-11 w-11 shrink-0 items-center justify-center rounded-card font-serif text-[18px]',
            verified
              ? 'bg-orion-gold text-[#1A1A1A]'
              : 'bg-orion-bg-tertiary text-orion-fg',
          )}
        >
          {mark}
        </div>
        <div className="min-w-0 flex-1">
          <div className="mb-0.5 flex items-center gap-2 text-[14px] font-medium text-orion-fg">
            {name}
            {version ? (
              <span className="rounded-pill bg-orion-bg-tertiary px-1.5 py-px text-[11px] text-orion-fg-subtle">
                v{version}
              </span>
            ) : null}
          </div>
          <div className="font-serif text-[12px] not-italic text-orion-fg-subtle">
            by {publisher}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <VerifiedChip verified={verified} />
            <SourceTypeChip type={sourceType} />
            {pinnedSha ? <PinnedShaPill sha={pinnedSha} /> : null}
          </div>
        </div>
      </div>

      {/* Unverified provenance banner (NEUTRAL — never a danger warning) */}
      {!verified && unverifiedOrigin ? (
        <div className="mb-[18px] rounded-card border border-orion-border bg-orion-bg-secondary px-4 py-3.5">
          <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-orion-fg-subtle">
            Unverified source
          </p>
          <p className="text-[12.5px] leading-[1.55] text-orion-fg-muted">
            From{' '}
            <span className="tabular-nums text-orion-fg">{unverifiedOrigin}</span>
            {pinnedSha ? (
              <>
                {' '}at commit{' '}
                <span className="tabular-nums text-orion-fg">
                  {shortSha(pinnedSha)}
                </span>
              </>
            ) : null}
            . Orion can&apos;t verify this publisher — review what it accesses
            before you install.
          </p>
        </div>
      ) : null}

      {/* What it adds — contribution manifest */}
      {hasContributions ? (
        <div className="mb-[18px]">
          <DialogSectionLabel>Adds to your workspace</DialogSectionLabel>
          <div className="flex flex-col gap-2">
            {agentCount > 0 ? (
              <ContributionRow
                icon={<BotIcon className="text-[12px]" />}
                count={agentCount}
                noun="agent"
              />
            ) : null}
            {skillCount > 0 ? (
              <ContributionRow
                icon={<ZapIcon className="text-[12px]" />}
                count={skillCount}
                noun="skill"
              />
            ) : null}
            {connectorCount > 0 ? (
              <ContributionRow
                icon={<FolderIcon className="text-[12px]" />}
                count={connectorCount}
                noun="connector"
              />
            ) : null}
          </div>
          <ContributionSummary
            agentCount={agentCount}
            skillCount={skillCount}
            connectorCount={connectorCount}
            className="sr-only"
          />
        </div>
      ) : null}

      {/* THE disclosure — the visual focus */}
      {hasDisclosure ? (
        <div className="mb-[18px]">
          <DialogSectionLabel lead>This plugin can access</DialogSectionLabel>
          <div className="flex flex-col gap-2">
            {connectors.map((c) => (
              <div
                key={c.slug + c.name}
                className="flex items-start gap-3 py-2"
              >
                <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-5 border border-orion-border bg-orion-bg-secondary">
                  <ConnectorLogo slug={c.slug} name={c.name} size={16} />
                </div>
                <div className="flex-1 text-[12.5px] font-medium leading-[1.45] text-orion-fg">
                  {c.name}
                  {c.category ? (
                    <span className="block font-serif text-[11.5px] not-italic font-normal text-orion-fg-subtle">
                      {c.category}
                    </span>
                  ) : null}
                </div>
              </div>
            ))}

            {vaultScope ? (
              <div className="flex items-start gap-3 py-2">
                <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-5 bg-orion-bg-tertiary text-orion-fg-muted">
                  <FolderIcon className="text-[12px]" />
                </div>
                <div className="flex-1 text-[12.5px] font-medium leading-[1.45] text-orion-fg">
                  {vaultScope.label}
                  <span className="block font-serif text-[11.5px] not-italic font-normal text-orion-fg-subtle">
                    {vaultScope.detail}
                  </span>
                </div>
                <span className="shrink-0 pl-3 text-[11px] text-orion-fg-subtle">
                  {vaultScope.scope}
                </span>
              </div>
            ) : null}

            {cliTools.length > 0 ? (
              <div className="flex items-start gap-3 py-2">
                <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-5 bg-orion-bg-tertiary text-orion-fg-muted">
                  <TerminalIcon className="text-[12px]" />
                </div>
                <div className="flex-1 text-[12.5px] leading-[1.45] text-orion-fg">
                  Installs {cliTools.length} CLI{' '}
                  {cliTools.length === 1 ? 'tool' : 'tools'}
                  <span className="block font-serif text-[11.5px] not-italic text-orion-fg-subtle">
                    {cliTools
                      .map((t) => `${t.ref} (${t.source})`)
                      .join(' · ')}
                  </span>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </InstallDialogShell>
  )
}

function ContributionRow({
  icon,
  count,
  noun,
}: {
  icon: ReactNode
  count: number
  noun: string
}) {
  return (
    <div className="flex items-start gap-3 py-1.5">
      <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-5 bg-orion-bg-tertiary text-orion-fg-muted">
        {icon}
      </div>
      <div className="text-[12.5px] leading-[1.45] text-orion-fg">
        {count} {noun}
        {count === 1 ? '' : 's'}
      </div>
    </div>
  )
}
