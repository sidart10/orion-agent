/**
 * ProvenanceCaption — the mandatory "Based on …" line beneath any derived count
 * or summary block (hero, timeline, knows-list, files-summary, recent-sessions).
 *
 * Enforces the AI-WITH-YOU widget-without-provenance gate: a derived number MUST
 * disclose its sources. Renders nothing when there are no sources (so callers can
 * pass an empty list during gate-on-real-data states without a stray caption).
 *
 * Foundation: TASK-001 (build-spec synth.progressPrimitives). 10px / fg-subtle.
 */

import { cn } from '@/lib/utils'

export interface ProvenanceCaptionProps {
  /** Human-readable source list, e.g. ["8 sessions", "Stripe API"]. */
  sources: string[]
  /** Leading word; default "Based on". */
  prefix?: string
  className?: string
}

export function ProvenanceCaption({ sources, prefix = 'Based on', className }: ProvenanceCaptionProps) {
  if (!sources || sources.length === 0) return null
  return (
    <p className={cn('text-xs text-orion-fg-subtle', className)}>
      {prefix} {sources.join(' · ')}
    </p>
  )
}
