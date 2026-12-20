/**
 * SessionListItem Component
 * Sidebar Final Implementation Phase 3 - Task 4
 *
 * NEW DESIGN: Single-row 32px height with breathing dots for running state
 *
 * Layout:
 * ┌─────────────────────────────────────────────┐
 * │ ... Session title here...  [⋮]  [. Project]  Now │
 * └─────────────────────────────────────────────┘
 *      ^ breathing dots if running
 *                              ^ shown on hover only
 *
 * F-005 / IMPL-012: the 3-dot menu is now the shared `RowActionsMenu` primitive
 * (Rename · Archive — Pin/Share/Copy-link removed 2026-06-02; NO Delete). Archive runs the E1
 * deferred-archive flow via `useArchiveWithUndo`: the row fades to 50% for a 10s
 * undo window, then commits through `archiveStore.archiveItem({ category:
 * 'session' })` — the IMPL-006 dual-table backend (`is_archived`/`archived_at`
 * on BOTH `session_index` AND `conversations`).
 */

import { cn } from '@/lib/utils'
import { BreathingDots } from './BreathingDots'
import type { SessionMetadata } from '@/stores/sessionStore'
import { InlineSessionRename } from './InlineSessionRename'
import { useModelStore } from '@/stores/modelStore'
import { ModelBadge } from './ModelBadge'
import { RowActionsMenu } from '@/components/ui'
import { sessionRowActions } from '@/lib/entity-actions'
import { useArchiveWithUndo } from '@/hooks/useArchiveWithUndo'

export interface SessionListItemProps {
  session: SessionMetadata
  isActive?: boolean
  isRunning?: boolean
  isRenaming?: boolean
  animationDelay?: number
  onClick?: () => void
  onRename?: (session: SessionMetadata) => void
  /**
   * Post-archive cleanup. F-005 / IMPL-012: the row itself commits the archive
   * (dual-table backend via `useArchiveWithUndo`) — this callback is invoked
   * ONLY after that commit succeeds, so the consumer can drop the session from
   * its list. It must NOT itself call any archive IPC.
   */
  onArchive?: (session: SessionMetadata) => void
  onRenameSave?: (session: SessionMetadata, newTitle: string) => void
  onRenameCancel?: () => void
}

export function SessionListItem({
  session,
  isActive = false,
  isRunning = false,
  isRenaming = false,
  animationDelay = 0,
  onClick,
  onRename,
  onArchive,
  onRenameSave,
  onRenameCancel,
}: SessionListItemProps) {
  const activeModel = useModelStore((state) =>
    state.activeModels.get(session.conversationId)
  )

  // E1 deferred-archive flow — fade-out + 10s undo window + deferred Tauri call.
  const { isArchiving, beginArchive } = useArchiveWithUndo()
  const archiving = isArchiving(session.id)

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onClick?.()
    }
  }

  // Shared menu actions — Rename · Archive (only wired actions).
  const rowActions = sessionRowActions({
    onRename: onRename ? () => onRename(session) : undefined,
    onArchive: () => {
      // Session archive — DB-only, dual-table backend (IMPL-006). `session.id`
      // is the `session_index.id`; the Rust command resolves the conversation.
      beginArchive({
        id: session.id,
        category: 'session',
        onArchived: () => onArchive?.(session),
      })
    },
  })

  return (
    <RowActionsMenu actions={rowActions}>
      <div
        role="button"
        tabIndex={0}
        onClick={onClick}
        onKeyDown={handleKeyDown}
        data-testid={`session-item-${session.id}`}
        aria-current={isActive ? 'true' : undefined}
        aria-disabled={archiving ? 'true' : undefined}
        className={cn(
          // Base layout - single row, 32px height
          'h-8 px-4 flex items-center justify-between w-full',
          'group hover:bg-orion-surface transition-all',
          // Slide-in animation
          'animate-slide-in',
          // Focus styles
          'focus:outline-hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-orion-gold focus-visible:outline-offset-2',
          // Active state
          isActive && 'bg-orion-surface',
          // E1: fade + disable interaction while inside the undo window
          archiving && 'opacity-50 pointer-events-none'
        )}
        style={{ animationDelay: `${animationDelay}ms` }}
      >
        <div className="flex items-center gap-2 overflow-hidden flex-1 min-w-0">
          {/* Status indicator */}
          {isRunning ? (
            <BreathingDots />
          ) : (
            <div className="w-1.5 h-1.5 bg-orion-fg-muted/30 group-hover:bg-orion-fg-muted shrink-0" />
          )}

          {/* Title or inline rename */}
          {isRenaming ? (
            <InlineSessionRename
              currentTitle={session.title || session.displayName}
              onSave={(newTitle) => onRenameSave?.(session, newTitle)}
              onCancel={() => onRenameCancel?.()}
              className="flex-1 min-w-0"
            />
          ) : (
            <span
              key={session.title || session.displayName}
              className="text-orion-sm font-medium truncate animate-title-in"
            >
              {session.title || session.displayName}
            </span>
          )}

          {/* Project badge (hover only) */}
          {session.projectName && !isRenaming && (
            <span
              data-testid="project-badge"
              className="hidden group-hover:inline text-orion-2xs text-orion-gold font-semibold uppercase tracking-tight ml-2 whitespace-nowrap"
            >
              . {session.projectName}
            </span>
          )}

          {/* Outcome badge (hover only) */}
          {!isRenaming && session.tags && session.tags.includes('outcome:productive') && (
            <span
              data-testid="outcome-badge"
              className="hidden group-hover:inline text-orion-2xs text-orion-success font-semibold uppercase tracking-tight ml-1 whitespace-nowrap"
            >
              ✓
            </span>
          )}

          {/* Model badge (Pi sessions only) */}
          {activeModel && !isRenaming && (
            <ModelBadge
              provider={activeModel.provider}
              modelId={activeModel.modelId}
              modelName={activeModel.modelName}
              className={cn(
                'ml-1',
                isActive ? 'inline-flex' : 'hidden group-hover:inline-flex'
              )}
            />
          )}
        </div>
      </div>
    </RowActionsMenu>
  )
}
