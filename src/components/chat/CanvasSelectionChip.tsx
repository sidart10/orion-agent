/**
 * CanvasSelectionChip — IMPL-026 (P9, second half)
 *
 * A small, dismissable chip rendered above the chat composer whenever the
 * canvas visual editor (IMPL-025) has captured a DOM selection
 * (`canvasStore.lastSelection != null`). It tells the user the captured element
 * will be included as structured context in their next message, and lets them
 * dismiss the selection without sending.
 *
 * AI-WITH-YOU seam: the chip is the user-owned acknowledgement that a pending
 * selection exists — the user can dismiss it (drop the selection) OR send a
 * message (consume it). Orion never silently injects the selection without this
 * visible, dismissable surface.
 *
 * Design tokens (orion-design-tokens.md status-indicator pattern):
 *   - Active state → gold. Background `bg-orion-gold/20`, text `text-orion-gold`.
 *   - Cross-ref DESIGN.md §3.1 (gold allowlist): gold here is JUSTIFIED — the
 *     chip represents a LIVE pending selection (active state), not decoration.
 *   - Dismiss uses the design-system <Button> (size="icon", variant="tertiary"),
 *     never a raw <button>. Sharp corners + Orion tokens only (no raw colors).
 */

'use client'

import { MousePointer, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui'
import type { SelectionSelectInput } from '@/lib/canvas/bridge'

export interface CanvasSelectionChipProps {
  /** The captured selection to summarize. */
  selection: SelectionSelectInput
  /** Called when the user dismisses the chip (drops the selection, no send). */
  onDismiss: () => void
  /** Optional class overrides. */
  className?: string
}

/**
 * Derive a compact, human-readable element label (`<tag.class>`) from a CSS
 * selector string. The visual editor forwards a `selector` like
 * `div.card > button.primary` or `#hero h1`; we surface only the LAST simple
 * selector (the actual picked element) and trim it to `tag.firstClass` so the
 * chip stays one short line.
 *
 * Falls back to the raw (truncated) selector when no tidy form can be derived,
 * and to `element` when the selector is empty.
 */
export function describeSelection(selection: SelectionSelectInput): string {
  const raw = (selection.selector ?? '').trim()
  if (!raw) return 'element'

  // The picked element is the right-most simple selector in a descendant chain.
  const last = raw.split(/\s*[>~+ ]\s*/).filter(Boolean).pop() ?? raw

  // tag = leading run of letters/numbers/hyphens before any . # [ : marker.
  const tagMatch = last.match(/^[a-zA-Z][\w-]*/)
  const tag = tagMatch ? tagMatch[0] : ''

  // first class = first `.className` token.
  const classMatch = last.match(/\.([\w-]+)/)
  const firstClass = classMatch ? classMatch[1] : ''

  let label: string
  if (tag && firstClass) label = `${tag}.${firstClass}`
  else if (tag) label = tag
  else if (firstClass) label = `.${firstClass}`
  else label = last

  // Keep the chip on one line.
  return label.length > 40 ? `${label.slice(0, 39)}…` : label
}

export function CanvasSelectionChip({
  selection,
  onDismiss,
  className,
}: CanvasSelectionChipProps) {
  const label = describeSelection(selection)

  return (
    <div
      data-testid="canvas-selection-chip"
      className={cn(
        'flex items-center gap-2 px-2.5 py-1 mb-2 w-fit',
        // Active-state status-indicator pattern: gold bg at /20, gold text.
        'bg-orion-gold/20 text-orion-gold',
        className,
      )}
    >
      <MousePointer className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span className="text-xs font-medium truncate max-w-[260px]">
        Element selected: {label}
      </span>
      <Button
        type="button"
        size="icon"
        variant="tertiary"
        onClick={onDismiss}
        aria-label="Dismiss selection"
        data-testid="canvas-selection-chip-dismiss"
        className="h-5 w-5 ml-1 text-orion-gold hover:text-orion-gold/80 no-underline"
      >
        <X className="w-3.5 h-3.5" />
      </Button>
    </div>
  )
}
