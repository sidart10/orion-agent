/**
 * SegmentBar — horizontal flex of segments. Two compositions:
 *  - Timeline: N equal state-segments (empty | done | active), one pulsing active.
 *  - FilesSummary: N colored width-% segments (composition bar).
 *
 * Active-segment pulse uses the shared .animate-orion-pulse keyframe, gated by the
 * global prefers-reduced-motion reset. Optional start/end flank labels (Timeline).
 *
 * Foundation: TASK-001 (build-spec synth.progressPrimitives).
 */

import { cn } from '@/lib/utils'

export type SegmentState = 'empty' | 'done' | 'active'

export interface Segment {
  state?: SegmentState
  /** When set, the segment is fixed-width (FilesSummary composition bar). */
  widthPct?: number
  /** Explicit fill color (CSS value, e.g. var(--orion-success)) for width-% mode. */
  color?: string
  label?: string
}

export interface SegmentBarProps {
  segments: Segment[]
  /** Bar height in px (default 8 — timeline; summary/progress use 6). */
  height?: number
  /** Disable the active-segment pulse. */
  animated?: boolean
  /** Flank date labels (Timeline). */
  startLabel?: string
  endLabel?: string
  className?: string
}

const STATE_CLASS: Record<SegmentState, string> = {
  empty: 'bg-orion-bg-quaternary',
  done: 'bg-orion-gold',
  active: 'bg-orion-gold',
}

export function SegmentBar({
  segments,
  height = 8,
  animated = true,
  startLabel,
  endLabel,
  className,
}: SegmentBarProps) {
  const bar = (
    <div className="flex items-center gap-1.5" style={{ height }}>
      {segments.map((seg, i) => {
        const widthMode = typeof seg.widthPct === 'number'
        const state = seg.state ?? 'empty'
        return (
          <div
            key={i}
            title={seg.label}
            className={cn(
              'rounded-pill h-full',
              widthMode ? '' : 'flex-1',
              !seg.color && STATE_CLASS[state],
              !widthMode && state === 'active' && animated && 'animate-orion-pulse',
            )}
            style={{
              ...(widthMode ? { width: `${seg.widthPct}%` } : {}),
              ...(seg.color ? { background: seg.color } : {}),
            }}
          />
        )
      })}
    </div>
  )

  if (!startLabel && !endLabel) return <div className={className}>{bar}</div>

  return (
    <div className={cn('flex items-center gap-3', className)}>
      {startLabel && <span className="shrink-0 text-orion-xs text-orion-fg-faint tabular-nums">{startLabel}</span>}
      <div className="flex-1">{bar}</div>
      {endLabel && <span className="shrink-0 text-orion-xs text-orion-fg-faint tabular-nums">{endLabel}</span>}
    </div>
  )
}
