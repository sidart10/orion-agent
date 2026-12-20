/**
 * CountChip — inline tabular-nums numeral for derived counts.
 *
 * Used for sub-nav tab counts, filter-pill counts, sidebar nv-count, hero
 * count-chips ("12 tasks · 34 files · 8 sessions"), card counts. Paired with
 * ProvenanceCaption on any derived/summary block (AI-WITH-YOU provenance gate —
 * never render a derived number without its caption).
 *
 * Foundation: TASK-001 (build-spec synth.progressPrimitives). Tabular figures
 * inherit from .project-page-root; `tabular-nums` here is belt-and-braces.
 */

import { cn } from '@/lib/utils'

export interface CountChipProps {
  value: number | string
  /** Optional trailing label, e.g. "tasks" → "12 tasks". */
  label?: string
  /** Leading fg-faint dot separator (for hero chip rows). */
  separator?: boolean
  className?: string
}

export function CountChip({ value, label, separator = false, className }: CountChipProps) {
  return (
    <span className={cn('inline-flex items-baseline gap-1', className)}>
      {separator && (
        <span className="mr-1 text-orion-fg-faint" aria-hidden="true">
          ·
        </span>
      )}
      <span className="tabular-nums text-orion-fg">{value}</span>
      {label && <span className="text-orion-fg-muted">{label}</span>}
    </span>
  )
}
