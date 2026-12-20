/**
 * ProjectSessionList
 *
 * Displays recent sessions for a project on the landing page.
 * Flat design with hover-reveal gold left border.
 *
 * F-005 / IMPL-012: each session row is wrapped with the shared
 * `RowActionsMenu` (Rename · Archive — Pin/Share/Copy-link removed 2026-06-02; NO Delete).
 * Archive runs the E1 deferred-archive flow via `useArchiveWithUndo` — the row
 * fades to 50% for a 10s undo window, then commits through
 * `archiveStore.archiveItem({ category: 'session' })` (the IMPL-006 dual-table
 * backend). Note: this surface renders SESSION rows, so it uses
 * `sessionRowActions` — `projectRowActions` would be the wrong vocabulary.
 *
 * F-005 FE-M3 — post-archive row removal:
 *   `useArchiveWithUndo` only un-fades the row on commit; it does NOT remove it
 *   from this component's `sessions` prop (the prop is parent-owned). So after a
 *   commit the just-archived row would otherwise REAPPEAR at full opacity.
 *   This component therefore keeps a local set of committed-archived ids and
 *   filters them out of the rendered list. When a parent supplies
 *   `onSessionArchived` it can ALSO refresh its own data (after which the local
 *   filter is simply redundant); when no parent wires it, the local filter
 *   alone keeps the list honest — `onSessionArchived` is a genuinely optional
 *   parent hook, never a load-bearing one whose absence breaks the UI.
 */

import { useState } from 'react'
import type { SessionMetadata } from '@/stores/sessionStore'
import { formatRelativeTime } from '@/lib/cron-helpers'
import { cn } from '@/lib/utils'
import { RowActionsMenu } from '@/components/ui'
import { sessionRowActions } from '@/lib/entity-actions'
import { useArchiveWithUndo } from '@/hooks/useArchiveWithUndo'

export interface ProjectSessionListProps {
  sessions: SessionMetadata[]
  totalCount: number
  onSelectSession: (sessionId: string) => void
  /**
   * Post-archive parent hook. Invoked ONLY after a session's deferred archive
   * commits (the row owns the dual-table commit via `useArchiveWithUndo`) so a
   * parent can refresh its own session data. OPTIONAL — the component already
   * removes the committed row locally (see the FE-M3 note above), so a missing
   * `onSessionArchived` degrades gracefully rather than leaving a stale row.
   */
  onSessionArchived?: (sessionId: string) => void
}

export function ProjectSessionList({
  sessions,
  totalCount,
  onSelectSession,
  onSessionArchived,
}: ProjectSessionListProps) {
  // E1 deferred-archive flow — fade-out + 10s undo window + deferred Tauri call.
  const { isArchiving, beginArchive } = useArchiveWithUndo()

  // FE-M3: ids whose deferred archive has COMMITTED — filtered out below so the
  // just-archived row does not reappear when `useArchiveWithUndo` un-fades it.
  const [archivedIds, setArchivedIds] = useState<Set<string>>(new Set())

  // Hide rows that committed their archive (the parent's `sessions` prop may
  // still include them until the parent refreshes — or forever, if unwired).
  const visibleSessions = sessions.filter((s) => !archivedIds.has(s.id))

  if (visibleSessions.length === 0) {
    return (
      <div className="mt-space-8">
        <h3 className="text-orion-xs font-bold text-orion-fg-muted uppercase tracking-luxury mb-space-4">
          Sessions
        </h3>
        <p className="text-orion-md text-orion-fg-muted">
          No sessions yet. Start one above.
        </p>
      </div>
    )
  }

  return (
    <div className="mt-space-8">
      {/* Header */}
      <div className="flex items-center justify-between mb-space-4">
        <h3 className="text-orion-xs font-bold text-orion-fg-muted uppercase tracking-luxury">
          Recent Sessions
        </h3>
        <span className="text-orion-xs text-orion-fg-muted">
          {totalCount} total
        </span>
      </div>

      {/* Session list */}
      <div className="space-y-1">
        {visibleSessions.map((session) => {
          const archiving = isArchiving(session.id)

          // Shared menu actions — Archive (only wired action here).
          const rowActions = sessionRowActions({
            onArchive: () => {
              // Session archive — DB-only, dual-table backend (IMPL-006).
              beginArchive({
                id: session.id,
                category: 'session',
                onArchived: () => {
                  // FE-M3: remove the committed row locally so it does not
                  // reappear when `useArchiveWithUndo` un-fades it, then let
                  // any parent refresh its own data.
                  setArchivedIds((prev) => {
                    const next = new Set(prev)
                    next.add(session.id)
                    return next
                  })
                  onSessionArchived?.(session.id)
                },
              })
            },
          })

          return (
            <RowActionsMenu key={session.id} actions={rowActions}>
              <button
                onClick={() => onSelectSession(session.id)}
                aria-disabled={archiving ? 'true' : undefined}
                className={cn(
                  'block w-full text-left px-space-4 py-3.5',
                  'border-l-2 border-transparent',
                  'hover:bg-white/[0.03] hover:border-orion-gold',
                  'transition-all duration-150',
                  // E1: fade + disable interaction while inside the undo window
                  archiving && 'opacity-50 pointer-events-none',
                )}
              >
                {/* Title + timestamp */}
                <div className="flex items-start justify-between mb-1.5">
                  <span className="text-orion-base font-medium text-orion-fg truncate mr-space-4">
                    {session.title || session.displayName}
                  </span>
                  <span className="text-orion-2xs text-orion-fg-muted shrink-0 mt-0.5">
                    {formatRelativeTime(session.lastActive)}
                  </span>
                </div>

                {/* Message count badge */}
                <div className="flex items-center gap-space-3 mt-2">
                  <span className="text-orion-2xs text-orion-fg-muted">
                    {session.messageCount} messages
                  </span>
                </div>
              </button>
            </RowActionsMenu>
          )
        })}
      </div>

      {/* See all link */}
      {totalCount > visibleSessions.length && (
        <div className="mt-space-4 px-space-4">
          <span className="text-orion-xs text-orion-fg-muted">
            See all {totalCount} sessions
          </span>
        </div>
      )}
    </div>
  )
}
