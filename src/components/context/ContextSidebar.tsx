/**
 * ContextSidebar Component (Redesigned)
 *
 * Right sidebar:
 * 1. TASKS - Auto-hides when empty
 * 2. INSTRUCTIONS - Pinned CLAUDE.md (only when a project is selected)
 * 3. FILES - Project selector + "By type" / "Folders" view toggle
 *
 * Design: No header. Single scrollable area.
 */

import { memo, useState, useMemo, useEffect, type MouseEvent as ReactMouseEvent } from 'react';
import { cn } from '@/lib/utils';
import { ChevronDown, FolderOpen } from 'lucide-react';
import { useProjectStore } from '@/stores/projectStore';
import { useProjectContext } from '@/hooks/useProjectContext';
import { useProjectFiles } from '@/hooks/useProjectFiles';
import { useSessionStore } from '@/stores/sessionStore';
import { useTodoStore } from '@/stores/todoStore';
import { ProjectSelector } from './ProjectSelector';
import { FileTree } from './FileTree';
import { InstructionsCard } from './InstructionsCard';
import { FileViewToggle } from './FileViewToggle';
import { FilesByType } from './FilesByType';
import { useRailUiStore } from '@/stores/railUiStore';
import { RailCard } from './RailCard';
// ContextSection removed — was adding no value
import { TodoPanel } from './TodoPanel';
import { WorkflowProgress, isActiveWorkflow } from './WorkflowProgress';
import { useShallow } from 'zustand/react/shallow';
import { getProjectDir } from '@/lib/para/project-path';
import { useStreamingSelector } from '@/components/providers/StreamingProvider';

export interface ContextSidebarProps {
  /** Whether the sidebar is collapsed */
  isCollapsed?: boolean;
  /** CSS class overrides */
  className?: string;
}

export const ContextSidebar = memo(function ContextSidebar({
  isCollapsed = false,
  className,
}: ContextSidebarProps) {
  useProjectContext();

  // Latest CCW workflow event for progress display. Subscribed internally via
  // the streaming selector (not a prop) so only THIS memo'd component
  // re-renders when a workflow event arrives — the shell stays untouched by
  // per-frame streaming context churn.
  const lastCcwEvent = useStreamingSelector((s) => s.lastCcwEvent);

  const activeSession = useSessionStore((s) => s.activeSession);

  // Conditional-card gates + card-count chrome (mockup .card-count)
  const todoItems = useTodoStore((s) => s.items);
  const todoCompleted = todoItems.filter((i) => i.status === 'completed').length;

  // Rail UI state is PERSISTED (railUiStore) so it survives the remount that
  // happens when opening a file flips the canvas layout, and across sessions.
  const filesView = useRailUiStore((s) => s.filesView);
  const setFilesView = useRailUiStore((s) => s.setFilesView);
  const collapsed = useRailUiStore((s) => s.collapsed);
  const toggleCollapsed = useRailUiStore((s) => s.toggleCollapsed);
  const tasksCollapsed = collapsed['card:tasks'] ?? false;
  const filesCollapsed = collapsed['card:files'] ?? false;
  const projectCollapsed = collapsed['card:project'] ?? false;

  // Resizable rail (drag the left edge — like the left sidebar). Width is
  // persisted + clamped to [RAIL_MIN_WIDTH, RAIL_MAX_WIDTH] by the store.
  const railWidth = useRailUiStore((s) => s.width);
  const setRailWidth = useRailUiStore((s) => s.setWidth);
  const [resizing, setResizing] = useState(false);

  const onResizeStart = (e: ReactMouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = railWidth;
    setResizing(true);
    const onMove = (ev: globalThis.MouseEvent) => setRailWidth(startW + (startX - ev.clientX));
    const onUp = () => {
      setResizing(false);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.style.removeProperty('cursor');
      document.body.style.removeProperty('user-select');
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  };

  // Track workflow dismiss state — resets when a new workflow event arrives
  const [workflowDismissed, setWorkflowDismissed] = useState(false);
  const workflowKey = lastCcwEvent
    ? ((lastCcwEvent.executionId as string) ??
      (lastCcwEvent.loopId as string) ??
      String(lastCcwEvent.timestamp))
    : null;
  useEffect(() => {
    setWorkflowDismissed(false);
  }, [workflowKey]);

  // Show the live CCW WorkflowProgress in the Tasks card slot when one is active.
  const showWorkflow = Boolean(
    lastCcwEvent && isActiveWorkflow(lastCcwEvent) && !workflowDismissed,
  );

  const {
    allProjects,
    error: storeError,
    currentProjectId,
    isViewingProjectLanding,
  } = useProjectStore(
    useShallow((state) => ({
      allProjects: state.allProjects,
      error: state.error,
      currentProjectId: state.currentProjectId,
      isViewingProjectLanding: state.isViewingProjectLanding,
    })),
  );

  // When viewing the landing page, use the left sidebar's project selection.
  // Otherwise, use the session's assigned project (existing behavior).
  const sessionProjectId = isViewingProjectLanding
    ? currentProjectId
    : (activeSession?.projectId ?? null);
  const currentProject = allProjects.find((p) => p.id === sessionProjectId) ?? null;
  const hasSelectedProject = sessionProjectId !== null && currentProject !== null;
  const shouldShowFileTree = currentProject?.path && !storeError && hasSelectedProject;
  const projectDirectory = currentProject?.externalPath
    ? currentProject.externalPath
    : currentProject?.path
      ? getProjectDir(currentProject.path)
      : null;
  // Resolve area name from areaId for Vital Stats
  const areaName = useMemo(() => {
    if (!currentProject?.areaId) return null;
    return currentProject.areaId
      .replace(/^area_/, '')
      .replace(/-/g, ' ')
      .replace(/\b\w/g, (c: string) => c.toUpperCase());
  }, [currentProject?.areaId]);

  // Single bounded recursive scan, shared by the Instructions gate (hasInstructions)
  // and the Files card's "By type" view (byType). Null path = idle, no scan.
  const projectFiles = useProjectFiles(
    shouldShowFileTree && projectDirectory ? projectDirectory : null,
  );

  return (
    <aside
      role="complementary"
      aria-label="Context"
      style={{ width: isCollapsed ? 0 : railWidth }}
      className={cn(
        'relative flex flex-col shrink-0 overflow-hidden',
        'bg-orion-bg-secondary',
        'border-l border-orion-border',
        'ease-luxury',
        // Animate collapse, but never lag the width while actively dragging.
        resizing ? 'transition-[opacity]' : 'transition-all duration-300',
        isCollapsed ? 'opacity-0' : 'opacity-100',
        className,
      )}
    >
      {/* Resize handle — drag the left edge to widen (persisted, clamped). */}
      {!isCollapsed && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize context sidebar"
          onMouseDown={onResizeStart}
          className="group/resize absolute left-0 inset-y-0 w-1.5 z-20 cursor-col-resize"
        >
          <span
            className={cn(
              'absolute left-0 inset-y-0 w-px transition-colors',
              resizing ? 'bg-orion-gold/60' : 'bg-transparent group-hover/resize:bg-orion-gold/40',
            )}
          />
        </div>
      )}

      {/* NO HEADER — removed in redesign */}

      {/* v3-21 separated-card stack (mockup .right-scroll):
          10px padding, 8px gap, single scroll. */}
      <div
        className={cn(
          'flex-1 overflow-y-auto p-[10px] flex flex-col gap-2',
          isCollapsed && 'hidden',
        )}
      >
        {/* CARD 1: TASKS — appears only when an active workflow OR todo items exist
            (mockup .card; card-count = done / total). Wraps the
            WorkflowProgress-vs-TodoPanel swap. */}
        {(showWorkflow || todoItems.length > 0) && (
          <RailCard
            label="Tasks"
            count={showWorkflow ? undefined : `${todoCompleted} / ${todoItems.length}`}
            collapsed={tasksCollapsed}
            onToggle={() => toggleCollapsed('card:tasks')}
          >
            {showWorkflow ? (
              <div className="px-3 pb-1">
                <WorkflowProgress
                  event={lastCcwEvent!}
                  onDismiss={() => setWorkflowDismissed(true)}
                />
              </div>
            ) : (
              <TodoPanel />
            )}
          </RailCard>
        )}

        {/* No Activity card here by design: activity renders only in the chat
            surface via ChatColumn's inline ActivityStreamV3, alongside the
            messages it describes. Do not add a duplicate feed in the right rail. */}

        {/* CARD: INSTRUCTIONS — pins the project's CLAUDE.md (relabeled). Shows
            only when a project is selected AND a root CLAUDE.md exists. */}
        {hasSelectedProject && projectDirectory && projectFiles.hasInstructions && (
          <InstructionsCard projectDirectory={projectDirectory} />
        )}

        {/* CARD 2: FILES — always present, flex-fill so it grows (mockup .card.flex-fill).
            Wraps the Working-Folder ProjectSelector + FileTree + landing Vital Stats. */}
        <RailCard
          label="Files"
          flexFill
          collapsed={filesCollapsed}
          onToggle={() => toggleCollapsed('card:files')}
          bodyClassName="px-0"
        >
          <div className="px-3 pb-1">
            {/* Preserved: nested Working-Folder collapse seam from the prior design. */}
            <button
              data-testid="project-collapse-toggle"
              onClick={() => toggleCollapsed('card:project')}
              className="w-full flex items-center justify-between py-1 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-orion-gold/40"
            >
              <h4 className="text-[10px] leading-[14px] font-bold text-orion-fg-muted uppercase tracking-[0.06em]">
                Working Folder
              </h4>
              <ChevronDown
                className={cn(
                  'w-3 h-3 text-orion-fg-muted transition-transform',
                  projectCollapsed && '-rotate-90',
                )}
              />
            </button>

            {!projectCollapsed && (
              <>
                <ProjectSelector
                  overrideProjectId={isViewingProjectLanding ? currentProjectId : undefined}
                />
                {/* Vital Statistics — only on project landing page */}
                {isViewingProjectLanding && currentProject && (
                  <ProjectVitalStats project={currentProject} areaName={areaName} />
                )}
              </>
            )}
          </div>

          {/* Files content — renders only when a project with a real path is selected.
              "By type" (recursive kind sections) | "Folders" (the existing lazy tree). */}
          {!projectCollapsed && shouldShowFileTree && projectDirectory && (
            <>
              <FileViewToggle
                view={filesView}
                onChange={setFilesView}
                folderCount={projectFiles.folders.length}
              />
              {filesView === 'type' ? (
                <FilesByType
                  byType={projectFiles.byType}
                  isLoading={projectFiles.isLoading}
                  error={projectFiles.error}
                />
              ) : (
                <div className="mt-1">
                  <FileTree projectPath={projectDirectory} />
                </div>
              )}
            </>
          )}
        </RailCard>
      </div>
    </aside>
  );
});

// ─── Vital Statistics (project landing page only) ───

const STATUS_COLORS: Record<string, string> = {
  active: 'text-orion-success',
  paused: 'text-orion-warning',
  completed: 'text-orion-info',
  cancelled: 'text-orion-error',
  archived: 'text-orion-fg-muted',
};

function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: '2-digit' });
}

function ProjectVitalStats({
  project,
  areaName,
}: {
  project: import('@/db/schema').ParaProject;
  areaName: string | null;
}) {
  const statusColor = STATUS_COLORS[project.status] ?? 'text-orion-fg';

  return (
    <div className="shrink-0 px-4 py-3">
      {/* Linked Area — inline with gold icon */}
      {areaName && (
        <div className="flex items-center gap-2 mb-3">
          <FolderOpen className="w-3.5 h-3.5 text-orion-gold" />
          <span className="text-orion-xs text-orion-fg-muted">{areaName}</span>
        </div>
      )}

      {/* Stat rows — minimal, no card borders */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-orion-2xs text-orion-fg-muted/60 uppercase tracking-widest">
            Status
          </span>
          <span className={cn('text-orion-2xs font-medium uppercase', statusColor)}>
            {project.status}
          </span>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-orion-2xs text-orion-fg-muted/60 uppercase tracking-widest">
            Created
          </span>
          <span className="text-orion-2xs text-orion-fg-muted font-medium">
            {formatShortDate(project.createdAt)}
          </span>
        </div>

        {project.deadline && (
          <div className="flex items-center justify-between">
            <span className="text-orion-2xs text-orion-fg-muted/60 uppercase tracking-widest">
              Deadline
            </span>
            <span className="text-orion-2xs text-orion-warning font-medium">
              {formatShortDate(project.deadline)}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
