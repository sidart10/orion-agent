/**
 * ProgressFill — thin track + gold fill (done/total, run progress).
 *
 * Track = orion-bg-quaternary, fill = orion-gold, both rounded-pill. Pure CSS
 * width transition (no motion lib). Optional trailing %-value label (Settings).
 * Pairs with PulseDot in the RightNowStrip.
 *
 * Foundation: TASK-001 (build-spec synth.progressPrimitives).
 */

import { cn } from '@/lib/utils'

export interface ProgressFillProps {
  /** 0–100; clamped. */
  value: number
  /** Track height in px (default 3 — RightNowStrip; Settings uses 6). */
  height?: number
  /** Show a trailing "62%" label. */
  showLabel?: boolean
  className?: string
}

export function ProgressFill({ value, height = 3, showLabel = false, className }: ProgressFillProps) {
  const pct = Math.max(0, Math.min(100, value))
  return (
    <div className={cn('flex items-center gap-2.5', className)}>
      <div
        className="rounded-pill flex-1 overflow-hidden bg-orion-bg-quaternary"
        style={{ height }}
        role="progressbar"
        aria-valuenow={Math.round(pct)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className="rounded-pill h-full bg-orion-gold transition-[width] duration-300 ease-out"
          style={{ width: `${pct}%` }}
        />
      </div>
      {showLabel && (
        <span className="w-[42px] shrink-0 text-right text-orion-base tabular-nums font-medium text-orion-fg-muted">
          {Math.round(pct)}%
        </span>
      )}
    </div>
  )
}
