'use client'

/**
 * TagChips — pill tag list (Settings → Organization tags).
 *
 * Read-only by default; pass onRemove to render a removable × per chip.
 *
 * Foundation: TASK-001 (build-spec synth.progressPrimitives).
 */

import { cn } from '@/lib/utils'

export interface TagChipsProps {
  tags: string[]
  /** When provided, each chip gets a remove affordance. */
  onRemove?: (tag: string) => void
  className?: string
}

export function TagChips({ tags, onRemove, className }: TagChipsProps) {
  if (!tags || tags.length === 0) return null
  return (
    <div className={cn('flex flex-wrap items-center gap-1.5', className)}>
      {tags.map((tag) => (
        <span
          key={tag}
          className="rounded-pill inline-flex items-center gap-1 bg-orion-bg-quaternary px-2 py-0.5 text-orion-sm text-orion-fg-muted"
        >
          {tag}
          {onRemove && (
            <button
              type="button"
              aria-label={`Remove ${tag}`}
              onClick={() => onRemove(tag)}
              className="text-orion-fg-faint transition-colors hover:text-orion-fg"
            >
              ×
            </button>
          )}
        </span>
      ))}
    </div>
  )
}
