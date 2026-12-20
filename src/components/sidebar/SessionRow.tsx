/**
 * SessionRow — the single session-row presentation for the LEFT sidebar.
 *
 * Consumed by BOTH the nested project sessions (ProjectsSection) and the Recent
 * list (SessionSelector). Previously this ~75-line block — the leading dot, the
 * inline-rename branch, the RowActionsMenu wiring, and the row button — was
 * copy-pasted into both surfaces and had already started to drift. Extracting
 * it makes cross-surface consistency structural (review SYS-2 / qual-001 /
 * arch-002 / main-002).
 *
 * `React.memo` + stable parent callbacks mean a row only re-renders when its own
 * inputs change (state / archive / rename), so the inline `sessionRowActions`
 * factory no longer rebuilds on every parent render — restoring RowActionsMenu's
 * `[actions]` memo (perf-003).
 */

'use client'

import { memo } from 'react'
import { cn } from '@/lib/utils'
import { RowActionsMenu } from '@/components/ui'
import { sessionRowActions } from '@/lib/entity-actions'
import { InlineSessionRename } from '@/components/session/InlineSessionRename'
import {
  sessionRowClass,
  SessionRowLeadingDot,
  type SessionRowState,
} from './sessionRowState'
import type { SessionMetadata } from '@/stores/sessionStore'

export interface SessionRowProps {
  session: SessionMetadata
  state: SessionRowState
  /** drives aria-current (selected) */
  isActive: boolean
  /** archiving undo-window — fades + disables the row */
  isArchived: boolean
  /** render the inline-rename input instead of the row button */
  isRenaming: boolean
  /** indent + gutter classes for the row button (e.g. `pl-7 pr-8` vs `pl-2 pr-8`) */
  rowClassName: string
  /** indent classes for the inline-rename branch (e.g. `pl-7 pr-2` vs `px-2`) */
  renameClassName: string
  /** current sidebar-pin state — selects the Pin vs Unpin menu label */
  isPinned?: boolean
  onSwitch: (sessionId: string) => void
  onRename: (sessionId: string) => void
  onArchive: (session: SessionMetadata) => void
  /** toggles this session's sidebar pin (omit to hide the Pin item) */
  onPin?: (session: SessionMetadata) => void
  onRenameSave: (sessionId: string, conversationId: string, newTitle: string) => void
  onRenameCancel: () => void
}

function SessionRowImpl({
  session,
  state,
  isActive,
  isArchived,
  isRenaming,
  rowClassName,
  renameClassName,
  isPinned,
  onSwitch,
  onRename,
  onArchive,
  onPin,
  onRenameSave,
  onRenameCancel,
}: SessionRowProps) {
  const title = session.title || session.displayName

  // Inline-rename branch: the edit <input> can't live inside a <button>.
  if (isRenaming) {
    return (
      <div className={cn('w-full flex items-center gap-2 py-1.5 text-[13px]', renameClassName)}>
        <SessionRowLeadingDot state={state} />
        <InlineSessionRename
          currentTitle={title}
          onSave={(t) => onRenameSave(session.id, session.conversationId, t)}
          onCancel={onRenameCancel}
          className="flex-1 min-w-0 text-[13px]"
        />
      </div>
    )
  }

  // Shared session menu — Pin · Rename · Archive (only wired actions).
  const actions = sessionRowActions({
    onPin: onPin ? () => onPin(session) : undefined,
    isPinned,
    onRename: () => onRename(session.id),
    onArchive: () => onArchive(session),
  })

  return (
    <RowActionsMenu actions={actions}>
      <button
        type="button"
        onClick={() => onSwitch(session.id)}
        data-testid={`session-item-${session.id}`}
        aria-current={isActive ? 'true' : undefined}
        aria-disabled={isArchived ? 'true' : undefined}
        className={cn(
          // pr-8 (supplied by rowClassName) reserves a gutter for the hover ⋮ so
          // the title truncates with a gap (never under the dots).
          'w-full flex items-center gap-2 py-1.5',
          rowClassName,
          'text-[13px] cursor-pointer transition-colors',
          'focus:outline-hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-orion-gold focus-visible:outline-offset-2',
          sessionRowClass(state),
          // Archiving (incl. the ACTIVE session, which sessionRowClass renders
          // gold) — fade + disable so the 10s undo window has clear feedback.
          isArchived && 'opacity-50 pointer-events-none',
        )}
      >
        {/* Fixed-width leading slot — names align with/without dot. */}
        <SessionRowLeadingDot state={state} />
        {/* Title (mockup .stitle) — NAME ONLY, no timestamp */}
        <span className="flex-1 truncate text-left">{title}</span>
      </button>
    </RowActionsMenu>
  )
}

export const SessionRow = memo(SessionRowImpl)
