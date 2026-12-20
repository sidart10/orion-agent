/**
 * Command Center Store
 *
 * Zustand store for cross-session AskUser question surfacing.
 * When ANY background session receives a QUESTION_REQUEST, it gets
 * written here so the Command Center dashboard can display it.
 *
 * Phase 5 of Command Center implementation plan.
 *
 * @see src/lib/sdk/streaming-session/tauri-event-handlers.ts -- writes to this store
 */

import { create } from 'zustand'
import type { TimeFilter } from '@/lib/para/task-filters'

// =============================================================================
// Types
// =============================================================================

export interface AskUserOption {
  label: string
  value: string
  description?: string
}

export interface PendingAskUser {
  /** Conversation this question belongs to */
  conversationId: string
  /** Unique request ID for correlating response */
  requestId: string
  /** The question text to display */
  question: string
  /** Available options for option-based questions (empty for free-text) */
  options: AskUserOption[]
  /** Display title for the session (shown in Command Center) */
  sessionTitle: string
  /** Timestamp when the question arrived */
  timestamp: number
}

/** Single source of truth for Command Center tab identifiers */
export type CommandCenterTab = 'overview' | 'board' | 'list' | 'calendar'

/** Quick Prompt mode — Cmd+K "Ask AI" flow */
export interface QuickPromptState {
  /** Whether the command palette is showing quick prompt results */
  isQuickPromptActive: boolean
  /** Current search/prompt text in the command palette */
  quickPromptText: string
}

// =============================================================================
// Store Interface
// =============================================================================

export interface CommandCenterStore {
  // State
  pendingAskUsers: PendingAskUser[]

  /** Active tab in the Command Center multi-view */
  activeTab: CommandCenterTab
  /** Time-range filter for task display */
  timeFilter: TimeFilter
  /** Project filter — project ID or 'all' */
  projectFilter: string

  /** Quick Prompt: whether the palette input currently qualifies as a prompt */
  isQuickPromptActive: boolean
  /** Quick Prompt: current text in the command palette input */
  quickPromptText: string

  // Actions
  /** Add a new AskUser prompt (prepends, deduplicates by requestId) */
  addAskUser: (item: PendingAskUser) => void
  /** Remove a specific AskUser by requestId (when answered) */
  removeAskUser: (requestId: string) => void
  /** Remove all pending questions for a conversation (when session ends) */
  clearAskUsersForSession: (conversationId: string) => void

  /** Switch the active Command Center tab */
  setActiveTab: (tab: CommandCenterTab) => void
  /** Update the time filter */
  setTimeFilter: (f: TimeFilter) => void
  /** Update the project filter */
  setProjectFilter: (id: string) => void

  /** Update the quick prompt text and active state */
  setQuickPromptText: (text: string) => void
  /** Reset quick prompt state (on palette close) */
  clearQuickPrompt: () => void

  /** Reset to initial state (Phase 9: sign-out data isolation) */
  reset: () => void
}

// =============================================================================
// Store Implementation
// =============================================================================

export const useCommandCenterStore = create<CommandCenterStore>((set) => ({
  pendingAskUsers: [],
  activeTab: 'overview',
  timeFilter: 'all',
  projectFilter: 'all',
  isQuickPromptActive: false,
  quickPromptText: '',

  addAskUser: (item) =>
    set((state) => {
      // Deduplicate by requestId -- if already present, skip
      if (state.pendingAskUsers.some((p) => p.requestId === item.requestId)) {
        return state
      }
      return {
        pendingAskUsers: [item, ...state.pendingAskUsers],
      }
    }),

  removeAskUser: (requestId) =>
    set((state) => ({
      pendingAskUsers: state.pendingAskUsers.filter(
        (p) => p.requestId !== requestId
      ),
    })),

  clearAskUsersForSession: (conversationId) =>
    set((state) => ({
      pendingAskUsers: state.pendingAskUsers.filter(
        (p) => p.conversationId !== conversationId
      ),
    })),

  setActiveTab: (tab) => set({ activeTab: tab }),
  setTimeFilter: (f) => set({ timeFilter: f }),
  setProjectFilter: (id) => set({ projectFilter: id }),

  setQuickPromptText: (text) => set({
    quickPromptText: text,
    isQuickPromptActive: text.trim().length > 0,
  }),
  clearQuickPrompt: () => set({ quickPromptText: '', isQuickPromptActive: false }),

  // Phase 9: Reset to initial state on sign-out
  reset: () => set({
    pendingAskUsers: [],
    activeTab: 'overview',
    timeFilter: 'all',
    projectFilter: 'all',
    isQuickPromptActive: false,
    quickPromptText: '',
  }),
}))
