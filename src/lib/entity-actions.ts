/**
 * entity-actions — RowActionsMenu action factories (F-005, IMPL-012).
 *
 * Centralizes the per-entity-row action lists so cross-surface consistency is
 * STRUCTURAL, not by convention. Every PARA entity row (project / session /
 * contact / media) gets its action list from a factory here instead of a
 * hand-rolled array — so the menu vocabulary cannot drift between surfaces.
 *
 * The action set is: Rename (when wired) · Archive. Only actions with real
 * behavior are emitted — no dead/stub menu entries (Pin / Share / Copy link
 * were removed 2026-06-02; see buildRowActions for the rationale).
 *
 * There is NO destructive-removal action in any factory — Archive REPLACES it
 * per the Claude Desktop pattern (F-005 / IMPL_PLAN). An entity is never
 * permanently removed from a row menu; it is moved to cold storage, fully
 * recoverable from the Archive hub.
 *
 * AI-WITH-YOU gate: the factory wires the Archive action to a caller-supplied
 * `onArchive` callback. The caller (the row component) owns the E1 fade-out
 * undo UX — it fades the row, shows the "Archived to {Category}. Undo" toast,
 * and only commits the Tauri `archive_item` call when the 10s window closes.
 * The factory itself triggers nothing irreversible.
 *
 * Rename is included ONLY when the caller supplies a wired `onRename` (sessions
 * supply real inline rename + the `rename_session` IPC); surfaces without rename
 * support simply omit it and the item is hidden.
 *
 * @see src/components/ui/RowActionsMenu.tsx — the RowAction interface + menu
 * @see src/stores/archiveStore.ts — archiveItem (the deferred Archive target)
 */

import type { ReactElement } from 'react'
import { createElement } from 'react'
import { Pin, Pencil, Archive } from 'lucide-react'
import type { RowAction } from '@/components/ui/RowActionsMenu'

/** Shared icon size for every row-menu item (matches DropdownMenu native icons). */
const ICON_CLASS = 'w-3.5 h-3.5'

function icon(Component: typeof Pencil): ReactElement {
  return createElement(Component, { className: ICON_CLASS })
}

/**
 * Per-entity-row callbacks. `onArchive` is REQUIRED — it is the AI-WITH-YOU
 * seam (the row component supplies the deferred fade-out undo handler).
 * `onRename` is optional — only sessions currently support inline rename.
 * `onPin` is optional — toggles the sidebar Pinned group (Phase 2). When
 * supplied, a Pin/Unpin item appears (label driven by `isPinned`).
 */
export interface EntityActionHandlers {
  /** Fires the E1 deferred-archive flow. Owned by the row component. */
  onArchive: () => void
  /** Inline-rename trigger. Omit on surfaces without rename support — the
   *  Rename item is then hidden entirely (no dead menu entries). */
  onRename?: () => void
  /** Toggles the row's sidebar pin. Omit on surfaces without pin support —
   *  the Pin/Unpin item is then hidden entirely (no dead menu entries). */
  onPin?: () => void
  /** Current pin state — selects the Pin vs Unpin label. Only meaningful when
   *  `onPin` is supplied. */
  isPinned?: boolean
}

/**
 * Builds the row-menu action list shared by every entity row. Only actions
 * that actually DO something are included — no dead/stub entries:
 *   - Pin     — included ONLY when `onPin` is supplied (wired to the sidebar-pins store)
 *   - Rename  — included ONLY when `onRename` is supplied (a wired inline rename)
 *   - Archive — always (the real dual-table archive backend, destructive-styled, last)
 *
 * Re-added 2026-06-20 (Phase 2): Pin/Unpin now has real behavior — it toggles
 * the row in the sidebar Pinned group via the sidebar-pins store. (It was
 * removed 2026-06-02 as a pure no-op; Share + Copy link stay removed until they
 * have real behavior.)
 *
 * `entityKind` only scopes the React keys so duplicate ids never collide when
 * multiple row types render on one surface.
 */
function buildRowActions(
  entityKind: 'project' | 'session' | 'contact' | 'media',
  handlers: EntityActionHandlers,
): RowAction[] {
  const { onArchive, onRename, onPin, isPinned } = handlers

  const actions: RowAction[] = []

  // Pin/Unpin — plain item (never gold/destructive). First so the most common
  // sidebar gesture leads the menu. Label flips with the current pin state.
  if (onPin) {
    actions.push({
      id: `${entityKind}-pin`,
      label: isPinned ? 'Unpin' : 'Pin',
      icon: icon(Pin),
      onClick: onPin,
    })
  }

  if (onRename) {
    actions.push({
      id: `${entityKind}-rename`,
      label: 'Rename',
      icon: icon(Pencil),
      onClick: onRename,
    })
  }

  // Archive REPLACES destructive removal — destructive-styled, last item.
  actions.push({
    id: `${entityKind}-archive`,
    label: 'Archive',
    icon: icon(Archive),
    onClick: onArchive,
    variant: 'destructive',
  })

  return actions
}

/** RowActionsMenu actions for a project row (sidebar / project surfaces). */
export function projectRowActions(handlers: EntityActionHandlers): RowAction[] {
  return buildRowActions('project', handlers)
}

/** RowActionsMenu actions for a session row (sidebar / project session list). */
export function sessionRowActions(handlers: EntityActionHandlers): RowAction[] {
  return buildRowActions('session', handlers)
}

/** RowActionsMenu actions for a contact row (Resources → Contacts). */
export function contactRowActions(handlers: EntityActionHandlers): RowAction[] {
  return buildRowActions('contact', handlers)
}

/** RowActionsMenu actions for a media item (Resources → Media grid). */
export function mediaRowActions(handlers: EntityActionHandlers): RowAction[] {
  return buildRowActions('media', handlers)
}
