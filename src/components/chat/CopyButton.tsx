'use client'

import { Copy, Check } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Icon } from '@/components/ui/icon'
import { useCopyState } from '@/hooks/useCopyState'

export interface CopyButtonProps {
  /** Raw text/markdown to copy */
  text: string
  /** Hide the button (e.g., during streaming) */
  hidden?: boolean
  /** For user bubble: white icon instead of muted */
  variant?: 'default' | 'user'
  /**
   * 'overlay' (default): absolute hover button anchored to a `group/bubble`
   * container (agent text). 'inline': a small, static ghost icon for an external
   * action row (the user-message row beneath the bubble).
   */
  layout?: 'overlay' | 'inline'
}

/**
 * Copy-to-clipboard control. Feedback is a quiet inline swap of the copy glyph to
 * a gold check for ~2s — NO "Copied!" tooltip popup (it overlapped surrounding
 * messages and read as off-brand). The check + the `aria-label` flip carry the
 * confirmation.
 */
export function CopyButton({ text, hidden, variant = 'default', layout = 'overlay' }: CopyButtonProps) {
  const { state, copy } = useCopyState()

  if (hidden || !text?.trim()) return null

  const isCopied = state === 'copied'
  const isInline = layout === 'inline'

  return (
    <button
      data-testid="copy-button"
      type="button"
      onClick={() => copy(text)}
      className={cn(
        'rounded-xs cursor-pointer',
        'focus:outline-hidden focus:ring-2 focus:ring-orion-gold/50',
        isInline
          // Small ghost icon in the action row — always present (the prior
          // hover-reveal made it impossible to find), subtle at rest.
          ? 'p-0.5 transition-colors'
          : 'absolute bottom-1 right-2 p-1 opacity-0 group-hover/bubble:opacity-100 focus:opacity-100 transition-opacity duration-200 hover:bg-orion-surface/50',
      )}
      aria-label={isCopied ? 'Copied' : 'Copy message'}
    >
      <Icon
        icon={isCopied ? Check : Copy}
        size={isInline ? 'xs' : 'sm'}
        color={isCopied ? 'active' : 'muted'}
        className={!isInline && variant === 'user' && !isCopied ? 'text-white/60' : undefined}
      />
    </button>
  )
}
