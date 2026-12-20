/**
 * PulseDot — standalone live-presence indicator (a run is actively streaming).
 *
 * 10px gold circle with the shared expanding-ring pulse. Render ONLY while a run
 * is genuinely live (data-gated) — it is a truth signal, not decoration. Pulse is
 * the shared .animate-orion-pulse keyframe, gated by the global
 * prefers-reduced-motion reset.
 *
 * Foundation: TASK-001 (build-spec synth.progressPrimitives).
 */

import { cn } from '@/lib/utils'

export interface PulseDotProps {
  /** Diameter in px (default 10). */
  size?: number
  className?: string
}

export function PulseDot({ size = 10, className }: PulseDotProps) {
  return (
    <span
      role="img"
      aria-label="live"
      style={{ width: size, height: size }}
      className={cn('rounded-dot inline-block shrink-0 bg-orion-gold animate-orion-pulse', className)}
    />
  )
}
