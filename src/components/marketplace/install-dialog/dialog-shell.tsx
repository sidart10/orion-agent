'use client'

/**
 * Shared dialog shell for the marketplace install / permission / update flow.
 *
 * Wraps the Orion design-system Radix `Dialog` (focus trap, Escape, scroll lock,
 * dimmed backdrop) into an editorial shell:
 * a gold-tinted icon tile, an uppercase eyebrow, a title, a
 * sub-line, a body region, and a footer actions row whose LEFT slot carries the
 * provenance / step affordance and whose RIGHT slot carries the (at most one
 * gold) actions.
 *
 * Pure presentational scaffolding — no IPC, no store. State lives in the caller.
 *
 * BRAND: token-only, radius 0 by default (carve-outs for the dot/pill/card),
 * NO italics, NO mono, exactly one gold action per dialog (enforced by callers).
 *
 * @module components/marketplace/install-dialog/dialog-shell
 */

import type { ReactNode } from 'react'
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import { cn } from '@/lib/utils'

interface InstallDialogShellProps {
  /** Controls open state; closing fires `onOpenChange(false)`. */
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Uppercase eyebrow above the title (e.g. "Install plugin"). */
  eyebrow: string
  /** Dialog title. */
  title: string
  /** Sub-line under the title. May contain inline nodes (sha spans, etc). */
  sub?: ReactNode
  /** The icon glyph rendered in the gold-tinted tile. */
  icon: ReactNode
  /** Body content. */
  children: ReactNode
  /** Footer LEFT slot — provenance line / step counter / opt-in (margin-right auto). */
  footerLeft?: ReactNode
  /** Footer RIGHT slot — the action buttons (at most ONE gold). */
  footerRight: ReactNode
  /** Width preset. md = 540px (default), lg = 720px. */
  width?: 'md' | 'lg'
}

export function InstallDialogShell({
  open,
  onOpenChange,
  eyebrow,
  title,
  sub,
  icon,
  children,
  footerLeft,
  footerRight,
  width = 'md',
}: InstallDialogShellProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          'block max-w-none gap-0 p-0 overflow-hidden rounded-card',
          width === 'lg' ? 'w-[720px]' : 'w-[540px]',
        )}
      >
        {/* Head */}
        <div className="px-8 pt-7">
          <div className="mb-4 flex h-9 w-9 items-center justify-center rounded-card bg-orion-bg-tertiary text-orion-gold">
            {icon}
          </div>
          <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-orion-fg-faint">
            {eyebrow}
          </p>
          <DialogTitle className="mb-2 font-serif text-[22px] font-normal not-italic leading-[1.25] tracking-normal text-orion-fg">
            {title}
          </DialogTitle>
          {sub ? (
            <DialogDescription className="font-serif text-[14px] not-italic leading-[1.5] text-orion-fg-muted">
              {sub}
            </DialogDescription>
          ) : null}
        </div>

        {/* Body */}
        <div className="px-8 pt-6">{children}</div>

        {/* Actions */}
        <div className="flex items-center justify-end gap-2 px-8 pb-6 pt-5">
          {footerLeft ? (
            <span className="mr-auto flex items-center gap-1.5 text-[11.5px] text-orion-fg-subtle">
              {footerLeft}
            </span>
          ) : null}
          {footerRight}
        </div>
      </DialogContent>
    </Dialog>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// Section label (uppercase tracking eyebrow inside the body)
// ─────────────────────────────────────────────────────────────────────────────

export function DialogSectionLabel({
  children,
  lead = false,
  className,
}: {
  children: ReactNode
  /** The disclosure label leans slightly heavier — it is the focus. */
  lead?: boolean
  className?: string
}) {
  return (
    <p
      className={cn(
        'mb-2.5 font-semibold uppercase tracking-[0.1em]',
        lead
          ? 'text-[10.5px] text-orion-fg-muted'
          : 'text-[10px] text-orion-fg-faint',
        className,
      )}
    >
      {children}
    </p>
  )
}
