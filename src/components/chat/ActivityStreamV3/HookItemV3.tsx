'use client'

/**
 * HookItemV3 Component
 *
 * Display hook execution in activity stream.
 * Hooks run at lifecycle points and inject context or control permissions.
 *
 * Epic A5: Hooks Integration
 */

import { memo } from 'react'
import { Plug, Check, X } from 'lucide-react'
import { cn } from '@/lib/utils'

export interface HookItemV3Props {
  /** Hook name (e.g., 'memory-awareness.mjs') */
  name: string
  /** Hook event type (e.g., 'UserPromptSubmit', 'PreToolUse') */
  hookEventType?: string
  /** Whether hook succeeded */
  success: boolean
  /** Duration in milliseconds */
  durationMs?: number
  /** Error message if failed */
  error?: string
  className?: string
}

/**
 * HookItemV3 - Hook execution display
 *
 * Shows hook name, event type badge, duration, and error if failed.
 */
export const HookItemV3 = memo(function HookItemV3({
  name,
  hookEventType,
  success,
  durationMs,
  error,
  className,
}: HookItemV3Props) {
  return (
    <div
      className={cn('flex items-center gap-2 py-0.5', className)}
      data-testid="hook-item-v3"
    >
      {/* Status indicator */}
      {success ? (
        <span className="text-orion-success">
          <Check className="w-3 h-3" data-testid="success-icon" />
        </span>
      ) : (
        <span className="text-orion-error">
          <X className="w-3 h-3" data-testid="error-icon" />
        </span>
      )}

      {/* Hook icon */}
      <Plug className="w-3 h-3 text-orion-fg-subtle" />

      {/* Hook name */}
      <span className="text-orion-xs text-orion-fg-muted" data-testid="hook-name">
        {name}
      </span>

      {/* Event type badge */}
      {hookEventType && (
        <span
          className="text-2xs text-orion-fg-subtle bg-orion-fg-subtle/10 px-1 rounded"
          data-testid="event-type-badge"
        >
          {hookEventType}
        </span>
      )}

      {/* Duration */}
      {durationMs !== undefined && (
        <span className="text-orion-2xs text-orion-fg-subtle ml-auto" data-testid="duration">
          {durationMs}ms
        </span>
      )}

      {/* Error message (truncated) */}
      {error && (
        <span
          className="text-orion-2xs text-orion-error truncate max-w-[150px]"
          title={error}
          data-testid="error-message"
        >
          {error}
        </span>
      )}
    </div>
  )
})
