'use client'

/**
 * InstallProgress — install progress + honest CLI-dependency outcomes (state 4).
 *
 * The install (clone → pin → CLI deps → connectors) runs SERVER-SIDE on
 * `plugin_install*`. This dialog DISPLAYS the outcome honestly — it does NOT
 * re-run install. While the IPC call is in flight, the clone/pin/CLI steps show
 * as "running". When the install result returns, this renders the REAL
 * `cliDependencyResults[]`:
 *
 *   - status: 'installed' → check, muted
 *   - status: 'failed'    → an honest failed marker (NEVER shown as installed)
 *   - status: 'deferred'  → a clock marker + "deferred" label (npm/github/pip come
 *                           back deferred — server-side only installs `catalog`)
 *
 * The connector-wiring step is labeled honestly: connectors are NOT auto-connected
 * (OAuth happens later in the connect-accounts step), so this step reads as
 * "Connectors registered — connect accounts next", never a fake "wired N connectors".
 *
 * The ONLY action while running is "Cancel" (tertiary). No gold action — there is
 * no user decision mid-install. When done, the orchestrator advances the flow.
 *
 * @module components/marketplace/install-dialog/InstallProgress
 */

import type { ReactNode } from 'react'
import type { PluginCliDependencyResult } from '@/lib/ipc/plugins'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { InstallDialogShell } from './dialog-shell'
import {
  DownloadIcon,
  CheckIcon,
  XIcon,
  ClockIcon,
  TerminalIcon,
  NetworkIcon,
} from './dialog-icons'

type StepState = 'done' | 'active' | 'pending' | 'failed'

export interface InstallProgressProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Plugin name. */
  name: string
  /** Provenance origin (e.g. "github.com/acme/standup-bot" or "Curated marketplace"). */
  origin: string
  /** Pinned SHA (when known). */
  pinnedSha?: string
  /** Whether the install IPC is still running (steps in progress). */
  running: boolean
  /**
   * The REAL per-dependency outcomes from the install result. Empty while running
   * (or when the plugin declares no CLI deps). NEVER fabricate these.
   */
  cliResults: PluginCliDependencyResult[]
  /** Number of connectors the plugin wires (for the honest "register" step). 0 = no step. */
  connectorCount: number
  /** Cancel handler (tertiary). Only meaningful while running. */
  onCancel: () => void
  /** Whether the install failed entirely (lets the orchestrator surface a retry). */
  errored?: boolean
}

export function InstallProgress({
  open,
  onOpenChange,
  name,
  origin,
  pinnedSha,
  running,
  cliResults,
  connectorCount,
  onCancel,
  errored = false,
}: InstallProgressProps) {
  // Clone + pin complete once the IPC has returned a result (we have outcomes) or
  // are shown as the active step while running with nothing back yet.
  const installComplete = !running && !errored
  const cliRunning = running && cliResults.length === 0

  return (
    <InstallDialogShell
      open={open}
      onOpenChange={onOpenChange}
      eyebrow={errored ? 'Install failed' : running ? 'Installing' : 'Installed'}
      title={running ? `Installing ${name}` : `${name}`}
      sub={
        running
          ? 'Cloning the pinned commit, then registering its tools and connectors — this stays under your control and stops if you cancel.'
          : errored
            ? 'The install did not complete. Nothing was added to your workspace.'
            : 'Installed. Review what came back below.'
      }
      icon={<DownloadIcon className="text-[18px]" />}
      footerLeft={running ? <span>Working…</span> : undefined}
      footerRight={
        running ? (
          <Button variant="tertiary" onClick={onCancel}>
            Cancel
          </Button>
        ) : null
      }
    >
      {/* Install target */}
      <div className="mb-4 flex flex-wrap items-center gap-2 text-[11.5px] text-orion-fg-subtle">
        <span className="tabular-nums text-orion-fg-muted">{origin}</span>
        {pinnedSha ? (
          <>
            <span className="text-orion-fg-faint">·</span>
            <span className="tabular-nums text-orion-fg-muted">
              pinned {pinnedSha.slice(0, 7)}
            </span>
          </>
        ) : null}
      </div>

      {/* Steps */}
      <div className="mb-1 flex flex-col gap-4">
        <Step
          state={installComplete || cliRunning || cliResults.length > 0 ? 'done' : errored ? 'failed' : 'active'}
          label="Cloned the source"
          detail={origin}
        />
        <Step
          state={
            errored
              ? 'failed'
              : installComplete || cliRunning || cliResults.length > 0
                ? 'done'
                : 'pending'
          }
          label="Pinned the commit"
          detail={pinnedSha ? pinnedSha.slice(0, 7) : undefined}
        />

        {/* CLI dependency outcomes — the honest core */}
        {cliRunning ? (
          <Step
            state="active"
            icon={<TerminalIcon className="text-[12px]" />}
            label="Installing CLI tools"
          />
        ) : cliResults.length > 0 ? (
          cliResults.map((r) => <CliResultStep key={r.ref + r.source} result={r} />)
        ) : null}

        {/* Connector registration — honest: registered, NOT auto-connected */}
        {connectorCount > 0 ? (
          <Step
            state={errored ? 'failed' : running ? 'pending' : 'done'}
            icon={<NetworkIcon className="text-[12px]" />}
            label={`Registered ${connectorCount} ${connectorCount === 1 ? 'connector' : 'connectors'}`}
            detail="Connect accounts next — nothing connects automatically."
          />
        ) : null}
      </div>
    </InstallDialogShell>
  )
}

/** Render one real CLI-dependency outcome — installed / failed / deferred (honest). */
function CliResultStep({ result }: { result: PluginCliDependencyResult }) {
  if (result.status === 'installed') {
    return (
      <Step
        state="done"
        icon={<TerminalIcon className="text-[12px]" />}
        label={`Installed ${result.ref}`}
        detail={
          result.version
            ? `${result.source} · ${result.version}`
            : `${result.source}`
        }
      />
    )
  }
  if (result.status === 'failed') {
    return (
      <Step
        state="failed"
        icon={<TerminalIcon className="text-[12px]" />}
        label={`Could not install ${result.ref}`}
        detail={result.error ?? `${result.source} — install failed`}
      />
    )
  }
  // deferred — npm/github/pip are not auto-installed server-side (catalog only)
  return (
    <Step
      state="deferred"
      icon={<TerminalIcon className="text-[12px]" />}
      label={`${result.ref} — deferred`}
      detail={
        result.reason ??
        `${result.source} dependency — install it yourself when needed.`
      }
    />
  )
}

interface StepProps {
  state: StepState | 'deferred'
  label: string
  detail?: ReactNode
  /** Override the marker glyph (defaults per state). */
  icon?: ReactNode
}

function Step({ state, label, detail, icon }: StepProps) {
  return (
    <div className="flex items-start gap-3">
      <span
        className={cn(
          'mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-dot',
          state === 'done' && 'bg-orion-bg-tertiary text-orion-fg-muted',
          state === 'active' && 'bg-orion-gold/[0.12] text-orion-gold',
          state === 'failed' && 'bg-orion-error/10 text-orion-error',
          state === 'deferred' && 'bg-orion-bg-tertiary text-orion-fg-subtle',
          state === 'pending' && 'border border-orion-border',
        )}
      >
        {state === 'done' ? (
          <CheckIcon className="text-[12px]" />
        ) : state === 'active' ? (
          <span
            className="h-3 w-3 animate-spin rounded-dot border-[1.5px] border-orion-gold/30 border-t-orion-gold"
            aria-hidden="true"
          />
        ) : state === 'failed' ? (
          <XIcon className="text-[12px]" />
        ) : state === 'deferred' ? (
          <ClockIcon className="text-[12px]" />
        ) : icon ? (
          // pending step with a domain glyph (terminal / network)
          <span className="text-orion-fg-subtle">{icon}</span>
        ) : (
          <span className="h-1 w-1 rounded-dot bg-orion-fg-faint" aria-hidden="true" />
        )}
      </span>
      <div className="pt-px">
        <div
          className={cn(
            'text-[12.5px] leading-[1.45]',
            state === 'active' && 'font-medium text-orion-fg',
            state === 'done' && 'text-orion-fg-muted',
            state === 'failed' && 'font-medium text-orion-error',
            state === 'deferred' && 'text-orion-fg-muted',
            state === 'pending' && 'text-orion-fg-subtle',
          )}
        >
          {label}
        </div>
        {detail ? (
          <span
            className={cn(
              'mt-0.5 block text-[11.5px]',
              state === 'failed' ? 'text-orion-error/80' : 'text-orion-fg-subtle',
            )}
          >
            {detail}
          </span>
        ) : null}
      </div>
    </div>
  )
}
