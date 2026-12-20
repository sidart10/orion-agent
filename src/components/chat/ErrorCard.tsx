'use client'

/**
 * ErrorCard — personified error surface (v3, S6 spec).
 *
 * Replaces the flat inline 4-way error branch in ChatColumn with the mockup's
 * `.error-card`: red status dot (square, in a 14px gutter) + title +
 * two-clause explain + an action row. The action set follows the recoverable /
 * fatal / retrying split — gold Retry is WITHHELD for fatal errors so the only
 * forward move is "Ask Orion to fix" (AI-WITH-YOU: the user still owns the next
 * step, the agent doesn't silently give up).
 *
 * NO_LINES: no red left-strip — just the red dot + (future) destructive tag.
 * The title's `font-serif` class resolves to Inter (DESIGN.md §2 "No serif").
 */

import { Loader2 } from 'lucide-react'
import { motion, useReducedMotion, DURATION, EASE } from '@/lib/motion'
import { Button } from '@/components/ui/button'
import { OrionError } from '@/lib/sdk/types'
import { getUserFriendlyMessage, isRecoverableError } from '@/lib/sdk/errors'

export interface ErrorCardProps {
  error: Error
  /** Current retry attempt (0 = no retry yet). */
  retryAttempt: number
  /** Retry ceiling (MAX_RETRIES). */
  maxRetries: number
  /**
   * Whether a retry request is actually in flight. The "Retrying…" spinner is
   * only truthful while one is; a retry that failed before its stream started
   * leaves retryAttempt > 0 but must offer the Retry button again.
   */
  isInFlight?: boolean
  /** Sidecar startup error — its own recoverable branch. */
  isSidecar: boolean
  /** Retry handler (the existing ChatColumn `retry`). */
  onRetry: () => void
  /** Forward path — send a diagnostic message to Orion. */
  onAskOrionToFix: () => void
  /** Optional dismiss (fatal errors). */
  onDismiss?: () => void
}

/** Best-effort personified title; falls back to generic when no file is parseable. */
function deriveProblemTitle(error: Error): string {
  const match = error.message.match(/([\w.@-]+\.[a-zA-Z]{1,6})(?:[:\s)]|$)/)
  const file = match?.[1]?.split(/[/\\]/).pop()
  return file ? `Orion hit a problem reading ${file}` : 'Orion hit a problem'
}

export function ErrorCard({
  error,
  retryAttempt,
  maxRetries,
  isInFlight = true,
  isSidecar,
  onRetry,
  onAskOrionToFix,
  onDismiss,
}: ErrorCardProps) {
  const reduce = useReducedMotion()

  const recoverable = error instanceof OrionError ? isRecoverableError(error) : true
  const isRetrying = isInFlight && !isSidecar && retryAttempt > 0 && retryAttempt < maxRetries
  const isExhausted = !isSidecar && retryAttempt >= maxRetries
  const variant: 'retrying' | 'recoverable' | 'fatal' = isRetrying
    ? 'retrying'
    : isSidecar || recoverable
      ? 'recoverable'
      : 'fatal'

  const title = isSidecar
    ? 'Orion couldn’t start the AI engine'
    : variant === 'fatal'
      ? 'Orion can’t continue'
      : deriveProblemTitle(error)

  const explain = isRetrying
    ? `Retrying… attempt ${retryAttempt} of ${maxRetries}`
    : getUserFriendlyMessage(error)

  const retryLabel = isExhausted ? 'Try Again' : 'Retry'

  return (
    <motion.div
      className="mb-2 grid grid-cols-[14px_1fr] gap-x-3 bg-orion-surface px-4 pb-3.5 pt-4 shadow-sm"
      data-testid="error-card"
      initial={reduce ? false : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={reduce ? { duration: 0 } : { duration: DURATION.entrance, ease: EASE.luxury }}
    >
      {/* Red status dot — 7px SQUARE in the 14px gutter (NO left strip). */}
      <span className="mt-2 h-[7px] w-[7px] shrink-0 justify-self-center self-start bg-orion-error" />

      <div className="min-w-0">
        <p className="mb-1 font-serif text-[16px] font-normal leading-snug text-orion-fg">{title}</p>
        <p className="mb-3.5 text-[13px] leading-relaxed text-orion-fg-muted">{explain}</p>

        <div className="flex flex-wrap items-center gap-2">
          {variant === 'retrying' ? (
            <Button variant="default" size="sm" disabled>
              <Loader2 className="mr-1.5 h-3 w-3 animate-spin text-[#1A1A1A]" />
              Retrying
            </Button>
          ) : variant === 'recoverable' ? (
            <Button variant="default" size="sm" onClick={onRetry}>
              {retryLabel}
            </Button>
          ) : null}

          <Button variant="secondary" size="sm" onClick={onAskOrionToFix}>
            Ask Orion to fix
          </Button>

          {variant === 'fatal' && onDismiss && (
            <Button variant="tertiary" size="sm" onClick={onDismiss}>
              Dismiss
            </Button>
          )}
        </div>
      </div>
    </motion.div>
  )
}
