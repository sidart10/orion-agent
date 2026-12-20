/**
 * PinnedSection — the user-arranged "Pinned" group at the TOP of the LEFT
 * sidebar (Phase 2 — Step C).
 *
 * Reads the ordered sidebar-pins registry (`sidebarPinStore.pins` — list order
 * IS the manual order, Step A) and renders each pin that still resolves against
 * the loaded projects / recent sessions. A pin whose target is archived/deleted
 * silently drops (hydrate-or-drop, mirroring Library `PinnedView.hydrateFolderPin`).
 * When nothing resolves the whole section renders `null` (no empty group).
 *
 * Two row kinds, both Phase-1 tokens (no decorative dividers; dots `rounded-dot`):
 * - project pin → a minimal SHORTCUT row (NO chevron / nested sessions — the
 *   full Projects section below still owns expansion). Clicking enters the
 *   project landing. A pinned project STILL appears in Projects below
 *   (intentional — Pinned is a shortcut layer, Library parity).
 * - session pin → the SHARED `<SessionRow>` (same switch / rename / archive
 *   wiring SessionSelector uses), so a pinned session behaves identically to its
 *   Recent counterpart.
 *
 * Each row's menu carries an Unpin action (the only menu item needed here —
 * Pin/Unpin is keyed off `isPinned={true}`).
 *
 * Step D — drag-to-reorder WITHIN this group. Mirrors the canonical KanbanBoard
 * @dnd-kit usage: the whole pinned list is a `<SortableContext>` (vertical
 * strategy) inside a `<DndContext>`; every row is wrapped in a `<SortablePinRow>`
 * whose container is the drag handle. The PointerSensor's 8px distance
 * activation-constraint is load-bearing — it lets a plain click still
 * switch/enter the row without starting a drag. On drag-end we compute the new
 * id order (`reorderPinIds`) and hand it to the store's optimistic `reorder`
 * (built-in rollback). Reduced-motion drops the sortable transition.
 */

"use client";

import {
  memo,
  useCallback,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { cn } from "@/lib/utils";
import { useShallow } from "zustand/react/shallow";
import {
  DndContext,
  closestCenter,
  useSensors,
  useSensor,
  PointerSensor,
  KeyboardSensor,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  verticalListSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
  arrayMove,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useReducedMotion } from "motion/react";
import { useProjectStore } from "@/stores/projectStore";
import { useSessionStore } from "@/stores/sessionStore";
import type { SessionMetadata } from "@/stores/sessionStore";
import { useSidebarPinStore } from "@/stores/sidebarPinStore";
import { RowActionsMenu } from "@/components/ui";
import { projectRowActions } from "@/lib/entity-actions";
import { useSessionSwitch } from "@/hooks/useSessionSwitch";
import { useArchiveWithUndo } from "@/hooks/useArchiveWithUndo";
import { renameSession } from "@/lib/ipc/conversation";
import { getProjectDir } from "@/lib/para/project-path";
import { logger } from "@/lib/logger";
import { SessionRow } from "./SessionRow";
import { resolveSessionRowState } from "./sessionRowState";

/**
 * Pure reorder helper — compute the new ordered id array after a drag moves
 * `activeId` onto `overId`. Extracted (and exported) so the reorder math is
 * unit-testable without simulating a full dnd-kit pointer drag in jsdom.
 *
 * No-op (returns the input order) when active === over or either id is absent.
 */
export function reorderPinIds(
  currentIds: string[],
  activeId: string,
  overId: string,
): string[] {
  if (activeId === overId) return currentIds;
  const from = currentIds.indexOf(activeId);
  const to = currentIds.indexOf(overId);
  if (from === -1 || to === -1) return currentIds;
  return arrayMove(currentIds, from, to);
}

/**
 * SortablePinRow — wraps a single pinned row in a `useSortable` container so the
 * WHOLE row is a drag handle (drag listeners on the wrapper div). The inner
 * button / SessionRow onClick still fires on a plain click thanks to the 8px
 * PointerSensor threshold (identical to TaskCard). Reduced-motion drops the
 * transition so reordering is instant.
 *
 * `memo` keeps dnd-kit from thrashing the (memoized) SessionRow children.
 */
const SortablePinRow = memo(function SortablePinRow({
  id,
  reduce,
  children,
}: {
  id: string;
  reduce: boolean;
  children: ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id });

  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition: reduce ? undefined : (transition ?? undefined),
    opacity: isDragging ? 0.5 : undefined,
  };

  // Drop dnd-kit's `role: "button"` from the wrapper: the row already contains
  // an interactive control (the project button / SessionRow), and nesting a
  // role="button" around another button is invalid ARIA (and would make
  // getByRole ambiguous). We keep `tabIndex` + `aria-roledescription` +
  // `listeners` so keyboard drag still works.
  const { role: _role, ...a11yAttributes } = attributes;

  return (
    <div ref={setNodeRef} style={style} {...a11yAttributes} {...listeners}>
      {children}
    </div>
  );
});

export function PinnedSection() {
  // Selector subscription (useShallow) — re-render only when one of THESE
  // slices changes (mirrors ProjectsSection — perf-001).
  const { allProjects, currentProjectId, enterProjectView } = useProjectStore(
    useShallow((s) => ({
      allProjects: s.allProjects,
      currentProjectId: s.currentProjectId,
      enterProjectView: s.enterProjectView,
    })),
  );

  const recentSessions = useSessionStore((s) => s.recentSessions);
  const activeSession = useSessionStore((s) => s.activeSession);
  const hasActiveRequest = useSessionStore((s) => s.hasActiveRequest);

  // Subscribe to the ordered pins array (stable store reference, NOT a fresh
  // selector result — Zustand-v5 has no selector memoization). All
  // filtering/mapping happens in the component body below.
  const pins = useSidebarPinStore((s) => s.pins);

  // Inline-rename target for a pinned session row (mirror SessionSelector).
  const [renamingId, setRenamingId] = useState<string | null>(null);

  // Reduced-motion gate (motion-conventions Rule 3): the dnd-kit sortable
  // transition is JS-driven motion, so the CSS `prefers-reduced-motion` reset
  // does NOT cover it — read the hook and drop the transition when set.
  const reduce = useReducedMotion() ?? false;

  // DnD sensors. The 8px PointerSensor distance is load-bearing (KanbanBoard
  // precedent) — below it a press is a CLICK (switch/enter the row); at/above
  // it a drag begins. KeyboardSensor enables accessible reorder.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  // Shared session-switch logic (load_session -> setActiveSession -> chat).
  const { switchToSession, renderSwitchDialog } = useSessionSwitch();

  // E1 deferred-archive flow — fade-out + 10s undo window (mirror SessionSelector).
  const { isArchiving, beginArchive } = useArchiveWithUndo();

  // Persist a renamed session title (rename_session IPC + instant store update).
  // useCallback keeps the ref stable for the memoized SessionRow.
  const handleSessionRename = useCallback(
    async (sessionId: string, conversationId: string, newTitle: string) => {
      try {
        await renameSession(conversationId, newTitle);
        const store = useSessionStore.getState();
        store.setRecentSessions(
          (store.recentSessions ?? []).map((s) =>
            s.id === sessionId ? { ...s, title: newTitle } : s,
          ),
        );
        if (store.activeSession?.id === sessionId) {
          store.setActiveSession({ ...store.activeSession, title: newTitle });
        }
      } catch (err) {
        logger.error("Failed to rename session", err);
      } finally {
        setRenamingId(null);
      }
    },
    [],
  );

  // Stable per-row callbacks — keep SessionRow's memo intact (perf-003).
  const handleSessionArchive = useCallback(
    (session: SessionMetadata) => {
      beginArchive({ id: session.id, category: "session" });
    },
    [beginArchive],
  );
  const cancelSessionRename = useCallback(() => setRenamingId(null), []);

  // Stable pin toggle — reads current pin state fresh via getState() so the
  // callback ref never changes (keeps SessionRow's memo intact). togglePin is
  // optimistic with rollback (Step A). In the Pinned group every session is
  // pinned, so this always UNPINS.
  const handleSessionPin = useCallback((session: SessionMetadata) => {
    const store = useSidebarPinStore.getState();
    void store.togglePin(
      "session",
      session.id,
      !store.isPinned("session", session.id),
    );
  }, []);

  // Hydrate-or-drop, PRESERVING pin order. A project/session pin renders only if
  // its stable id resolves against the loaded lists; unresolved entries drop.
  const resolved = useMemo(() => {
    const projectsById = new Map(allProjects.map((p) => [p.id, p]));
    const sessionsById = new Map(
      (recentSessions ?? []).map((s) => [s.id, s]),
    );
    const out: Array<
      | {
          kind: "project";
          id: string;
          project: (typeof allProjects)[number];
        }
      | { kind: "session"; id: string; session: SessionMetadata }
    > = [];
    for (const pin of pins ?? []) {
      if (pin.kind === "project") {
        const project = projectsById.get(pin.id);
        if (project) out.push({ kind: "project", id: pin.id, project });
      } else {
        const session = sessionsById.get(pin.id);
        if (session) out.push({ kind: "session", id: pin.id, session });
      }
    }
    return out;
  }, [pins, allProjects, recentSessions]);

  // Drag-end → compute the new ordered id list and hand it to the store's
  // optimistic `reorder` (Step A: known ids first in order, unknown appended;
  // built-in rollback on IPC failure — so we add NO local persistence here).
  // We render directly from the store's `pins` (already optimistic), so there's
  // no separate local copy to keep in sync — zero flicker, single source.
  const handleDragEnd = useCallback((event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const store = useSidebarPinStore.getState();
    const currentIds = store.pins.map((p) => p.id);
    const newOrderedIds = reorderPinIds(
      currentIds,
      active.id as string,
      over.id as string,
    );
    void store.reorder(newOrderedIds);
  }, []);

  // No resolved pins → render nothing (no empty group).
  if (resolved.length === 0) return null;

  return (
    <>
      <div>
        {/* Section label — same Phase-1 11px uppercase fg-muted header as
            Projects / Recent (no decorative divider; whitespace separation). */}
        <div className="flex items-center px-4 pt-3 pb-1.5">
          <span className="flex-1 text-[11px] font-semibold tracking-[0.1em] uppercase text-orion-fg-muted">
            Pinned
          </span>
        </div>

        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
        >
          <SortableContext
            items={resolved.map((r) => r.id)}
            strategy={verticalListSortingStrategy}
          >
            {resolved.map((item) => {
              const row = renderPinRow(item);
              return (
                <SortablePinRow
                  key={`${item.kind}-${item.id}`}
                  id={item.id}
                  reduce={reduce}
                >
                  {row}
                </SortablePinRow>
              );
            })}
          </SortableContext>
        </DndContext>
      </div>

      {/* Per-instance attachment-switch dialog (only one switch in flight). */}
      {renderSwitchDialog()}
    </>
  );

  // Render a single pinned row's INNER content (the project shortcut button OR
  // the SessionRow). The SortablePinRow wrapper above supplies the drag handle.
  // (Hoisted function declaration — legal after the early-return above.)
  function renderPinRow(item: (typeof resolved)[number]): ReactNode {
    if (item.kind === "project") {
      const project = item.project;
      const isSelected = currentProjectId === project.id;
      // Single Unpin action — pinned projects are always pinned here.
      const rowActions = projectRowActions({
        isPinned: true,
        onPin: () =>
          void useSidebarPinStore
            .getState()
            .togglePin("project", project.id, false),
        // Archive is REQUIRED by the factory — wire it to the SAME
        // deferred-archive flow ProjectsSection uses so the menu stays
        // consistent (a pinned project can still be archived from here).
        // sourcePath MUST be the project DIRECTORY, not the raw _meta.yaml
        // path (project.path is the _meta.yaml file); strip it via
        // getProjectDir exactly as ProjectsSection does.
        onArchive: () => {
          beginArchive({
            id: project.id,
            category: "project",
            sourcePath: project.externalPath || getProjectDir(project.path),
            onArchived: () => {
              void useProjectStore.getState().loadAllProjects();
            },
          });
        },
      });

      return (
        <RowActionsMenu actions={rowActions}>
          <button
            type="button"
            onClick={() => enterProjectView(project.id)}
            aria-current={isSelected ? "true" : undefined}
            className={cn(
              // Match the Projects project-row shape (Phase-1 tokens),
              // minus the chevron — this is a flat shortcut.
              "group w-full flex items-center gap-2 px-[14px] py-1.5",
              "text-[13px] font-medium text-orion-fg-muted cursor-pointer",
              "focus:outline-hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-orion-gold focus-visible:outline-offset-2",
              // Hover only when NOT selected — keeps the open project gold-stable
              !isSelected &&
                "hover:bg-orion-gold/[0.04] hover:text-orion-fg transition-colors",
              // Selected — gold fill + gold text; appended LAST so
              // tailwind-merge keeps gold.
              isSelected && "bg-orion-gold/15 text-orion-gold",
            )}
          >
            {/* Selection dot — solid gold = selected, gold-outline =
                unselected (mirrors ProjectsSection .pdot). */}
            <span
              className={cn(
                "w-[6px] h-[6px] rounded-dot shrink-0",
                isSelected ? "bg-orion-gold" : "border border-orion-gold/30",
              )}
            />
            <span className="flex-1 truncate text-left">{project.name}</span>
          </button>
        </RowActionsMenu>
      );
    }

    // Session pin → reuse the shared SessionRow with SessionSelector's wiring.
    // NEEDS-RESPONSE stays dormant (false).
    const session = item.session;
    const isSessionActive = activeSession?.id === session.id;
    const isRunning = hasActiveRequest(session.conversationId);
    const isArchived = isArchiving(session.id);
    const state = resolveSessionRowState({
      isRunning,
      needsResponse: false,
      isActive: isSessionActive,
      isArchived,
    });
    return (
      <SessionRow
        session={session}
        state={state}
        isActive={isSessionActive}
        isArchived={isArchived}
        isRenaming={renamingId === session.id}
        rowClassName="pl-2 pr-8"
        renameClassName="px-2"
        isPinned={true}
        onSwitch={switchToSession}
        onRename={setRenamingId}
        onArchive={handleSessionArchive}
        onPin={handleSessionPin}
        onRenameSave={handleSessionRename}
        onRenameCancel={cancelSessionRename}
      />
    );
  }
}
