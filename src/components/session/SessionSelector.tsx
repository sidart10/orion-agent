/**
 * SessionSelector Component
 * Story 3.10: Session Selector UI
 * v3-10 LEFT sidebar port (TASK-002): Recent now shows ONLY ad-hoc sessions
 * (project-attached sessions live nested under their project in ProjectsSection).
 * Switch logic is extracted into the shared useSessionSwitch hook.
 *
 * Displays recent ad-hoc sessions list in sidebar with selection capability.
 */

'use client'

import { useState, useMemo, useCallback } from 'react'
import { cn } from '@/lib/utils'
import { useShallow } from 'zustand/react/shallow'
import { useSessionStore } from '@/stores/sessionStore'
import type { SessionMetadata } from '@/stores/sessionStore'
import { useSidebarPinStore } from '@/stores/sidebarPinStore'
import { useSessionSwitch } from '@/hooks/useSessionSwitch'
import { useArchiveWithUndo } from '@/hooks/useArchiveWithUndo'
import { renameSession } from '@/lib/ipc/conversation'
import { logger } from '@/lib/logger'
import { selectSidebarSessions } from '@/lib/sessions/sidebar-grouping'
import { SessionRow } from '@/components/sidebar/SessionRow'
import { resolveSessionRowState } from '@/components/sidebar/sessionRowState'

export interface SessionSelectorProps {
  /** Whether sidebar is in collapsed mode */
  isCollapsed?: boolean
  /** Maximum sessions to display */
  maxSessions?: number
  className?: string
}

export function SessionSelector({
  isCollapsed = false,
  maxSessions = 5,
  className,
}: SessionSelectorProps) {
  // Selector subscription (useShallow) — re-render only when one of THESE
  // slices changes, not on every sessionStore mutation (e.g. activeRequests Map
  // churn during streaming). The Recent list is always-mounted (review SYS-3 /
  // perf-001; ContextSidebar.tsx is the in-repo reference).
  const {
    activeSession,
    recentSessions,
    isLoadingRecent,
    hasActiveRequest, // Phase 7: For running indicator
  } = useSessionStore(
    useShallow((s) => ({
      activeSession: s.activeSession,
      recentSessions: s.recentSessions,
      isLoadingRecent: s.isLoadingRecent,
      hasActiveRequest: s.hasActiveRequest,
    })),
  )

  // Subscribe to the pins array (stable store reference, not a fresh selector
  // result) so pin/unpin re-renders the affected rows. Per-row pin state is a
  // primitive `.some(...)` computed locally below.
  const pins = useSidebarPinStore((s) => s.pins)

  // Phase 1C: Tag filter
  const [tagFilter, setTagFilter] = useState<string | null>(null)

  // Step E: how many Recent rows to show. Initialized from the maxSessions prop
  // so default behavior is unchanged (5). "Show more" reveals a page of 10 from
  // the already-loaded ad-hoc sessions (pure frontend re-slice; no Rust/IPC).
  const [visibleCount, setVisibleCount] = useState(maxSessions)

  // Inline-rename target + committed-archive ids (FE-M3 local filter so a
  // just-archived row does not reappear when useArchiveWithUndo un-fades it).
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [archivedIds, setArchivedIds] = useState<Set<string>>(new Set())
  const { isArchiving, beginArchive } = useArchiveWithUndo()

  // Shared session-switch logic (load_session -> setActiveSession -> chat).
  const { switchToSession, renderSwitchDialog } = useSessionSwitch()

  // Persist a renamed session title (rename_session IPC + instant store update).
  // The catch surfaces a failed rename instead of silently exiting rename mode
  // (qual-003). useCallback keeps the ref stable for the memoized SessionRow.
  const handleSessionRename = useCallback(
    async (sessionId: string, conversationId: string, newTitle: string) => {
      try {
        await renameSession(conversationId, newTitle)
        const store = useSessionStore.getState()
        store.setRecentSessions(
          (store.recentSessions ?? []).map((s) =>
            s.id === sessionId ? { ...s, title: newTitle } : s,
          ),
        )
        if (store.activeSession?.id === sessionId) {
          store.setActiveSession({ ...store.activeSession, title: newTitle })
        }
      } catch (err) {
        logger.error('Failed to rename session', err)
      } finally {
        setRenamingId(null)
      }
    },
    [],
  )

  // Stable per-row callbacks — keep SessionRow's memo intact (perf-003).
  const handleSessionArchive = useCallback(
    (session: SessionMetadata) => {
      beginArchive({
        id: session.id,
        category: 'session',
        onArchived: () => {
          setArchivedIds((prev) => {
            const next = new Set(prev)
            next.add(session.id)
            return next
          })
        },
      })
    },
    [beginArchive],
  )
  const cancelSessionRename = useCallback(() => setRenamingId(null), [])

  // Stable pin toggle — reads current pin state fresh via getState() so the
  // callback ref never changes (keeps SessionRow's memo intact). togglePin is
  // optimistic with rollback (Step A).
  const handleSessionPin = useCallback((session: SessionMetadata) => {
    const store = useSidebarPinStore.getState()
    void store.togglePin('session', session.id, !store.isPinned('session', session.id))
  }, [])

  // Recent = ad-hoc sessions only (no projectId). The ad-hoc partition comes
  // from the shared single-pass grouping (SYS-4 / arch-003); project-attached
  // sessions render nested under their project in ProjectsSection. This is the
  // FULL filtered list (pre-slice) — Step E's "Show more" compares its length
  // against visibleCount to decide whether more rows remain.
  const filteredSessions = useMemo(() => {
    let sessions = selectSidebarSessions(recentSessions).adhoc.filter(
      (s) => !archivedIds.has(s.id),
    )
    if (tagFilter) {
      sessions = sessions.filter((s) =>
        s.tags?.split(',').some((t) => t.trim() === tagFilter),
      )
    }
    return sessions
  }, [recentSessions, tagFilter, archivedIds])

  // Visible slice — Step E re-slices the already-loaded list (no Rust round-trip).
  const displaySessions = useMemo(
    () => filteredSessions.slice(0, visibleCount),
    [filteredSessions, visibleCount],
  )

  const totalAdhoc = filteredSessions.length
  const hasMore = totalAdhoc > visibleCount

  // Phase 1C: Extract unique outcome tags for filter (ad-hoc only)
  const availableOutcomes = useMemo(() => {
    const outcomes = new Set<string>()
    for (const s of recentSessions ?? []) {
      if (s.projectId) continue
      if (!s.tags) continue
      for (const tag of s.tags.split(',')) {
        if (tag.startsWith('outcome:')) {
          outcomes.add(tag)
        }
      }
    }
    return Array.from(outcomes)
  }, [recentSessions])

  // Don't render in collapsed mode - sessions are hidden when collapsed
  if (isCollapsed) {
    return null
  }

  return (
    <>
      <div className={cn('mt-1', className)}>
        {/* Section label (mockup .sec + .sec-label) */}
        <div className="flex items-center px-4 pt-3 pb-1.5">
          <span className="flex-1 text-[11px] font-semibold tracking-[0.1em] uppercase text-orion-fg-muted">
            Recent
          </span>
          {/* Phase 1C: Tag filter */}
          {availableOutcomes.length > 0 && (
            <div className="flex items-center gap-1">
              {tagFilter && (
                <button
                  type="button"
                  onClick={() => setTagFilter(null)}
                  className="text-[9px] text-orion-fg-muted hover:text-orion-fg transition-colors px-1"
                  aria-label="Clear filter"
                >
                  ×
                </button>
              )}
              {availableOutcomes.map(tag => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setTagFilter(tagFilter === tag ? null : tag)}
                  className={cn(
                    'text-[9px] font-medium px-1.5 py-0.5 transition-colors',
                    tagFilter === tag
                      ? 'text-orion-gold bg-orion-gold/10'
                      : 'text-orion-fg-muted hover:text-orion-fg'
                  )}
                >
                  {tag.split(':')[1]}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Recent session rows (mockup .recent-item) */}
        <div>
          {isLoadingRecent ? (
            <div className="text-[12px] text-orion-fg-muted px-4 py-1">
              Loading...
            </div>
          ) : displaySessions.length === 0 ? (
            <div className="text-[12px] text-orion-fg-muted px-4">
              No recent conversations
            </div>
          ) : (
            displaySessions.map((session) => {
              const isSessionActive = activeSession?.id === session.id
              const isRunning = hasActiveRequest(session.conversationId)
              // isArchived reflects the transient 10s archive-undo window so the
              // row fades before it is filtered out. NEEDS-RESPONSE is DORMANT.
              const isArchived = isArchiving(session.id)
              // Per-session pin state — primitive boolean from the subscribed
              // `pins` array (no fresh-object selector). `?? []` guards a null
              // pre-load IPC result.
              const sessionPinned = (pins ?? []).some(
                (p) => p.kind === 'session' && p.id === session.id,
              )
              const state = resolveSessionRowState({
                isRunning,
                needsResponse: false,
                isActive: isSessionActive,
                isArchived,
              })
              return (
                <SessionRow
                  key={session.id}
                  session={session}
                  state={state}
                  isActive={isSessionActive}
                  isArchived={isArchived}
                  isRenaming={renamingId === session.id}
                  rowClassName="pl-2 pr-8"
                  renameClassName="px-2"
                  isPinned={sessionPinned}
                  onSwitch={switchToSession}
                  onRename={setRenamingId}
                  onArchive={handleSessionArchive}
                  onPin={handleSessionPin}
                  onRenameSave={handleSessionRename}
                  onRenameCancel={cancelSessionRename}
                />
              )
            })
          )}
        </div>

        {/* Step E: quiet "Show more" affordance — reveals +10 already-loaded
            ad-hoc rows. Flat fg-muted utility control (no gold, no box). */}
        {hasMore && (
          <button
            type="button"
            onClick={() =>
              setVisibleCount((c) => Math.min(c + 10, totalAdhoc))
            }
            className="pl-2 py-1 text-[11px] text-orion-fg-muted hover:text-orion-fg transition-colors"
          >
            Show more ({totalAdhoc - visibleCount})
          </button>
        )}
      </div>

      {/* Per-instance attachment-switch dialog (only one switch in flight) */}
      {renderSwitchDialog()}
    </>
  )
}
