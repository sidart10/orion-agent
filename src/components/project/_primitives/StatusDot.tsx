/**
 * StatusDot — single source of truth for status/liveness visualization.
 *
 * Two enum families share one dot:
 *  - PARA task status (migration 0034): todo | queued | in_progress | done | blocked
 *  - Session liveness (Sessions tab):   active | recent | idle
 *
 * Always paired with a lowercase status label by the caller (gold text for
 * in_progress/active, red for blocked). `in_progress` = gold + STATIC glow;
 * `active` (liveness) = gold + the shared .animate-orion-pulse keyframe (gated by
 * the global prefers-reduced-motion reset — pure CSS, no motion/react needed).
 *
 * Foundation: TASK-001 (build-spec synth.progressPrimitives).
 */

import { cn } from '@/lib/utils'

export type StatusVariant =
  | 'todo'
  | 'queued'
  | 'in_progress'
  | 'done'
  | 'blocked'
  | 'active'
  | 'recent'
  | 'idle'

export interface StatusDotProps {
  variant: StatusVariant
  /** Diameter in px (default 8). */
  size?: number
  /** Force-disable the pulse on the `active` liveness variant. */
  pulse?: boolean
  className?: string
}

const VARIANT_CLASS: Record<StatusVariant, string> = {
  in_progress: 'bg-orion-gold',
  todo: 'bg-transparent border border-orion-fg-subtle',
  queued: 'bg-orion-fg-muted',
  done: 'bg-orion-fg-muted opacity-[0.55]',
  blocked: 'bg-transparent border-[1.5px] border-orion-error/60',
  active: 'bg-orion-gold',
  recent: 'bg-orion-success',
  idle: 'bg-transparent border border-orion-fg-subtle',
}

const IN_PROGRESS_GLOW = '0 0 0 3px color-mix(in srgb, var(--orion-gold) 8%, transparent)'

export function StatusDot({ variant, size = 8, pulse = true, className }: StatusDotProps) {
  const animate = pulse && variant === 'active'
  return (
    <span
      role="img"
      aria-label={`status: ${variant}`}
      style={{
        width: size,
        height: size,
        ...(variant === 'in_progress' ? { boxShadow: IN_PROGRESS_GLOW } : {}),
      }}
      className={cn(
        'rounded-dot inline-block shrink-0',
        VARIANT_CLASS[variant],
        animate && 'animate-orion-pulse',
        className,
      )}
    />
  )
}
