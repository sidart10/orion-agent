/**
 * QuickPromptInput — "Ask AI" entry in the Command Palette
 *
 * Renders a selectable item in the command palette results when the user's
 * input text doesn't match any existing command. Selecting it (Enter or click)
 * creates a new chat session with the typed text as the first message.
 *
 * Flow: User types in Cmd+K palette -> no command match -> "Ask AI" item shown
 *       -> Enter/click -> pendingPromptStore.setPending() -> createSession()
 *       -> switch to chat view -> palette closes -> ChatColumn auto-sends
 *
 * @see src/stores/pendingPromptStore.ts — cross-page prompt injection
 * @see src/components/chat/ChatColumn.tsx — consumes pending prompt
 * @see src/components/layout/AppShell.tsx — session creation pattern
 */

'use client'

import { useCallback } from 'react'
import { Sparkles } from 'lucide-react'
import { usePendingPromptStore } from '@/stores/pendingPromptStore'
import { createSession } from '@/lib/ipc/conversation'
import { useSessionStore } from '@/stores/sessionStore'
import { useLayoutStore } from '@/stores/layoutStore'
import { useProjectStore } from '@/stores/projectStore'
import { RECENT_SESSIONS_LIMIT } from '@/hooks/useSessionLoader'
import type { ChatMessage } from '@/stores/sessionStore'

interface QuickPromptInputProps {
  /** The prompt text from the command palette search input */
  promptText: string
  /** Callback to close the command palette after submission */
  onDismiss: () => void
  /** Whether this item is currently highlighted/selected */
  isSelected?: boolean
}

export function QuickPromptInput({ promptText, onDismiss, isSelected }: QuickPromptInputProps) {
  const handleSubmit = useCallback(async () => {
    const trimmed = promptText.trim()
    if (!trimmed) return

    try {
      // Store prompt for ChatColumn to auto-send after session activates
      usePendingPromptStore.getState().setPending({ message: trimmed })

      // Create new ad-hoc session
      const { sessionId, conversationId } = await createSession('adhoc')

      const newSession = {
        id: sessionId,
        displayName: `Session at ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
        type: 'adhoc' as const,
        lastActive: new Date().toISOString(),
        messageCount: 0,
        conversationId,
        messages: [] as ChatMessage[],
      }

      // Activate session
      useSessionStore.getState().setActiveSession(newSession)

      // Switch to chat view
      useLayoutStore.getState().setViewMode('chat')
      useProjectStore.getState().exitProjectView()

      // Update recent sessions list
      const { messages: _, ...metadataOnly } = newSession
      const recentSessions = useSessionStore.getState().recentSessions || []
      useSessionStore.getState().setRecentSessions([
        metadataOnly,
        ...recentSessions.filter(s => s.id !== sessionId).slice(0, RECENT_SESSIONS_LIMIT - 1),
      ])

      // Close the palette
      onDismiss()
    } catch (error) {
      console.error('[QuickPromptInput] Failed to create session:', error)
      // Clear the pending prompt so it doesn't fire later
      usePendingPromptStore.getState().consume()
    }
  }, [promptText, onDismiss])

  return (
    <button
      type="button"
      data-testid="quick-prompt-ask-ai"
      className={[
        'flex items-center gap-3 w-full px-4 py-3 text-left transition-colors duration-100',
        'focus:outline-hidden focus-visible:ring-2 focus-visible:ring-orion-gold focus-visible:ring-offset-2 focus-visible:ring-offset-orion-surface',
        isSelected
          ? 'bg-orion-gold/[0.08] text-orion-fg'
          : 'text-orion-fg-muted hover:bg-orion-gold/[0.04] hover:text-orion-fg',
      ].join(' ')}
      onClick={handleSubmit}
    >
      <Sparkles className="w-4 h-4 text-orion-gold shrink-0" />
      <div className="flex-1 min-w-0">
        <span className="text-sm truncate block">
          {promptText}
        </span>
      </div>
      <span className="text-2xs text-orion-fg-subtle uppercase tracking-wider shrink-0">
        Ask AI
      </span>
    </button>
  )
}
