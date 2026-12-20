/**
 * Session Store
 * Epic 3: Session Persistence
 * Stories 3.9, 3.10, 3.15
 *
 * Zustand store for managing session state including:
 * - Current active session
 * - Recent sessions list
 * - Session loading/switching
 */

import { create } from 'zustand'
import type { RuntimeKind } from '@/lib/ipc/conversation'

/** Session type enum matching database schema */
export type SessionType = 'daily' | 'project' | 'inbox' | 'adhoc'

/** Session metadata for display in UI */
export interface SessionMetadata {
  id: string                    // Session ID format: orion-{type}-{date/id}
  conversationId: string        // TIGER-3 FIX: UUID for active request lookup (Phase 6.5)
  displayName: string           // "Daily - January 27, 2026" or "Project: Website"
  title?: string                // Auto-generated title from first message (Session Title Generation feature)
                                // UI priority: title || displayName
  type: SessionType
  lastActive: string            // ISO timestamp
  messageCount: number
  projectId?: string            // For project sessions
  projectName?: string          // Denormalized for display
  isCorrupted?: boolean         // Story 3.14 - corrupted sessions
  startedAt?: string            // E-D: ISO timestamp for duration derivation
  tags?: string                 // Comma-separated key:value pairs
  /**
   * Launchpad ephemeral-session flag (ISS-20260424-001 TASK-002).
   *
   * `true` while the session exists only in the store — no DB row yet.
   * Flipped to `false` by tauri-event-handlers on the first successful delta
   * (after ensure_session_row persists both tables atomically). On a
   * launchpad error with zero messages, the session is dropped from the
   * store via clearActiveSession() — no DB row is ever written.
   *
   * Absent/undefined on regular (already-persisted) sessions. Lives on
   * SessionMetadata (not just Session) so sidebar visibility filters can
   * distinguish "promoted this run" from historical zero-message junk.
   */
  ephemeral?: boolean
}

/** Chat message structure */
export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  createdAt: string
  toolCalls?: string
  toolResults?: string
  /** Phase 4: JSON-serialized ActivityItem[] for timeline persistence */
  activityStream?: string
  /** Phase 4: Token usage for analytics */
  inputTokens?: number
  outputTokens?: number
  cacheCreationTokens?: number
  cacheReadTokens?: number
  /** Migration 0014: Completion stats */
  costUsd?: number
  durationMs?: number
  stopReason?: string
  /** Migration 0017: JSON-serialized ContentBlockParam[] for multimodal messages */
  contentBlocks?: string
}

/** Full session with messages for active session */
export interface Session extends SessionMetadata {
  /** LEGACY Claude SDK session link — read only at compat boundaries
   *  (Spec 7 B4: new reads/writes use the runtime* fields below). */
  sdkSessionId?: string
  /** Spec 7 (B4, migration 0061): Pi runtime session identity. */
  runtimeSessionId?: string | null
  runtimeKind?: RuntimeKind | null
  legacySdkSessionId?: string | null
  conversationId: string        // TIGER-4: For message routing to correct sidecar
  messages: ChatMessage[]       // Loaded messages
  /** Whether more messages exist beyond what was loaded (pagination) */
  hasMoreMessages?: boolean
  /** Phase 4: Conversation-level token totals for analytics */
  totalInputTokens?: number
  totalOutputTokens?: number
  totalCostUsd?: string
}

interface SessionStore {
  // Current session
  activeSession: Session | null
  isLoadingSession: boolean
  sessionError: string | null

  // Recent sessions for selector
  recentSessions: SessionMetadata[]
  isLoadingRecent: boolean

  // Active request tracking (Phase 6 - Running Indicator)
  // TIGER-1 FIX: Use conversationId as Map key (matches event routing), not sessionId
  activeRequests: Map<string, boolean>

  // Actions
  setActiveSession: (session: Session | null) => void
  setRecentSessions: (sessions: SessionMetadata[]) => void
  setLoadingSession: (loading: boolean) => void
  setSessionError: (error: string | null) => void
  setLoadingRecent: (loading: boolean) => void

  // Active request tracking actions
  setActiveRequest: (conversationId: string, isActive: boolean) => void
  hasActiveRequest: (conversationId: string) => boolean

  // Session title update (real-time title generation)
  updateActiveSessionTitle: (conversationId: string, title: string) => void

  // Session project sync (Phase 6: link session to project)
  updateSessionProject: (conversationId: string, projectId: string | null, projectName?: string) => void

  // Launchpad ephemeral-session promotion: flip ephemeral flag to false after
  // ensure_session_row successfully persists both tables (ISS-20260424-001)
  promoteEphemeral: (conversationId: string) => void

  // Session rename: update title in both activeSession and recentSessions
  renameSession: (conversationId: string, newTitle: string) => void

  // Remove session from sidebar list (for archive/delete)
  removeSession: (conversationId: string) => void

  // Prepend older messages for pagination (Load More)
  prependMessages: (messages: ChatMessage[]) => void

  // Project path invalidation: clear project binding without triggering SDK session reset
  clearProjectBinding: (conversationId: string) => void

  // Store reset (Phase 9: sign-out data isolation)
  reset: () => void
}

const initialSessionState = {
  activeSession: null as Session | null,
  isLoadingSession: false,
  sessionError: null as string | null,
  recentSessions: [] as SessionMetadata[],
  isLoadingRecent: false,
  activeRequests: new Map<string, boolean>(),
}

export const useSessionStore = create<SessionStore>((set, get) => ({
  ...initialSessionState,

  setActiveSession: (session) => set({ activeSession: session, sessionError: null }),
  setRecentSessions: (sessions) => set({ recentSessions: sessions }),
  setLoadingSession: (loading) => set({ isLoadingSession: loading }),
  setSessionError: (error) => set({ sessionError: error }),
  setLoadingRecent: (loading) => set({ isLoadingRecent: loading }),

  // Phase 6.1: Active request tracking
  // TIGER-1 FIX: Use conversationId (matches event routing), not sessionId
  setActiveRequest: (conversationId, isActive) => {
    set((state) => {
      const newMap = new Map(state.activeRequests)
      if (isActive) {
        newMap.set(conversationId, true)
      } else {
        newMap.delete(conversationId)
      }
      return { activeRequests: newMap }
    })
  },

  hasActiveRequest: (conversationId) => {
    return get().activeRequests.has(conversationId)
  },

  // Session Title Generation: Update active session title in real-time
  // Called after title is extracted from first user message
  // Updates BOTH activeSession (header) AND recentSessions (sidebar) for instant UI feedback
  updateActiveSessionTitle: (conversationId, title) => {
    set((state) => {
      const updates: Partial<SessionStore> = {}

      // Update activeSession if it matches
      if (state.activeSession?.conversationId === conversationId) {
        updates.activeSession = {
          ...state.activeSession,
          title,
        }
      }

      // Also update in recentSessions list (sidebar)
      updates.recentSessions = state.recentSessions.map((session) =>
        session.conversationId === conversationId
          ? { ...session, title }
          : session
      )

      return updates
    })
  },

  // Phase 6: Sync session store when project is linked via ProjectSelector
  // Updates BOTH activeSession AND recentSessions for instant UI feedback
  updateSessionProject: (conversationId, projectId, projectName) => {
    set((state) => {
      const updates: Partial<SessionStore> = {}

      // Update activeSession if it matches
      if (state.activeSession?.conversationId === conversationId) {
        updates.activeSession = {
          ...state.activeSession,
          projectId: projectId ?? undefined,
          projectName: projectName,
          // Update type from adhoc to project when linking (but preserve other types)
          type:
            state.activeSession.type === 'adhoc' && projectId
              ? 'project'
              : state.activeSession.type,
        }
      }

      // Also update in recentSessions list (sidebar)
      updates.recentSessions = state.recentSessions.map((session) =>
        session.conversationId === conversationId
          ? {
              ...session,
              projectId: projectId ?? undefined,
              projectName,
              type:
                session.type === 'adhoc' && projectId ? 'project' : session.type,
            }
          : session
      )

      return updates
    })
  },

  // #609/#613: the old `resetRuntimeForProjectSwitch` action (null the
  // runtime session id + projectSwitchPending flag → resetSdkSession) was
  // REMOVED, not just orphaned. A project switch preserves the entire
  // runtime identity — clearing it in memory while the DB keeps it
  // fail-closes the next send. Do not reintroduce a runtime reset on any
  // project-switch path.

  // Launchpad ephemeral-session promotion (ISS-20260424-001 TASK-002):
  // flip ephemeral flag to false once ensure_session_row has persisted both
  // tables. No-op if the active session's conversationId doesn't match or
  // if the session is already non-ephemeral.
  //
  // 2026-06-10: also prepends the freshly-persisted session to
  // recentSessions. Ephemeral sessions are deliberately kept OUT of the
  // recents list (so abandoned New Session clicks leave no sidebar trace);
  // promotion is the moment the session becomes real, so this is where it
  // enters RECENT.
  promoteEphemeral: (conversationId) => {
    set((state) => {
      if (
        state.activeSession?.conversationId !== conversationId ||
        !state.activeSession.ephemeral
      ) {
        return { activeSession: state.activeSession }
      }
      const promoted = { ...state.activeSession, ephemeral: false }
      const { messages: _messages, ...metadataOnly } = promoted
      return {
        activeSession: promoted,
        recentSessions: [
          metadataOnly,
          ...(state.recentSessions ?? []).filter((s) => s.id !== promoted.id),
        ],
      }
    })
  },

  renameSession: (conversationId, newTitle) => {
    set((state) => {
      const updates: Partial<SessionStore> = {}
      if (state.activeSession?.conversationId === conversationId) {
        updates.activeSession = {
          ...state.activeSession,
          title: newTitle,
          displayName: newTitle,
        }
      }
      updates.recentSessions = state.recentSessions.map((s) =>
        s.conversationId === conversationId
          ? { ...s, title: newTitle, displayName: newTitle }
          : s
      )
      return updates
    })
  },

  prependMessages: (messages) => {
    set((state) => {
      if (!state.activeSession) return state
      return {
        activeSession: {
          ...state.activeSession,
          messages: [...messages, ...state.activeSession.messages],
          hasMoreMessages: messages.length >= 50,
        },
      }
    })
  },

  removeSession: (conversationId) => {
    set((state) => {
      const updates: Partial<SessionStore> = {
        recentSessions: state.recentSessions.filter(
          (s) => s.conversationId !== conversationId
        ),
      }
      // If the active session is the one being removed, clear it
      if (state.activeSession?.conversationId === conversationId) {
        updates.activeSession = null
      }
      return updates
    })
  },

  // Project path invalidation: clear project binding without triggering SDK session reset.
  // sdkSessionId is intentionally NOT cleared — the sidecar's stale session retry path
  // fires when the cwd changes, injecting conversation context via conversation-context.mjs.
  clearProjectBinding: (conversationId) => {
    set((state) => {
      const updates: Partial<SessionStore> = {}

      if (state.activeSession?.conversationId === conversationId) {
        updates.activeSession = {
          ...state.activeSession,
          projectId: undefined,
          projectName: undefined,
          type: 'adhoc',
        }
      }

      updates.recentSessions = state.recentSessions.map((session) =>
        session.conversationId === conversationId
          ? { ...session, projectId: undefined, projectName: undefined, type: 'adhoc' as SessionType }
          : session
      )

      return updates
    })
  },

  // Phase 9: Reset to initial state on sign-out
  reset: () => set(initialSessionState),
}))

// Expose for E2E testing
if (typeof window !== 'undefined' && process.env.NODE_ENV === 'development') {
  window.__SESSION_STORE__ = useSessionStore
}
