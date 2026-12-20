'use client'

/**
 * InterruptedWorkBanner
 *
 * Shown after session restore when the last assistant message had in-flight
 * tool calls that were interrupted by an app restart. Offers a one-click
 * "Continue" action that sends a message to Claude with full conversation
 * context — Claude already knows what was happening and re-plans.
 */

import { useMemo } from 'react'
import { RotateCcw, X } from 'lucide-react'
import type { ActivityItem } from './activity-types'

interface InterruptedWorkBannerProps {
  activityStream: ActivityItem[]
  visible: boolean
  onContinue: () => void
  onDismiss: () => void
}

export function InterruptedWorkBanner({
  activityStream,
  visible,
  onContinue,
  onDismiss,
}: InterruptedWorkBannerProps) {
  const interruptedCount = useMemo(
    () => activityStream.filter((item) =>
      (item.type === 'tool' || item.type === 'subagent') && item.status === 'interrupted'
    ).length,
    [activityStream]
  )

  if (!visible || interruptedCount === 0) return null

  return (
    <div
      className="mx-3 mb-2 px-4 py-2.5 bg-orion-warning/10 border border-orion-warning/20 flex items-center gap-3 animate-in fade-in duration-300"
      data-testid="interrupted-work-banner"
    >
      <RotateCcw className="w-4 h-4 text-orion-warning flex-shrink-0" />
      <span className="text-sm text-orion-warning flex-1">
        {interruptedCount} operation{interruptedCount > 1 ? 's were' : ' was'} interrupted
      </span>
      <button
        type="button"
        onClick={onContinue}
        className="text-[11px] font-semibold text-orion-gold hover:text-orion-fg transition-colors px-2 py-1"
        data-testid="interrupted-continue-btn"
      >
        Continue
      </button>
      <button
        type="button"
        onClick={onDismiss}
        className="text-orion-fg-subtle hover:text-orion-fg-muted transition-colors"
        data-testid="interrupted-dismiss-btn"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  )
}
