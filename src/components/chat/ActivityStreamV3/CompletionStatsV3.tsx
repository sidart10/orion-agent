'use client'

import { memo } from 'react'
import { cn } from '@/lib/utils'

export interface CompletionStatsV3Props {
  costUsd: number
  tokenCount: number
  durationMs: number
  stopReason: string
  className?: string
}

export const CompletionStatsV3 = memo(function CompletionStatsV3({
  costUsd,
  tokenCount,
  durationMs,
  stopReason,
  className,
}: CompletionStatsV3Props) {
  const isNormalStop = stopReason === 'end_turn' || stopReason === 'tool_use'
  const formattedTokens = tokenCount >= 1000
    ? `${(tokenCount / 1000).toFixed(1)}k`
    : `${tokenCount}`
  const formattedCost = costUsd > 0 ? `$${costUsd.toFixed(3)}` : null
  const formattedDuration = durationMs >= 1000
    ? `${(durationMs / 1000).toFixed(1)}s`
    : `${durationMs}ms`

  return (
    <div
      className={cn(
        'flex items-center gap-2 text-orion-2xs text-orion-fg-subtle py-1',
        className
      )}
      data-testid="completion-stats-v3"
    >
      <span>{formattedTokens} tokens</span>
      {formattedCost && (
        <>
          <span className="text-orion-fg-muted/30">|</span>
          <span>{formattedCost}</span>
        </>
      )}
      <span className="text-orion-fg-muted/30">|</span>
      <span>{formattedDuration}</span>
      {!isNormalStop && (
        <>
          <span className="text-orion-fg-muted/30">|</span>
          <span className="text-orion-warning" data-testid="stop-reason-warning">
            Stopped: {stopReason}
          </span>
        </>
      )}
    </div>
  )
})
