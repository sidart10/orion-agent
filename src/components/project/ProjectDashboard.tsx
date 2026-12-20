/**
 * ProjectDashboard -- Shell component for the project view (v3).
 *
 * v3 shell: a single centered column —
 * slim hero (ProjectHeader) + secondary nav (ProjectTabBar) + per-tab content.
 * Each tab owns its own internal layout (Home brings its own rail in Wave 3),
 * so the old dashboard-level ConnectionsRail 2-col grid is gone.
 *
 * Tab IA: Home · Tasks · Sessions · Files · Settings. Tasks folds the
 * Board/List/Calendar views under a sub-view switch (store.tasksView).
 *
 * Wave 1 builds the foundation; Home/Settings/Files render lightweight stubs
 * until their waves (3/2/6). Tasks + Sessions are live.
 *
 * T2 mitigation: keeps a local copy of the project prop so the dashboard
 * stays mounted even if a status change causes the project to drop from
 * the "active" sidebar list.
 */

'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { cn } from '@/lib/utils';
import { ProjectHeader } from './ProjectHeader';
import { ProjectTabBar } from './ProjectTabBar';
import { ProjectPageShell } from './ProjectPageShell';
import { SessionsTabView } from './SessionsTabView';
import { ProjectHomeView } from './ProjectHomeView';
import { TaskDetailPanel } from '@/components/command-center/TaskDetailPanel';
import { ProjectTasksBoard, type BoardTaskStatus } from './ProjectTasksBoard';
import { TaskListView } from './TaskListView';
import { CalendarView } from './CalendarView';
import { ProjectFilesView, type BrowserFile } from './ProjectFilesView';
import { ProjectSettingsView } from './ProjectSettingsView';
import { deleteProjectByPath } from '@/lib/para/queries/mutations';
import type { ProjectTaskCardData } from './ProjectTaskCard';
import { createTaskInline, updateTask } from '@/lib/ipc/task-commands';
import { toast } from 'sonner';
import { useTaskExecution } from '@/hooks/useTaskExecution';
import { useProjectTasks } from '@/hooks/useProjectTasks';
import { useProjectSessions } from '@/hooks/useProjectSessions';
import { useRecentProjectFiles } from '@/hooks/useRecentProjectFiles';
import { useCanvasStore } from '@/stores/canvasStore';
import { getCanvasModeOrFallback, getExtension } from '@/lib/canvas';
import { revealInFinder } from '@/lib/ipc/filesystem';
import { logger } from '@/lib/logger';
import { formatRelativeTime } from '@/lib/cron-helpers';
import { useProjectStore } from '@/stores/projectStore';
import { getProjectSummary } from '@/lib/para/queries/aggregates';
import type { ActiveTaskWithProject } from '@/lib/para/queries/tasks';
import { getProjectById } from '@/lib/para/queries/projects';
import { updateProject } from '@/lib/para/queries/updateProject';
import type { ParaProject } from '@/db/schema';
import type { ProjectSummary } from '@/lib/para/queries/aggregates';
import type { ProjectUpdate } from '@/lib/para/queries/updateProject';
import { isOrionAssignee, ORION_ASSIGNEE_ID } from '@/lib/para/assignee-menu';
import { isDoneTaskStatus, normalizeTaskStatus } from '@/lib/para/task-constants';

// ---------------------------------------------------------------------------
// Tasks board: ActiveTaskWithProject → ProjectTaskCardData mapping (real data).
// The v3 Tasks tab is a single board (no List/Calendar sub-views).
// ---------------------------------------------------------------------------

function taskInitials(name: string): string {
  const p = name
    .trim()
    .split(/[\s-]+/)
    .filter(Boolean);
  if (p.length === 0) return '?';
  return (p.length === 1 ? p[0].slice(0, 2) : p[0][0] + p[p.length - 1][0]).toUpperCase();
}

function parseTagList(tags: string | null | undefined): string[] {
  if (!tags) return [];
  try {
    const parsed = JSON.parse(tags);
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === 'string') : [];
  } catch {
    return [];
  }
}

function toCanonicalBoardStatus(status: unknown): BoardTaskStatus {
  return normalizeTaskStatus(status) ?? 'todo';
}

/** Format a due date → short label + soon/overdue tone (real, blockedBy-style gating). */
// (date-only strings get a T00:00:00 suffix below so they parse as LOCAL midnight —
// bare `new Date("YYYY-MM-DD")` is UTC midnight, which shifts a day back in
// negative-offset timezones. Same bug class as the launchpad UTC-today fix.)
function formatDue(due: string): { label: string; tone?: 'soon' | 'overdue' } {
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(due) ? `${due}T00:00:00` : due);
  const ms = d.getTime();
  if (!Number.isFinite(ms)) return { label: due };
  const startToday = new Date();
  startToday.setHours(0, 0, 0, 0);
  const diffDays = Math.round(
    (new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - startToday.getTime()) /
      86_400_000,
  );
  const label = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  if (diffDays < 0) return { label: `${Math.abs(diffDays)}d overdue`, tone: 'overdue' };
  if (diffDays <= 3) return { label, tone: 'soon' };
  return { label };
}

function toBoardCard(t: ActiveTaskWithProject): ProjectTaskCardData {
  const isOrion = isOrionAssignee(t);
  const isAgent = !isOrion && t.assigneeType === 'agent';
  const isSelf =
    !isOrion &&
    !isAgent &&
    (t.assigneeType === 'user' || t.assignee === 'user' || t.assignee === 'me');
  const name = isOrion ? 'Orion' : isSelf ? 'you' : t.assignee || (isAgent ? 'agent' : 'you');
  const status = toCanonicalBoardStatus(t.status);
  const isDone = status === 'done';
  return {
    id: t.id,
    seq: t.seq,
    title: t.title,
    status,
    priority: t.priority ?? undefined,
    assignee: {
      type: isOrion ? 'orion' : isAgent ? 'agent' : 'human',
      name,
      initials: isSelf ? 'S' : taskInitials(name),
    },
    tags: parseTagList(t.tags),
    blockedBy: t.blockedBy || null,
    // Done cards show their completion time, not a (stale) due tone.
    due: !isDone && t.dueDate ? formatDue(t.dueDate) : null,
    doneAgo: isDone && t.completedAt ? formatRelativeTime(t.completedAt) : null,
  };
}

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface ProjectDashboardProps {
  project: ParaProject;
  onStartSession: (message: string) => void;
  onSelectSession: (sessionId: string) => void;
  className?: string;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function ProjectDashboard({
  project,
  onStartSession,
  onSelectSession,
  className,
}: ProjectDashboardProps) {
  const allProjects = useProjectStore((s) => s.allProjects);
  // T2 mitigation: local copy prevents unmount if status changes to non-active
  const [localProject, setLocalProject] = useState<ParaProject>(project);

  // Sync from prop when project.id changes
  useEffect(() => {
    setLocalProject(project);
  }, [project.id]);

  // Store-driven tab state
  const activeTab = useProjectStore((s) => s.activeTab);
  const setActiveTab = useProjectStore((s) => s.setActiveTab);

  // Tasks sub-view (Board · List · Calendar). Local — resets per mount. Only the
  // board is the uncapped-width exception; List/Calendar use the reading width.
  const [tasksView, setTasksView] = useState<'board' | 'list' | 'calendar'>('board');

  // Fetched data
  const [summary, setSummary] = useState<ProjectSummary | null>(null);

  // Project tasks via dedicated hook (filters archived, augments projectName)
  const {
    taskGroups,
    doneCount,
    openCount,
    progressPct,
    isLoading: _tasksLoading,
    refresh: refreshTasks,
  } = useProjectTasks(project.id, project.name);
  const tasks = useMemo(() => taskGroups.flatMap((g) => g.tasks), [taskGroups]);

  // Recent sessions — Home rail + the Tasks "Related:" strip both reuse this
  // project-scoped query. Gated to those two tabs so the Sessions tab's own
  // useProjectSessions instance stays the sole fetcher when IT is active.
  const { sessions: recentProjectSessions, totalCount: recentSessionsTotal } = useProjectSessions(
    activeTab === 'home' || activeTab === 'tasks' ? localProject.id : null,
  );

  // Recent documents + images for the Home tab (newest-first via stat-rank over
  // the recursive scan). Gated to Home — the only consumer.
  const { documents: recentDocuments, images: recentImages } = useRecentProjectFiles(
    activeTab === 'home' ? localProject.path : null,
  );

  // Open / reveal a project file from the Home recent-files sections.
  const canvasOpenFile = useCanvasStore((s) => s.openFile);
  const handleOpenProjectFile = useCallback(
    async (f: BrowserFile) => {
      try {
        const mode = getCanvasModeOrFallback(getExtension(f.name));
        if (mode) canvasOpenFile(f.path, mode);
        else await revealInFinder(f.path);
      } catch (e) {
        logger.error('[ProjectDashboard] open file failed:', e);
      }
    },
    [canvasOpenFile],
  );
  const handleRevealProjectFile = useCallback((f: BrowserFile) => {
    void revealInFinder(f.path).catch((e) =>
      logger.error('[ProjectDashboard] reveal file failed:', e),
    );
  }, []);

  // Task execution — hand-off ("Let Orion take it") + drag todo/queued→in_progress
  const { executeTask } = useTaskExecution();

  // Task detail panel overlay
  const [selectedTask, setSelectedTask] = useState<ActiveTaskWithProject | null>(null);

  // Create a task into this project, then refresh (board filtering/sorting is
  // owned by ProjectTasksBoard itself).
  const handleCreateTask = useCallback(
    async (status: BoardTaskStatus = 'todo') => {
      try {
        await createTaskInline('New task', localProject.path, {
          projectId: localProject.id,
          status,
        });
        await refreshTasks();
        toast.success('Task created — click it to edit');
      } catch {
        toast.error('Failed to create task');
      }
    },
    [localProject.path, localProject.id, refreshTasks],
  );

  // Fetch summary on mount / project change
  const fetchSummary = useCallback(async (projectId: string) => {
    const newSummary = await getProjectSummary(projectId);
    setSummary(newSummary);
  }, []);

  useEffect(() => {
    fetchSummary(project.id);
  }, [project.id, fetchSummary]);

  // Listen for para-entity-synced to refetch summary
  useEffect(() => {
    const handler = () => {
      fetchSummary(project.id);
    };
    window.addEventListener('para-entity-synced', handler);
    return () => window.removeEventListener('para-entity-synced', handler);
  }, [project.id, fetchSummary]);

  // Keep selectedTask in sync when tasks refresh
  const selectedTaskId = selectedTask?.id ?? null;
  useEffect(() => {
    if (!selectedTaskId) return;
    const updated = tasks.find((t) => t.id === selectedTaskId);
    if (updated) {
      setSelectedTask(updated);
    } else {
      setSelectedTask(null);
    }
  }, [tasks, selectedTaskId]);

  // Task stats derived from hook data. `total` = the UNIFIED open population
  // (TASK-002: non-archived non-done) so the header chip agrees with the Home
  // list, the rail, and the tab badge — killing the "59 tasks" vs "No open
  // tasks" contradiction. `completed` stays the all-time done count.
  const taskStats = { total: openCount, completed: doneCount };

  // Update handler: persist, refresh sidebar, refetch this project
  const handleUpdate = useCallback(
    async (updates: ProjectUpdate) => {
      await updateProject(project.id, updates);

      // Refresh sidebar list (may exclude this project if status changed)
      useProjectStore.getState().loadAllProjects();

      // Always refetch THIS project directly so dashboard stays mounted
      const fresh = await getProjectById(project.id);
      if (fresh) setLocalProject(fresh);

      // Refetch summary and tasks
      await fetchSummary(project.id);
      await refreshTasks();
    },
    [project.id, fetchSummary, refreshTasks],
  );

  return (
    <div className={cn('flex-1 flex flex-col min-w-0 bg-orion-surface relative', className)}>
      <div className="flex-1 overflow-y-auto custom-scrollbar">
        {/* v3 shell — ProjectPageShell owns width + the .project-page-root editorial
            scale (TASK-001). Tasks board is the uncapped exception; all else 1180-capped. */}
        <ProjectPageShell
          variant={activeTab === 'tasks' && tasksView === 'board' ? 'board' : 'reading'}
        >
          <ProjectHeader
            project={localProject}
            summary={summary}
            taskStats={taskStats}
            onUpdate={handleUpdate}
          />

          <ProjectTabBar
            activeTab={activeTab}
            onTabChange={setActiveTab}
            counts={{ tasks: openCount }}
          />

          {/* ── HOME (Wave 2 — full faithful layout; open-tasks real, backend widgets gated null) ── */}
          {activeTab === 'home' &&
            (() => {
              const open = tasks.filter((t) => !isDoneTaskStatus(t.status));
              const initialsOf = (n: string) => {
                const p = n
                  .trim()
                  .split(/[\s-]+/)
                  .filter(Boolean);
                if (p.length === 0) return '?';
                return (
                  p.length === 1 ? p[0].slice(0, 2) : p[0][0] + p[p.length - 1][0]
                ).toUpperCase();
              };
              const homeTasks = open.slice(0, 5).map((t) => {
                const isAgent = t.assigneeType === 'agent';
                const name = t.assignee || (isAgent ? 'agent' : 'you');
                return {
                  id: t.id,
                  seq: t.seq,
                  title: t.title,
                  status: t.status,
                  assignee: {
                    type: (isAgent ? 'agent' : 'human') as 'human' | 'agent',
                    name,
                    initials: initialsOf(name),
                  },
                  priority: t.priority ?? 3,
                };
              });
              // Real recent sessions for the rail (top 5, most-recent-first from the
              // project-scoped query). Pill carries real metadata (message count) —
              // not a fabricated model/category tag.
              const recentSessions = recentProjectSessions.slice(0, 5).map((s) => ({
                id: s.id,
                title: s.title || s.displayName,
                pill: `${s.messageCount} msg${s.messageCount === 1 ? '' : 's'}`,
                ago: formatRelativeTime(s.lastActive),
                onOpen: () => onSelectSession(s.id),
              }));
              return (
                <ProjectHomeView
                  onSend={onStartSession}
                  openTasks={homeTasks}
                  openTasksTotal={openCount}
                  onSelectTask={(id) => {
                    const t = tasks.find((x) => x.id === id);
                    if (t) setSelectedTask(t);
                  }}
                  onSeeAllTasks={() => setActiveTab('tasks')}
                  recentSessions={recentSessions.length ? recentSessions : null}
                  recentSessionsTotal={recentSessionsTotal}
                  recentDocuments={recentDocuments.length ? recentDocuments : null}
                  recentImages={recentImages.length ? recentImages : null}
                  onOpenFile={handleOpenProjectFile}
                  onRevealFile={handleRevealProjectFile}
                  onSeeAllSessions={() => setActiveTab('sessions')}
                  onSeeAllFiles={() => setActiveTab('files')}
                  /* timeline / activeRun — wired in the capture layer (gated null = section omitted, not faked) */
                />
              );
            })()}

          {/* ── TASKS (single Kanban board) ── */}
          {activeTab === 'tasks' && (
            <>
              {/* Board · List · Calendar switcher — sits above the board's own
                  toolbar. Returning to Board re-syncs the shared task list, since
                  the List view self-fetches + edits on its own useProjectTasks. */}
              <div className="mb-4 inline-flex items-center gap-0.5 rounded-6 bg-orion-bg-tertiary p-0.5">
                {(['board', 'list', 'calendar'] as const).map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => {
                      if (v === 'board' && tasksView !== 'board') void refreshTasks();
                      setTasksView(v);
                    }}
                    className={cn(
                      'rounded-5 px-3 py-1 text-orion-2xs-lg font-medium capitalize transition-colors',
                      tasksView === v
                        ? 'bg-orion-bg-secondary text-orion-gold'
                        : 'text-orion-fg-muted hover:text-orion-fg',
                    )}
                  >
                    {v}
                  </button>
                ))}
              </div>

              {tasksView === 'board' && (
                <ProjectTasksBoard
                  tasks={tasks.map(toBoardCard)}
                  related={recentProjectSessions.slice(0, 2).map((s) => ({
                    label: `Session — ${s.title || s.displayName}`,
                    onOpen: () => onSelectSession(s.id),
                  }))}
                  onNewTask={() => handleCreateTask('todo')}
                  onAddInColumn={(status) => handleCreateTask(status)}
                  onSelectTask={(id) => {
                    const t = tasks.find((x) => x.id === id);
                    if (t) setSelectedTask(t);
                  }}
                  onMoveTask={async (taskId, toStatus) => {
                    try {
                      await updateTask(taskId, { status: toStatus });
                      await refreshTasks();
                    } catch {
                      toast.error('Failed to move task');
                    }
                  }}
                  onExecuteTask={(taskId) => {
                    const t = tasks.find((x) => x.id === taskId);
                    if (t) executeTask(t);
                  }}
                  onAssignTask={async (taskId, choice) => {
                    try {
                      await updateTask(taskId, {
                        assigneeType: choice.type,
                        assigneeId: choice.id,
                        assignee: choice.name,
                      });
                      // Assigning to Orion IS the hand-off ("hands it off now") —
                      // same execution path as "Let Orion take it".
                      if (choice.id === ORION_ASSIGNEE_ID) {
                        const t = tasks.find((x) => x.id === taskId);
                        if (t && t.status !== 'done') executeTask(t);
                      }
                      await refreshTasks();
                    } catch {
                      toast.error('Failed to update assignee');
                    }
                  }}
                />
              )}

              {tasksView === 'list' && (
                <TaskListView
                  projectId={localProject.id}
                  projectName={localProject.name}
                  projects={[localProject]}
                  onSelectTask={setSelectedTask}
                />
              )}

              {tasksView === 'calendar' && (
                <CalendarView
                  tasks={tasks}
                  onSelectTask={setSelectedTask}
                  projectDeadline={localProject.deadline}
                  onShowList={() => setTasksView('list')}
                />
              )}
            </>
          )}

          {/* ── SESSIONS ── */}
          {activeTab === 'sessions' && (
            <SessionsTabView
              projectId={localProject.id}
              onSelectSession={onSelectSession}
              onNewSession={() => onStartSession('')}
            />
          )}

          {/* ── FILES ── */}
          {activeTab === 'files' && <ProjectFilesView projectMetaPath={localProject.path} />}

          {/* ── SETTINGS ── */}
          {activeTab === 'settings' && (
            <ProjectSettingsView
              project={localProject}
              onUpdate={handleUpdate}
              computedProgress={progressPct}
              onArchived={() => {
                // The project left active PARA — navigate away + refresh.
                useProjectStore.getState().setCurrentProjectId(null);
                void useProjectStore.getState().loadAllProjects();
              }}
              onDelete={async () => {
                await deleteProjectByPath(localProject.path);
                useProjectStore.getState().setCurrentProjectId(null);
                await useProjectStore.getState().loadAllProjects();
              }}
            />
          )}
        </ProjectPageShell>
      </div>

      {/* Task detail panel overlay */}
      {selectedTask && (
        <TaskDetailPanel
          task={selectedTask}
          projects={allProjects}
          onClose={() => setSelectedTask(null)}
        />
      )}
    </div>
  );
}
