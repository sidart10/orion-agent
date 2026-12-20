'use client';

/**
 * ArchiveOpenTasksDialog — the open-tasks decision seam for project archive.
 *
 * Archiving a project whose tasks are still open is a decision the USER owns
 * (AI-with-you): the backend refuses to write anything and returns a
 * `needsDecision` outcome, which `archiveStore` holds as `pendingTaskDecision`.
 * This dialog is the single global mount (AppShell) that renders that state —
 * every archive surface (Archive hub, stale-candidate accept, project
 * settings) funnels through it.
 *
 * The two decisions mirror the backend contract exactly:
 *   - Archive tasks with the project (`openTaskAction: 'archive'`) — the open
 *     tasks freeze into cold storage and come back if the project is restored.
 *   - Move open tasks to another project (`openTaskAction: 'move'`) — reveals
 *     an inline project picker; done tasks stay with the archived project.
 * Cancel archives nothing.
 *
 * One gold CTA (Archive project); ghost Cancel — AI-WITH-YOU >1-gold-per-view.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { toast } from 'sonner';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useArchiveStore } from '@/stores/archiveStore';
import { useProjectStore } from '@/stores/projectStore';
import { getActiveProjects } from '@/lib/para/queries/projects';
import { normalizeTaskStatus, STATUS_STYLES } from '@/lib/para/task-constants';
import type { OpenTaskAction } from '@/types/archive';
import type { ParaProject } from '@/db/schema';

// =============================================================================
// Choice model
// =============================================================================

interface ChoiceOption {
  value: OpenTaskAction;
  name: string;
  desc: string;
}

const CHOICE_OPTIONS: ChoiceOption[] = [
  {
    value: 'archive',
    name: 'Archive the tasks with the project',
    desc: 'Open tasks freeze into cold storage. Restoring the project brings them back.',
  },
  {
    value: 'move',
    name: 'Move open tasks to another project',
    desc: 'Open work continues under a successor. Done tasks stay with the archive.',
  },
];

// =============================================================================
// Component
// =============================================================================

export function ArchiveOpenTasksDialog() {
  const pending = useArchiveStore((s) => s.pendingTaskDecision);
  const resolvePendingArchive = useArchiveStore((s) => s.resolvePendingArchive);
  const cancelPendingArchive = useArchiveStore((s) => s.cancelPendingArchive);

  // --- Form state -----------------------------------------------------------
  const [action, setAction] = useState<OpenTaskAction>('archive');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // --- Inline project-picker state (view state, local only) -----------------
  const [projects, setProjects] = useState<ParaProject[]>([]);
  const [projectSearch, setProjectSearch] = useState('');
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);

  const isOpen = pending !== null;

  // Reset all transient state whenever a new decision arrives.
  useEffect(() => {
    if (isOpen) {
      setAction('archive');
      setSubmitting(false);
      setError(null);
      setProjectSearch('');
      setSelectedProjectId(null);
    }
  }, [isOpen, pending?.request.id]);

  // Lazy-load the active projects the first time the picker is revealed.
  useEffect(() => {
    if (!isOpen || action !== 'move' || projects.length > 0) return;
    let cancelled = false;
    getActiveProjects()
      .then((rows) => {
        if (!cancelled) setProjects(rows);
      })
      .catch((err) => {
        console.error('[ArchiveOpenTasksDialog] getActiveProjects failed:', err);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, action, projects.length]);

  const filteredProjects = useMemo(() => {
    const query = projectSearch.trim().toLowerCase();
    // The project being archived is not a valid successor for its own tasks.
    const candidates = projects.filter((p) => p.id !== pending?.request.id);
    if (!query) return candidates;
    return candidates.filter((p) => p.name.toLowerCase().includes(query));
  }, [projects, projectSearch, pending?.request.id]);

  const canSubmit = !submitting && (action !== 'move' || selectedProjectId !== null);

  // --- Submit ---------------------------------------------------------------
  const handleConfirm = useCallback(async () => {
    if (submitting || !pending) return;
    if (action === 'move' && !selectedProjectId) {
      setError('Pick a project to move the open tasks into.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const archivedProjectId = pending.request.id;
      const archived = await resolvePendingArchive(
        action,
        action === 'move' ? (selectedProjectId ?? undefined) : undefined,
      );
      if (!archived) {
        // Race: new open tasks appeared while deciding — the store refreshed
        // the pending list; keep the dialog open on the updated state.
        setSubmitting(false);
        setError('New open tasks appeared while you were deciding — review the updated list.');
        return;
      }
      toast.success('Archived', { description: pending.displayName });
      // When the archive was initiated from the open project's own settings,
      // the project just left active PARA — navigate away + refresh.
      const projectStore = useProjectStore.getState();
      if (projectStore.currentProjectId === archivedProjectId) {
        projectStore.setCurrentProjectId(null);
      }
      void projectStore.loadAllProjects();
    } catch (err) {
      console.error('[ArchiveOpenTasksDialog] archive failed:', err);
      setError(err instanceof Error ? err.message : 'Could not archive. Try again.');
      setSubmitting(false);
    }
  }, [submitting, pending, action, selectedProjectId, resolvePendingArchive]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        if (canSubmit) void handleConfirm();
      }
    },
    [canSubmit, handleConfirm],
  );

  if (!pending) return null;

  return (
    <Dialog open={isOpen} onOpenChange={(v) => !submitting && !v && cancelPendingArchive()}>
      <DialogContent className="max-w-[520px] gap-0 p-0" onKeyDown={handleKeyDown}>
        {/* Head */}
        <DialogHeader className="px-8 pt-7 pb-4 text-left space-y-0">
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-orion-fg-faint mb-2.5">
            Archive project
          </p>
          <DialogTitle className="font-serif text-[22px] font-normal tracking-[-0.01em] leading-tight text-orion-fg">
            {pending.openTasks.length === 1
              ? '1 task is still open'
              : `${pending.openTasks.length} tasks are still open`}
          </DialogTitle>
          <DialogDescription className="text-orion-sm text-orion-fg-muted leading-relaxed pt-1">
            {pending.displayName} still has open work attached. Nothing is archived until you decide
            what happens to it.
          </DialogDescription>
        </DialogHeader>

        {/* The open tasks */}
        <div className="mx-8 mt-1 max-h-[168px] overflow-y-auto border border-orion-border bg-orion-bg-tertiary">
          {pending.openTasks.map((task) => {
            const status = normalizeTaskStatus(task.status) ?? 'todo';
            const style = STATUS_STYLES[status];
            return (
              <div
                key={task.id}
                className="flex items-center gap-3 border-b border-orion-border-muted px-4 py-2.5 last:border-b-0"
              >
                <span
                  className={cn(
                    'shrink-0 px-2 py-0.5 text-[10px] font-medium',
                    style.bg,
                    style.text,
                  )}
                >
                  {style.label}
                </span>
                <p className="min-w-0 flex-1 truncate text-sm text-orion-fg">{task.title}</p>
              </div>
            );
          })}
        </div>

        {/* Decision radio group */}
        <div className="px-8 pt-5 pb-2">
          <p
            id="open-tasks-decision-label"
            className="mb-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-orion-fg-subtle"
          >
            What happens to them
          </p>
          <div
            role="radiogroup"
            aria-labelledby="open-tasks-decision-label"
            className="flex flex-col gap-1.5"
          >
            {CHOICE_OPTIONS.map((option) => {
              const selected = action === option.value;
              return (
                <div key={option.value}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => setAction(option.value)}
                    className={cn(
                      'flex w-full items-start gap-2.5 border px-3 py-[11px] text-left',
                      'transition-colors duration-100',
                      'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orion-gold',
                      selected
                        ? 'border-orion-gold bg-orion-gold/[0.12]'
                        : 'border-orion-border bg-orion-bg-secondary hover:border-orion-fg-muted',
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        'mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-dot border-[1.5px]',
                        selected ? 'border-orion-gold' : 'border-orion-fg-muted',
                      )}
                    >
                      {selected && <span className="h-1.5 w-1.5 rounded-dot bg-orion-gold" />}
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-orion-fg">{option.name}</span>
                      <span className="block pt-0.5 text-xs leading-relaxed text-orion-fg-muted">
                        {option.desc}
                      </span>
                    </span>
                  </button>

                  {/* Inline successor-project picker */}
                  {option.value === 'move' && selected && (
                    <div className="mt-1.5 border border-orion-border bg-orion-bg-secondary">
                      <div className="flex items-center gap-2 border-b border-orion-border-muted px-3 py-2">
                        <Search className="h-3.5 w-3.5 shrink-0 text-orion-fg-subtle" />
                        <input
                          type="text"
                          value={projectSearch}
                          onChange={(e) => setProjectSearch(e.target.value)}
                          placeholder="Search projects"
                          className="w-full bg-transparent text-sm text-orion-fg outline-hidden placeholder:text-orion-fg-subtle"
                        />
                      </div>
                      <div className="max-h-[132px] overflow-y-auto">
                        {filteredProjects.length === 0 ? (
                          <p className="px-3 py-3 text-xs text-orion-fg-subtle">
                            No active projects found.
                          </p>
                        ) : (
                          filteredProjects.map((project) => {
                            const picked = selectedProjectId === project.id;
                            return (
                              <button
                                key={project.id}
                                type="button"
                                onClick={() => setSelectedProjectId(project.id)}
                                className={cn(
                                  'flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm',
                                  'transition-colors duration-100',
                                  picked
                                    ? 'bg-orion-gold/[0.12] text-orion-fg'
                                    : 'text-orion-fg-muted hover:bg-orion-gold/[0.04]',
                                )}
                              >
                                <span
                                  className={cn(
                                    'h-1.5 w-1.5 shrink-0 rounded-dot',
                                    picked ? 'bg-orion-gold' : 'bg-orion-fg-subtle',
                                  )}
                                />
                                <span className="truncate">{project.name}</span>
                              </button>
                            );
                          })
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Error + footer */}
        <div className="px-8 pb-7 pt-3">
          {error && (
            <div className="mb-3 border border-orion-error/30 bg-orion-error/10 px-3 py-2">
              <p className="text-xs text-orion-error">{error}</p>
            </div>
          )}
          <div className="flex items-center justify-end gap-2">
            <Button variant="tertiary" disabled={submitting} onClick={cancelPendingArchive}>
              Cancel
            </Button>
            <Button variant="default" disabled={!canSubmit} onClick={() => void handleConfirm()}>
              {submitting ? 'Archiving…' : 'Archive project'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
