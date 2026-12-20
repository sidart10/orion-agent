'use client'

/**
 * UpdateConfirmDialog — "Update <name>?" confirm seam (state 3 of the hero flow).
 *
 * Maps the P4-b `updateAvailable` descriptor (fromSha → toSha) returned by
 * `updatePlugin(name, false)`: the user is shown the pin advancing forward, a
 * short changelog area, and a compare link. NOTHING is auto-applied — the gold
 * "Review & update" action calls `updatePlugin(name, true)` to materialize the
 * exact resolved commit (the user-owned advance; AI-WITH-YOU seam). "Later"
 * dismisses. Unverified github plugins carry a neutral "review before updating"
 * provenance note in the footer-left (never red).
 *
 * Exactly ONE gold action.
 *
 * @module components/marketplace/install-dialog/UpdateConfirmDialog
 */

import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { ShaAdvance, shortSha } from '@/components/marketplace/trust'
import { InstallDialogShell, DialogSectionLabel } from './dialog-shell'
import { ArrowUpCircleIcon, ShieldIcon } from './dialog-icons'

/** A grouped changelog block (Added / Fixed / Changed). */
export interface ChangelogGroup {
  label: string
  entries: string[]
}

export interface UpdateConfirmDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Plugin name. */
  name: string
  /** Publisher / creator name. */
  publisher: string
  /** Currently-pinned SHA (`fromSha`). */
  fromSha: string
  /** Resolved upstream HEAD the advance would move to (`toSha`). */
  toSha: string
  /** "pushed 2 days ago" style relative when label (optional). */
  pushedWhen?: string
  /** Changelog groups (optional — empty renders a muted note). */
  changelog?: ChangelogGroup[]
  /** Compare URL label/href (optional). Click is a no-op affordance placeholder. */
  onCompare?: () => void
  /** Whether the source is unverified (shows the neutral review note). */
  unverified?: boolean
  /** Confirm — calls `updatePlugin(name, true)` upstream. */
  onConfirm: () => void
  /** Whether the update is in flight. */
  busy?: boolean
}

export function UpdateConfirmDialog({
  open,
  onOpenChange,
  name,
  publisher,
  fromSha,
  toSha,
  pushedWhen,
  changelog = [],
  onCompare,
  unverified = false,
  onConfirm,
  busy = false,
}: UpdateConfirmDialogProps) {
  const sub: ReactNode = (
    <>
      {publisher} pushed a newer commit. Nothing has changed yet — updating moves
      the pinned commit forward, and you stay on{' '}
      <span className="tabular-nums text-orion-fg-muted">{shortSha(fromSha)}</span>{' '}
      until you do.
    </>
  )

  return (
    <InstallDialogShell
      open={open}
      onOpenChange={onOpenChange}
      eyebrow="Update available"
      title={`Update ${name}?`}
      sub={sub}
      icon={<ArrowUpCircleIcon className="text-[18px]" />}
      footerLeft={
        unverified ? (
          <>
            <ShieldIcon className="text-[11px]" />
            Unverified — review before updating
          </>
        ) : undefined
      }
      footerRight={
        <>
          <Button
            variant="tertiary"
            onClick={() => onOpenChange(false)}
            disabled={busy}
          >
            Later
          </Button>
          <Button
            variant="default"
            onClick={onConfirm}
            disabled={busy}
            loading={busy}
          >
            Review &amp; update
          </Button>
        </>
      }
    >
      {/* Pinned-commit advance — the IDENTITY moving forward */}
      <div className="mb-[18px] flex items-center gap-3 rounded-card border border-orion-border bg-orion-bg-secondary p-3.5">
        <ShaAdvance fromSha={fromSha} toSha={toSha} label="Pinned" />
        {pushedWhen ? (
          <span className="ml-auto font-serif text-[11.5px] not-italic text-orion-fg-subtle">
            {pushedWhen}
          </span>
        ) : null}
      </div>

      {/* Changelog */}
      {changelog.length > 0 ? (
        <div className="mb-2 flex flex-col gap-3">
          {changelog.map((group) => (
            <div key={group.label}>
              <DialogSectionLabel>{group.label}</DialogSectionLabel>
              <ul className="flex list-none flex-col gap-1.5">
                {group.entries.map((entry, i) => (
                  <li
                    key={i}
                    className="relative pl-3.5 text-[12.5px] leading-[1.5] text-orion-fg-muted before:absolute before:left-0 before:text-orion-fg-faint before:content-['—']"
                  >
                    {entry}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : (
        <p className="mb-2 text-[12.5px] text-orion-fg-subtle">
          No changelog provided for this commit.
        </p>
      )}

      {onCompare ? (
        <button
          type="button"
          onClick={onCompare}
          className="font-serif text-[12px] not-italic text-orion-fg-muted underline decoration-dotted underline-offset-2 transition-colors hover:text-orion-fg"
        >
          Compare {shortSha(fromSha)}…{shortSha(toSha)} on GitHub →
        </button>
      ) : null}
    </InstallDialogShell>
  )
}
