'use client';

/**
 * useArchiveWithUndo — the E1 deferred-archive ("fade-out undo") flow.
 *
 * F-005 / IMPL-012 pre-mortem mitigation E1. The naive optimistic pattern
 * (remove the row immediately, re-insert it if Undo is clicked) makes the row
 * "pop back" — jarring. This hook implements the calmer alternative:
 *
 *   1. Archive clicked → the row fades to 50% opacity + `pointer-events:none`
 *      IMMEDIATELY (via the returned `archivingIds` set), and a sonner toast
 *      "Archived to {Category}. Undo" appears with a 10s timer.
 *   2. The Tauri `archive_item` call is DEFERRED — a 10s `setTimeout` holds it.
 *   3. Undo within 10s → the timer is cleared, the row fades back to 100%, the
 *      toast dismisses. Tauri is NEVER called. Nothing was archived.
 *   4. 10s elapses → `archiveStore.archiveItem` runs. On success the caller's
 *      `onArchived` removes the row; on error the row is restored to 100% and
 *      an error toast shows.
 *
 * No navigation is ever triggered — the user stays on the current surface.
 *
 * AI-WITH-YOU gate: the 10s undo window IS the user-owned seam. The archive is
 * not committed until the user has had an explicit, generous chance to reverse
 * it. `dismissCandidate`-style silent finalization is never used here.
 *
 * The hook is component-scoped — each row surface owns its own instance. All
 * pending timers are cleared on unmount so an unmounted surface never fires a
 * deferred Tauri call.
 *
 * @see src/stores/archiveStore.ts — archiveItem (the committed Tauri call)
 * @see src/lib/entity-actions.ts — the factories that wire `beginArchive`
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useArchiveStore } from '@/stores/archiveStore';
import type { ArchiveCategory } from '@/types/archive';

/** How long the row stays faded + the undo toast is shown before committing. */
export const ARCHIVE_UNDO_WINDOW_MS = 10_000;

/** Human-readable category label for the toast copy ("Archived to Projects"). */
const CATEGORY_LABEL: Record<ArchiveCategory, string> = {
  project: 'Projects',
  area: 'Areas',
  resource: 'Resources',
  session: 'Archive',
};

/** Arguments for a single deferred-archive request. */
export interface BeginArchiveArgs {
  /** Entity id — `session_index.id` for sessions, dir basename for fs entities. */
  id: string;
  /** Which Archive category the entity belongs to. */
  category: ArchiveCategory;
  /** Absolute source path (fs entities only — omit for sessions). */
  sourcePath?: string;
  /** Display name for the open-tasks decision dialog (falls back to `id`). */
  displayName?: string;
  /**
   * Called once the deferred Tauri `archive_item` call SUCCEEDS — the row
   * should be removed from its list here. Not called if Undo cancels, and not
   * called when the archive is blocked on the open-tasks decision.
   */
  onArchived?: () => void;
}

/** A pending archive — its commit timer + the toast it owns. */
interface PendingArchive {
  timer: ReturnType<typeof setTimeout>;
  toastId: string | number;
}

export interface UseArchiveWithUndoReturn {
  /**
   * Set of entity ids currently inside the 10s undo window. A row whose id is
   * in this set must render at 50% opacity + `pointer-events:none`.
   */
  archivingIds: Set<string>;
  /** True when `id` is mid-undo-window — convenience over `archivingIds.has`. */
  isArchiving: (id: string) => boolean;
  /** Start the E1 deferred-archive flow for one entity. */
  beginArchive: (args: BeginArchiveArgs) => void;
}

/**
 * Returns the deferred-archive controller for one row surface.
 */
export function useArchiveWithUndo(): UseArchiveWithUndoReturn {
  const archiveItem = useArchiveStore((s) => s.archiveItem);

  // Ids currently faded (inside the undo window). Rendered state.
  const [archivingIds, setArchivingIds] = useState<Set<string>>(new Set());

  // Pending timers/toasts, keyed by entity id. A ref — mutating it must not
  // re-render, and the unmount cleanup needs the latest value.
  const pendingRef = useRef<Map<string, PendingArchive>>(new Map());

  const removeFromArchiving = useCallback((id: string) => {
    setArchivingIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  const beginArchive = useCallback(
    ({ id, category, sourcePath, displayName, onArchived }: BeginArchiveArgs) => {
      // Ignore a double-trigger on a row already inside its undo window.
      if (pendingRef.current.has(id)) return;

      // 1. Fade the row immediately.
      setArchivingIds((prev) => {
        const next = new Set(prev);
        next.add(id);
        return next;
      });

      // commit() runs the deferred Tauri call once the 10s window closes.
      const commit = async () => {
        pendingRef.current.delete(id);
        try {
          const archived = await archiveItem(id, category, sourcePath, displayName);
          removeFromArchiving(id);
          if (archived) {
            // Success — drop the row from its list.
            onArchived?.();
          }
          // `false` → the project's open tasks block the archive; nothing was
          // written and the global ArchiveOpenTasksDialog takes over (the row
          // un-fades — it is still live until the user decides).
        } catch (err) {
          // Failure — un-fade the row and surface an error.
          console.error('[useArchiveWithUndo] archive_item failed:', err);
          removeFromArchiving(id);
          toast.error('Could not archive — please try again.');
        }
      };

      // 2. Defer the commit by the full undo window.
      const timer = setTimeout(() => {
        void commit();
      }, ARCHIVE_UNDO_WINDOW_MS);

      // 3. Show the undo toast. Clicking Undo clears the timer — Tauri is
      //    never called and the row fades back to 100%.
      const toastId = toast(`Archived to ${CATEGORY_LABEL[category]}.`, {
        duration: ARCHIVE_UNDO_WINDOW_MS,
        action: {
          label: 'Undo',
          onClick: () => {
            const pending = pendingRef.current.get(id);
            if (pending) {
              clearTimeout(pending.timer);
              pendingRef.current.delete(id);
            }
            removeFromArchiving(id);
          },
        },
      });

      pendingRef.current.set(id, { timer, toastId });
    },
    [archiveItem, removeFromArchiving],
  );

  // Clear every pending timer on unmount — an unmounted surface must never
  // fire a deferred Tauri call.
  useEffect(() => {
    const pending = pendingRef.current;
    return () => {
      for (const { timer } of pending.values()) {
        clearTimeout(timer);
      }
      pending.clear();
    };
  }, []);

  const isArchiving = useCallback((id: string) => archivingIds.has(id), [archivingIds]);

  return { archivingIds, isArchiving, beginArchive };
}
