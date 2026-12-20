'use client'

/**
 * ProgressSlider — interactive 0–100 slider, tokenized (TASK-003).
 *
 * Replaces the native `<input type=range>` OS chrome with an Orion-token track
 * (bg-orion-bg-tertiary) + gold fill + gold thumb, while keeping a transparent
 * native range overlay on top for pointer drag AND full keyboard a11y
 * (arrow keys, Home/End). The visible thumb shows a gold focus ring via the
 * `peer-focus-visible` relationship. Radius via carve-out classes only.
 *
 * Pairs with ProgressFill (display-only); this is the editable sibling.
 */

import { cn } from '@/lib/utils'

export interface ProgressSliderProps {
  /** 0–100; clamped. */
  value: number
  onChange: (value: number) => void
  disabled?: boolean
  'aria-label'?: string
  className?: string
}

export function ProgressSlider({
  value,
  onChange,
  disabled = false,
  className,
  ...rest
}: ProgressSliderProps) {
  const pct = Math.max(0, Math.min(100, value))
  return (
    <div className={cn('relative h-5 w-full', disabled && 'opacity-60', className)}>
      {/* Native range overlay — pointer + keyboard a11y. z-10 so it wins pointer
          events; the visual layers below are pointer-events-none. Declared first
          so the visual thumb can react to it via peer-focus-visible. */}
      <input
        type="range"
        min={0}
        max={100}
        value={pct}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-label={rest['aria-label'] ?? 'Progress'}
        className="peer absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
      />
      {/* Track + gold fill */}
      <div className="pointer-events-none absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-pill bg-orion-bg-tertiary">
        <div className="rounded-pill h-full bg-orion-gold" style={{ width: `${pct}%` }} />
      </div>
      {/* Gold thumb — keyboard focus ring via peer-focus-visible */}
      <div
        className="rounded-dot pointer-events-none absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 bg-orion-gold transition-shadow peer-focus-visible:shadow-[0_0_0_3px_color-mix(in_srgb,var(--orion-gold)_30%,transparent)]"
        style={{ left: `${pct}%` }}
      />
    </div>
  )
}
