'use client'

/**
 * StatusDot Component
 *
 * Gold dot indicator that pulses when active.
 * Used as the leading indicator in Activity Stream V3.
 */

import { cn } from '@/lib/utils'

export interface StatusDotProps {
  /** Whether the dot should animate (pulse) */
  isActive: boolean
  /** Show error state (red dot) */
  hasError?: boolean
  className?: string
}

/**
 * StatusDot - Pulsing gold indicator
 *
 * - Active: gold with pulse animation
 * - Error: red, no pulse
 * - Inactive: gold, no pulse
 */
export function StatusDot({ isActive, hasError, className }: StatusDotProps) {
  return (
    <span
      data-testid="status-dot"
      className={cn(
        'w-2 h-2 rounded-full shrink-0',
        hasError ? 'bg-orion-error' : 'bg-orion-gold',
        isActive && !hasError && 'status-dot-active',
        className
      )}
      aria-hidden="true"
    />
  )
}
