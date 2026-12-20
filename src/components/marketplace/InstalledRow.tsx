/**
 * InstalledRow — one list-style row for the Installed management view (v3).
 *
 * Maps the v3 mockup `.prow` onto Orion tokens. RESTYLE of the
 * old card grid into rows: icon · name+meta+trust · status · toggle · actions.
 * Two variants:
 *   - default      → Settings/Enable + kebab
 *   - update=true  → ShaAdvance diff + a gold "Review & update" (the ONE gold
 *                    action; AI-WITH-YOU confirm — never auto-applies)
 *
 * Trust data is REAL (from `useInstalledTrust`): SourceTypeChip · VerifiedChip ·
 * PinnedShaPill · ConnectorLogoCluster · optional IntegrityBadge. Connector
 * slugs are not carried on the lightweight store record, so the cluster honestly
 * shows the "built-in tools" note rather than fabricating logos.
 *
 * @module components/marketplace/InstalledRow
 */

'use client'

import { Settings, MoreHorizontal } from 'lucide-react'
import {
  SourceTypeChip,
  VerifiedChip,
  PinnedShaPill,
  ShaAdvance,
  IntegrityBadge,
  ConnectorLogoCluster,
} from './trust'
import type { EnrichedInstalledPlugin } from './useInstalledTrust'

interface InstalledRowProps {
  row: EnrichedInstalledPlugin
  /** Render the update variant (gold "Review & update" + ShaAdvance). */
  update?: boolean
  onToggle: (enabled: boolean) => void
  onManage: () => void
  /** User-confirmed advance (update variant only) — wires to updatePlugin(name, true). */
  onApplyUpdate?: () => void
}

/** Stable monogram from the plugin name (single uppercase letter). */
function monogram(name: string): string {
  const ch = name.trim().charAt(0)
  return ch ? ch.toUpperCase() : '?'
}

export function InstalledRow({ row, update, onToggle, onManage, onApplyUpdate }: InstalledRowProps) {
  const { info, sourceType, verified, gitCommitSha, integrityValid, tamperedCount } = row
  const enabled = info.enabled
  const isGithub = sourceType === 'github'

  const metaParts: string[] = []
  if (info.agentCount > 0) metaParts.push(`${info.agentCount} agent${info.agentCount === 1 ? '' : 's'}`)
  if (info.skillCount > 0) metaParts.push(`${info.skillCount} skill${info.skillCount === 1 ? '' : 's'}`)
  if (info.connectorCount > 0)
    metaParts.push(`${info.connectorCount} connector${info.connectorCount === 1 ? '' : 's'}`)

  return (
    <div
      className={[
        'grid items-center gap-4 rounded-card border bg-orion-bg-secondary px-4 py-3.5 transition-colors',
        update ? 'border-orion-gold/25' : 'border-orion-border hover:border-orion-border',
        !enabled ? 'opacity-100' : '',
      ].join(' ')}
      style={{ gridTemplateColumns: '38px minmax(0,1fr) 150px 40px 150px' }}
    >
      {/* Icon monogram */}
      <div
        className={[
          'flex h-[38px] w-[38px] items-center justify-center rounded-6 border font-serif text-[16px]',
          verified
            ? 'border-transparent bg-orion-gold/[0.12] text-orion-gold'
            : 'border-orion-border bg-orion-bg-tertiary text-orion-fg-muted',
          !enabled ? 'opacity-50' : '',
        ].join(' ')}
        aria-hidden="true"
      >
        {monogram(info.name)}
      </div>

      {/* Body: name · meta · trust */}
      <div className={['min-w-0', !enabled ? 'opacity-50' : ''].join(' ')}>
        <div className="mb-0.5 flex items-baseline gap-2.5">
          <span className="truncate text-[13.5px] font-medium text-orion-fg">{info.name}</span>
          <span className="rounded-3 border border-orion-border bg-orion-bg-tertiary px-1.5 py-px text-[9px] font-semibold uppercase tracking-[0.1em] text-orion-fg-subtle">
            Plugin
          </span>
          {update ? (
            <span className="rounded-3 bg-orion-gold/[0.12] px-1.5 py-px text-[9px] font-semibold uppercase tracking-[0.1em] text-orion-gold">
              Update
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-x-1 gap-y-1 text-[12px] text-orion-fg-subtle">
          {info.author ? (
            <span>
              by <span className="text-orion-fg-muted">{info.author}</span>
            </span>
          ) : null}
          {info.author && metaParts.length > 0 ? (
            <span aria-hidden="true" className="text-orion-fg-faint">
              ·
            </span>
          ) : null}
          {metaParts.length > 0 ? <span>{metaParts.join(' · ')}</span> : null}
          <span className="ml-1">
            <ConnectorLogoCluster connectors={[]} size={16} />
          </span>
        </div>

        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <SourceTypeChip type={sourceType} />
          <VerifiedChip verified={verified} />
          {update && row.update ? (
            <ShaAdvance fromSha={row.update.fromSha} toSha={row.update.toSha} label="" />
          ) : gitCommitSha ? (
            <PinnedShaPill
              sha={gitCommitSha}
              label={info.version ? `${info.version} · pinned` : 'pinned'}
            />
          ) : info.version ? (
            <span className="text-[11px] tabular-nums text-orion-fg-subtle">{info.version}</span>
          ) : null}
        </div>

        {/* Integrity (verified rows) or the github review note */}
        {!update && verified && integrityValid !== undefined ? (
          <div className="mt-1">
            <IntegrityBadge valid={integrityValid} tamperedCount={tamperedCount} />
          </div>
        ) : null}
        {!update && isGithub && row.registry?.source.type === 'github' ? (
          <div className="mt-1 text-[10.5px] text-orion-fg-subtle">
            From github.com/{row.registry.source.repo} — review before you trust it.
          </div>
        ) : null}
      </div>

      {/* Status */}
      <div className="text-[11.5px] text-orion-fg-subtle">
        <div className="flex items-center gap-1.5">
          <span
            className={[
              'h-1.5 w-1.5 rounded-dot',
              enabled ? 'bg-orion-gold' : 'bg-orion-fg-faint',
            ].join(' ')}
            aria-hidden="true"
          />
          {enabled ? 'Enabled' : 'Disabled'}
        </div>
        <div className="mt-0.5 text-[10.5px] text-orion-fg-faint">
          {enabled ? 'active' : 'paused by you'}
        </div>
      </div>

      {/* Toggle (orion-component-standards: gold on, neutral off) */}
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-label={enabled ? `Disable ${info.name}` : `Enable ${info.name}`}
        onClick={() => onToggle(!enabled)}
        className={[
          'relative h-[18px] w-8 rounded-pill border transition-colors',
          enabled ? 'border-orion-gold bg-orion-gold' : 'border-orion-border bg-orion-bg-tertiary',
        ].join(' ')}
      >
        <span
          aria-hidden="true"
          className={[
            'absolute left-0.5 top-0.5 h-3 w-3 rounded-dot bg-orion-bg transition-transform',
            enabled ? 'translate-x-3.5' : 'translate-x-0',
          ].join(' ')}
        />
      </button>

      {/* Actions */}
      <div className="flex items-center justify-end gap-1.5">
        {update ? (
          <button
            type="button"
            onClick={onApplyUpdate}
            className="rounded-6 bg-orion-gold px-3 py-1.5 text-[11.5px] font-medium text-[#1A1A1A] transition-colors hover:bg-orion-gold/90"
          >
            Review &amp; update
          </button>
        ) : enabled ? (
          <button
            type="button"
            onClick={onManage}
            className="inline-flex items-center gap-1.5 rounded-6 border border-orion-border bg-transparent px-2.5 py-1.5 text-[11.5px] text-orion-fg-muted transition-colors hover:border-orion-border hover:text-orion-fg"
          >
            <Settings className="h-3 w-3" aria-hidden="true" />
            Settings
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onToggle(true)}
            className="rounded-6 border border-orion-border bg-transparent px-2.5 py-1.5 text-[11.5px] text-orion-fg-muted transition-colors hover:border-orion-border hover:text-orion-fg"
          >
            Enable
          </button>
        )}
        <button
          type="button"
          onClick={onManage}
          aria-label="More"
          className="inline-flex h-7 w-7 items-center justify-center rounded-6 border border-orion-border text-orion-fg-subtle transition-colors hover:border-orion-border hover:text-orion-fg"
        >
          <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}
