/**
 * ProjectsSection Component
 * v3-10 LEFT sidebar port (TASK-002)
 *
 * Structural change vs the old flat list: each project is now a COLLAPSIBLE
 * group (chevron + selection dot + name + nested-session count). Its sessions
 * (sessionStore.recentSessions filtered by projectId) render nested beneath it.
 * Ad-hoc / project-less sessions stay in Recent (SessionSelector).
 *
 * Selection model preserved: solid gold dot = selected project; gold-outline
 * dot = unselected. Clicking the project row enters the project landing AND
 * opens the group; clicking the chevron toggles open/closed only.
 */

'use client';

import { useState, useMemo, useCallback } from 'react';
import { cn } from '@/lib/utils';
import { ChevronRight } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { motion, AnimatePresence, useReducedMotion, DURATION, EASE } from '@/lib/motion';
import { useProjectStore } from '@/stores/projectStore';
import { useSessionStore } from '@/stores/sessionStore';
import type { SessionMetadata } from '@/stores/sessionStore';
import { useSidebarPinStore } from '@/stores/sidebarPinStore';
import { CreateProjectDialog } from './CreateProjectDialog';
import { RowActionsMenu } from '@/components/ui';
import { projectRowActions } from '@/lib/entity-actions';
import { useArchiveWithUndo } from '@/hooks/useArchiveWithUndo';
import { useSessionSwitch } from '@/hooks/useSessionSwitch';
import { InlineSessionRename } from '@/components/session/InlineSessionRename';
import { renameSession } from '@/lib/ipc/conversation';
import { getProjectDir } from '@/lib/para/project-path';
import { logger } from '@/lib/logger';
import { selectSidebarSessions } from '@/lib/sessions/sidebar-grouping';
import { SessionRow } from './SessionRow';
import { resolveSessionRowState } from './sessionRowState';
import { ProgressFill } from '@/components/project/_primitives';

export function ProjectsSection() {
  // Selector subscription (useShallow) — re-render only when one of THESE
  // slices changes, not on every projectStore mutation (e.g. setActiveTab,
  // transient isLoading flips). The whole sidebar is always-mounted, so a bare
  // useProjectStore() re-rendered this tree on unrelated churn (review SYS-3 /
  // perf-001; ContextSidebar.tsx is the in-repo reference).
  const {
    allProjects,
    isLoading: projectsLoading,
    currentProjectId,
    isViewingProjectLanding,
    enterProjectView,
  } = useProjectStore(
    useShallow((s) => ({
      allProjects: s.allProjects,
      isLoading: s.isLoading,
      currentProjectId: s.currentProjectId,
      isViewingProjectLanding: s.isViewingProjectLanding,
      enterProjectView: s.enterProjectView,
    })),
  );

  const recentSessions = useSessionStore((s) => s.recentSessions);
  const activeSession = useSessionStore((s) => s.activeSession);
  const hasActiveRequest = useSessionStore((s) => s.hasActiveRequest);

  // Subscribe to the pins array (stable store reference, not a fresh selector
  // result) so pin/unpin re-renders the affected rows. Per-row pin state is a
  // primitive `.some(...)` computed locally below — never a fresh-array selector
  // (Zustand-v5 has no selector memoization).
  const pins = useSidebarPinStore((s) => s.pins);

  // Per-project open/closed state — initialize with the current project open.
  const [openProjects, setOpenProjects] = useState<Set<string>>(() =>
    currentProjectId ? new Set([currentProjectId]) : new Set(),
  );
  const [showCreateDialog, setShowCreateDialog] = useState(false);

  // Inline-rename target (nested session row) + committed-archive ids. The
  // local archive filter mirrors ProjectSessionList FE-M3 so a just-archived
  // session does not reappear when useArchiveWithUndo un-fades it.
  const [renamingId, setRenamingId] = useState<string | null>(null);
  // Inline-rename target for a PROJECT row (distinct from the session target
  // above — a project and one of its sessions could each be mid-rename).
  const [renamingProjectId, setRenamingProjectId] = useState<string | null>(null);
  const [archivedSessionIds, setArchivedSessionIds] = useState<Set<string>>(new Set());

  // Persist a renamed session title (rename_session IPC + instant store update).
  // The catch surfaces a failed rename instead of silently exiting rename mode
  // (qual-003). useCallback keeps the ref stable for the memoized SessionRow.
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
        logger.error('Failed to rename session', err);
      } finally {
        setRenamingId(null);
      }
    },
    [],
  );

  // Persist a renamed project (rename_project IPC: folder + _meta.yaml + DB row,
  // then an authoritative reload). The project id is stable, so sessions stay
  // linked. The catch surfaces a folder-collision / empty-slug rejection that
  // would otherwise leave the UI looking successful (qual-003).
  const handleProjectRename = async (projectId: string, newName: string) => {
    try {
      await useProjectStore.getState().renameProject(projectId, newName);
    } catch (err) {
      logger.error('Failed to rename project', err);
    } finally {
      setRenamingProjectId(null);
    }
  };

  // E1 deferred-archive flow — fade-out + 10s undo window + deferred Tauri call.
  const { isArchiving, beginArchive } = useArchiveWithUndo();

  // Shared session-switch logic (load_session -> setActiveSession -> chat).
  const { switchToSession, renderSwitchDialog } = useSessionSwitch();

  // Stable per-row callbacks — keep SessionRow's memo intact so a row only
  // re-renders when its own state changes (perf-003).
  const handleSessionArchive = useCallback(
    (session: SessionMetadata) => {
      beginArchive({
        id: session.id,
        category: 'session',
        onArchived: () => {
          setArchivedSessionIds((prev) => {
            const next = new Set(prev);
            next.add(session.id);
            return next;
          });
        },
      });
    },
    [beginArchive],
  );
  const cancelSessionRename = useCallback(() => setRenamingId(null), []);

  // Stable pin toggle — reads current pin state fresh via getState() so the
  // callback ref never changes (keeps SessionRow's memo intact). The store's
  // togglePin is optimistic with rollback (Step A).
  const handleSessionPin = useCallback((session: SessionMetadata) => {
    const store = useSidebarPinStore.getState();
    void store.togglePin('session', session.id, !store.isPinned('session', session.id));
  }, []);

  // SYS-4: partition recentSessions ONCE (O(sessions)) into per-project buckets
  // instead of an O(projects × sessions) inline .filter() per project per render
  // (perf-002 / arch-003). The per-project archive filter stays local (transient
  // UI state, not derivable from recentSessions).
  const sessionsByProject = useMemo(() => selectSidebarSessions(recentSessions), [recentSessions]);

  // Motion: smooth project-group collapse. Gate on reduced-motion per
  // docs/design/reference/motion-conventions.md (Rule 3 — mandatory hook).
  const reduce = useReducedMotion();
  const collapseTransition = reduce
    ? { duration: 0 }
    : { duration: DURATION.entrance, ease: EASE.luxury };

  // E1 mitigation: Show ALL projects (not just those with sessions)
  // so zero-session projects are reachable via the landing page
  const projectsToShow = allProjects;

  const toggleOpen = (projectId: string) => {
    setOpenProjects((prev) => {
      const next = new Set(prev);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  };

  const handleProjectSelect = (projectId: string) => {
    // Always open the group on selection
    setOpenProjects((prev) => {
      if (prev.has(projectId)) return prev;
      const next = new Set(prev);
      next.add(projectId);
      return next;
    });
    if (currentProjectId === projectId && isViewingProjectLanding) {
      // Already viewing this project — stay here (no re-enter)
      return;
    }
    // Enter project landing (same or different project)
    enterProjectView(projectId);
  };

  // Section label (mockup .sec + .sec-label + .sec-add)
  const sectionHeader = (
    <div className="flex items-center px-4 pt-3 pb-1.5">
      <span className="flex-1 text-[11px] font-semibold tracking-[0.1em] uppercase text-orion-fg-muted">
        Projects
      </span>
      <button
        type="button"
        onClick={() => setShowCreateDialog(true)}
        title="Create new project"
        className="text-[13px] leading-none text-orion-fg-muted hover:text-orion-gold transition-colors"
        data-testid="create-project-button"
      >
        +
      </button>
    </div>
  );

  // Loading state
  if (projectsLoading) {
    return (
      <div>
        {sectionHeader}
        <div className="px-4 py-1">
          <span className="text-[12px] text-orion-fg-muted">Loading projects...</span>
        </div>
        {showCreateDialog && (
          <CreateProjectDialog
            onClose={() => setShowCreateDialog(false)}
            onCreated={async (result) => {
              setShowCreateDialog(false);
              await useProjectStore.getState().loadAllProjects();
              useProjectStore.getState().enterProjectView(result.id);
            }}
          />
        )}
      </div>
    );
  }

  return (
    <div>
      {sectionHeader}

      {projectsToShow.length === 0 ? (
        <div className="px-4 py-1">
          <span className="text-[12px] text-orion-fg-muted">No active projects</span>
        </div>
      ) : (
        projectsToShow.map((project) => {
          const isSelected = currentProjectId === project.id;
          const archiving = isArchiving(project.id);
          const isOpen = openProjects.has(project.id);
          // Per-project pin state — primitive boolean derived from the
          // subscribed `pins` array (safe; no fresh-object selector). The
          // `?? []` guards a null IPC result (the registry can resolve null on
          // a fresh/no-vault state) so the row never crashes pre-load.
          const projectPinned = (pins ?? []).some(
            (p) => p.kind === 'project' && p.id === project.id,
          );
          const sessionsForProject = (sessionsByProject.byProjectId.get(project.id) ?? []).filter(
            (s) => !archivedSessionIds.has(s.id),
          );

          // Shared menu actions — Pin · Rename · Archive (all wired). Supplying
          // onRename lights up the "Rename" item in buildRowActions.
          const rowActions = projectRowActions({
            onPin: () =>
              void useSidebarPinStore.getState().togglePin('project', project.id, !projectPinned),
            isPinned: projectPinned,
            onRename: () => setRenamingProjectId(project.id),
            onArchive: () => {
              // Project archive — filesystem entity. sourcePath MUST be the
              // project DIRECTORY. project.path is the absolute _meta.yaml path,
              // so strip it via getProjectDir (mirrors AppShell's resolution);
              // external projects use their external dir. Passing the raw
              // _meta.yaml path made the archive move the wrong target.
              beginArchive({
                id: project.id,
                category: 'project',
                sourcePath: project.externalPath || getProjectDir(project.path),
                displayName: project.name,
                onArchived: () => {
                  void useProjectStore.getState().loadAllProjects();
                },
              });
            },
          });

          return (
            <div key={project.id} className="mt-1 first:mt-0">
              {/* Project group row (mockup .pgroup). Inline-rename branch:
                  render the edit input in a plain div (an <input> may not live
                  inside a <button>), aligned to the row via the chevron-slot
                  spacer + selection dot. */}
              {renamingProjectId === project.id ? (
                <div className="w-full flex items-center gap-2 px-[14px] py-1.5 text-[13px]">
                  <span className="shrink-0 w-2" />
                  <span
                    className={cn(
                      'w-[6px] h-[6px] rounded-dot shrink-0',
                      isSelected ? 'bg-orion-gold' : 'border border-orion-gold/30',
                    )}
                  />
                  <InlineSessionRename
                    currentTitle={project.name}
                    onSave={(t) => handleProjectRename(project.id, t)}
                    onCancel={() => setRenamingProjectId(null)}
                    className="flex-1 min-w-0 text-[13px] font-medium"
                  />
                </div>
              ) : (
                <RowActionsMenu actions={rowActions}>
                  <button
                    type="button"
                    onClick={() => handleProjectSelect(project.id)}
                    aria-disabled={archiving ? 'true' : undefined}
                    aria-expanded={isOpen}
                    className={cn(
                      'group w-full flex items-center gap-2 px-[14px] py-1.5',
                      'text-[13px] font-medium text-orion-fg-muted cursor-pointer',
                      'focus:outline-hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-orion-gold focus-visible:outline-offset-2',
                      // Hover only when NOT selected — keeps the open project gold-stable
                      !isSelected &&
                        'hover:bg-orion-gold/[0.04] hover:text-orion-fg transition-colors',
                      // E1: fade + disable interaction while inside the undo window
                      archiving && 'opacity-50 pointer-events-none',
                      // Selected — gold fill + gold text; appended LAST so tailwind-merge keeps gold
                      isSelected && 'bg-orion-gold/15 text-orion-gold',
                    )}
                  >
                    {/* Chevron (mockup .pchev) — rotates 90deg when open. Clicking
                      it toggles open/closed only (stopPropagation). */}
                    <span
                      role="button"
                      tabIndex={-1}
                      aria-label={isOpen ? 'Collapse project' : 'Expand project'}
                      data-testid="project-collapse-toggle"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleOpen(project.id);
                      }}
                      className="shrink-0 w-2 flex items-center justify-center"
                    >
                      <ChevronRight
                        className={cn(
                          'w-2 h-2 text-orion-fg-subtle transition-transform',
                          isOpen && 'rotate-90',
                        )}
                      />
                    </span>

                    {/* Selection dot (mockup .pdot): solid gold = selected,
                      gold-outline = unselected. */}
                    <span
                      className={cn(
                        'w-[6px] h-[6px] rounded-dot shrink-0',
                        isSelected ? 'bg-orion-gold' : 'border border-orion-gold/30',
                      )}
                    />

                    {/* Project name (mockup .pname) */}
                    <span className="flex-1 truncate text-left">{project.name}</span>

                    {/* Per-project progress (TASK-004 / VF-005): a thin gold bar
                      read from the store object's already-loaded nullable
                      `progress` (SELECT *). Rendered only when a value exists —
                      gate-on-real-data, no fabricated bar, no per-row fetch. */}
                    {typeof project.progress === 'number' && (
                      <ProgressFill value={project.progress} height={3} className="w-8 shrink-0" />
                    )}

                    {/* Nested-session count (mockup .pcount). Fades on row hover
                      so the RowActionsMenu ⋮ replaces it instead of overlapping. */}
                    <span className="text-[11px] text-orion-fg-muted shrink-0 transition-opacity group-hover:opacity-0">
                      {sessionsForProject.length}
                    </span>
                  </button>
                </RowActionsMenu>
              )}

              {/* Nested session rows (mockup .sess) — smooth height/opacity
                  collapse via AnimatePresence + motion.div (reduced-motion
                  gated). initial={false} avoids an entrance flash on groups
                  that are already open at mount. */}
              <AnimatePresence initial={false}>
                {isOpen && (
                  <motion.div
                    key="nested-sessions"
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={collapseTransition}
                    className="overflow-hidden"
                  >
                    {sessionsForProject.map((session) => {
                      const isSessionActive = activeSession?.id === session.id;
                      const isRunning = hasActiveRequest(session.conversationId);
                      // ARCHIVED: derive the faint treatment from the transient
                      // isArchiving undo window. NEEDS-RESPONSE is DORMANT.
                      const isArchived = isArchiving(session.id);
                      // Per-session pin state — primitive boolean from the
                      // subscribed `pins` array (no fresh-object selector).
                      // `?? []` guards a null pre-load IPC result.
                      const sessionPinned = (pins ?? []).some(
                        (p) => p.kind === 'session' && p.id === session.id,
                      );
                      const state = resolveSessionRowState({
                        isRunning,
                        needsResponse: false,
                        isActive: isSessionActive,
                        isArchived,
                      });
                      return (
                        <SessionRow
                          key={session.id}
                          session={session}
                          state={state}
                          isActive={isSessionActive}
                          isArchived={isArchived}
                          isRenaming={renamingId === session.id}
                          rowClassName="pl-7 pr-8"
                          renameClassName="pl-7 pr-2"
                          isPinned={sessionPinned}
                          onSwitch={switchToSession}
                          onRename={setRenamingId}
                          onArchive={handleSessionArchive}
                          onPin={handleSessionPin}
                          onRenameSave={handleSessionRename}
                          onRenameCancel={cancelSessionRename}
                        />
                      );
                    })}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          );
        })
      )}

      {showCreateDialog && (
        <CreateProjectDialog
          onClose={() => setShowCreateDialog(false)}
          onCreated={async (result) => {
            setShowCreateDialog(false);
            await useProjectStore.getState().loadAllProjects();
            useProjectStore.getState().enterProjectView(result.id);
          }}
        />
      )}

      {/* Per-instance attachment-switch dialog (only one switch in flight) */}
      {renderSwitchDialog()}
    </div>
  );
}
