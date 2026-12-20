/**
 * MessageFeedback - Thumbs up/down for Langfuse user feedback
 *
 * Shows after a completed agent message when Langfuse traceId is available.
 * Simple state machine: idle -> sending -> sent
 */

'use client'

import { useState, useCallback } from 'react'
import { ThumbsUp, ThumbsDown, Check, Loader2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { sendFeedback } from '@/lib/ipc/feedback'
import { logger } from '@/lib/logger'

interface MessageFeedbackProps {
  traceId: string
  conversationId: string
  className?: string
}

type FeedbackState = 'idle' | 'sending' | 'sent'

export function MessageFeedback({ traceId, conversationId, className }: MessageFeedbackProps) {
  const [state, setState] = useState<FeedbackState>('idle')
  const [selectedRating, setSelectedRating] = useState<number | null>(null)

  const handleFeedback = useCallback(async (rating: number) => {
    if (state !== 'idle') return
    setState('sending')
    setSelectedRating(rating)
    try {
      await sendFeedback({ traceId, rating, conversationId })
      setState('sent')
    } catch (err) {
      logger.error('[MessageFeedback] Failed to send feedback:', err)
      setState('idle')
      setSelectedRating(null)
    }
  }, [traceId, conversationId, state])

  if (state === 'sent') {
    return (
      <div className={cn('flex items-center gap-1 text-xs text-orion-fg-muted', className)}>
        <Check className="h-3 w-3" />
        <span>Thanks</span>
      </div>
    )
  }

  return (
    <div className={cn('flex items-center gap-1', className)}>
      <button
        onClick={() => handleFeedback(1)}
        disabled={state === 'sending'}
        className={cn(
          'rounded-sm p-1 text-orion-fg-muted hover:text-orion-fg',
          'transition-colors disabled:opacity-50',
          selectedRating === 1 && 'text-orion-fg'
        )}
        title="Good response"
        aria-label="Thumbs up"
      >
        {state === 'sending' && selectedRating === 1 ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <ThumbsUp className="h-3.5 w-3.5" />
        )}
      </button>
      <button
        onClick={() => handleFeedback(0)}
        disabled={state === 'sending'}
        className={cn(
          'rounded-sm p-1 text-orion-fg-muted hover:text-orion-fg',
          'transition-colors disabled:opacity-50',
          selectedRating === 0 && 'text-orion-fg'
        )}
        title="Bad response"
        aria-label="Thumbs down"
      >
        {state === 'sending' && selectedRating === 0 ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <ThumbsDown className="h-3.5 w-3.5" />
        )}
      </button>
    </div>
  )
}
