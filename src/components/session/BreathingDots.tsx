/**
 * BreathingDots Component
 * Three-dot breathing animation for running sessions
 * Sidebar Final Implementation Phase 2
 */

import { cn } from '@/lib/utils'

export interface BreathingDotsProps {
  /** Optional CSS class */
  className?: string
}

export function BreathingDots({ className }: BreathingDotsProps) {
  return (
    <div
      className={cn('flex gap-0.5 items-center shrink-0 w-3.5', className)}
      role="status"
      aria-label="Session is processing"
    >
      <div className="w-1 h-1 rounded-full bg-orion-gold breathing-dot-1" />
      <div className="w-1 h-1 rounded-full bg-orion-gold breathing-dot-2" />
      <div className="w-1 h-1 rounded-full bg-orion-gold breathing-dot-3" />
    </div>
  )
}
