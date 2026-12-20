'use client'

/**
 * MessageActionsMenu — per-message "⋯" menu (TASK-002, chat-v3 chunk-2
 * chat-copy-export panels 01/02).
 *
 * Deliberately NOT a floating hover bar — it's a single quiet glyph that lives
 * in the SAME action row as the existing inline CopyButton (so it appears
 * exactly where copy already does, no new chrome). It opens the blessed
 * Pattern-A DropdownMenu with copy variants.
 *
 * Plain-text Copy stays the default affordance (CopyButton, with its glyph-swap
 * confirm). This menu adds the format variants. No toast — consistent with the
 * shipped no-toast decision (CopyButton.tsx). Share / Copy-link / Quote are NOT
 * rendered: they have no backing yet (export subsystem = T4), and Orion's rule
 * is to never render an unwired affordance.
 */

import { MoreHorizontal, Copy, FileText, Braces } from 'lucide-react'
import { cn } from '@/lib/utils'
import { DropdownMenu } from '@/components/ui/dropdown-menu'
import { useCopyState } from '@/hooks/useCopyState'
import { messageToMarkdown, messageToJSON, type MessageRole } from '@/lib/chat/message-copy'

interface MessageActionsMenuProps {
  text: string
  role: MessageRole
  /** 'user' tints the glyph for the gold user bubble. */
  variant?: 'default' | 'user'
  className?: string
}

export function MessageActionsMenu({ text, role, variant = 'default', className }: MessageActionsMenuProps) {
  const { copy } = useCopyState()

  if (!text?.trim()) return null

  return (
    <DropdownMenu
      align={variant === 'user' ? 'right' : 'left'}
      side="bottom"
      trigger={
        <button
          type="button"
          aria-label="More message actions"
          className={cn(
            'p-0.5 rounded-xs cursor-pointer transition-colors',
            'focus:outline-hidden focus:ring-2 focus:ring-orion-gold/50',
            variant === 'user'
              ? 'text-white/60 hover:text-white'
              : 'text-orion-fg-faint hover:text-orion-fg-muted',
            className,
          )}
        >
          <MoreHorizontal className="w-3.5 h-3.5" />
        </button>
      }
      items={[
        { label: 'Copy text', icon: Copy, onClick: () => copy(text) },
        { label: 'Copy as Markdown', icon: FileText, onClick: () => copy(messageToMarkdown(text, role)) },
        { label: 'Copy as JSON', icon: Braces, onClick: () => copy(messageToJSON(text, role)) },
      ]}
    />
  )
}
