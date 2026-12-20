'use client'

/**
 * Spinner Component
 *
 * Tiny gold spinner for tool/activity status.
 * Uses CSS border animation (not Lucide icon).
 */

import { cn } from '@/lib/utils'

export interface SpinnerProps {
  /** Size in pixels (sm: 8px, md: 12px) */
  size?: 'sm' | 'md'
  className?: string
}

/**
 * Spinner - CSS-based gold spinner
 *
 * Uses border animation for lightweight, consistent appearance.
 */
export function Spinner({ size = 'md', className }: SpinnerProps) {
  const sizeClass = size === 'sm' ? 'w-2 h-2' : 'w-3 h-3'

  return (
    <span
      data-testid="spinner"
      className={cn(
        sizeClass,
        'border border-orion-gold border-t-transparent rounded-full animate-spin shrink-0',
        className
      )}
      aria-hidden="true"
    />
  )
}
