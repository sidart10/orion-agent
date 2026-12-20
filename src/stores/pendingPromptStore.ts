/**
 * Pending Prompt Store
 *
 * Cross-page prompt injection for the chat-driven automation UX.
 * When the user clicks "+ New" or "Edit" on the automations page,
 * we store a prompt here, navigate to the chat page, and ChatColumn
 * picks it up via consume().
 *
 * @see src/components/settings/AutomationsSection.tsx — sets pending
 * @see src/components/chat/ChatColumn.tsx — consumes pending
 */

import { create } from 'zustand'
import type { ContentBlockParam } from '@/lib/sdk/content-blocks'

export interface PendingPrompt {
  /** The message text to auto-send */
  message: string
  /** Optional content blocks (images, files) to attach when sending */
  contentBlocks?: ContentBlockParam[]
  /** Optional automation context (for edit flows) */
  automationContext?: {
    jobId: string
    name: string
    config: string // JSON-serialized CronJobRecord
  }
  /** Origin of this prompt — used by consumers to apply source-specific behavior */
  source?: 'onboarding' | 'automation' | 'selection' | 'annotation'
  /** False means prefill the composer without ChatColumn auto-dispatching it. */
  autoSend?: boolean
}

interface PendingPromptStore {
  pending: PendingPrompt | null
  setPending: (prompt: PendingPrompt) => void
  /** Returns and clears the pending prompt (idempotent) */
  consume: () => PendingPrompt | null
  /** Reset to initial state (Phase 9: sign-out data isolation) */
  reset: () => void
}

export const usePendingPromptStore = create<PendingPromptStore>((set, get) => ({
  pending: null,
  setPending: (prompt) => set({ pending: prompt }),
  consume: () => {
    const current = get().pending
    if (current) set({ pending: null })
    return current
  },

  // Phase 9: Reset to initial state on sign-out
  reset: () => set({ pending: null }),
}))
