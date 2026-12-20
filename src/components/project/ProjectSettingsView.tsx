/**
 * ProjectSettingsView — the project Settings tab (v3).
 *
 * Left jump-nav + sectioned form (General / Timeline / Organization / Behavioral
 * context / Linked resources / Automations / Defaults / Appearance / Danger zone)
 * with a sticky save-bar that appears only when there are unsaved edits. Edits are
 * staged in a local draft and committed in one batch via `onUpdate` (updateProject)
 * — nothing persists until the user hits Save (AI-WITH-YOU: explicit user seam).
 *
 * REAL (writable via updateProject): name, description, status, priority, start/
 * deadline/estimated dates, progress, area, tags, goal. Behavioral context shows
 * the live CLAUDE.md and opens it to edit. Danger zone archives (status) or
 * removes the project (typed-name confirm).
 *
 * GATE-ON-REAL-DATA: Defaults + Appearance are preview-only (the mockup itself
 * marks them "Not yet available"). Linked resources + Automations have no
 * project-scoped store yet → shown as honest pointers, not fabricated rows.
 */

'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { readTextFile } from '@tauri-apps/plugin-fs';
import { FileText, Check } from 'lucide-react';
import { cn } from '@/lib/utils';
import { DateChip } from '@/components/command-center/DateChip';
import { useCanvasStore } from '@/stores/canvasStore';
import { useArchiveStore } from '@/stores/archiveStore';
import { getCanvasModeOrFallback, getExtension } from '@/lib/canvas';
import { getAllAreas } from '@/lib/para/queries/areas';
import { getProjectDir } from '@/lib/para/project-path';
import { getHomeDir, resolveTilde, isPathServiceReady } from '@/lib/path-service';
import { revealInFinder } from '@/lib/ipc/filesystem';
import { DesignSystemSection } from '@/components/settings/DesignSystemSection';
import { Button } from '@/components/ui';
import { ProgressSlider, SegmentedControl, Toggle } from './_primitives';
import { logger } from '@/lib/logger';
import type { ParaProject } from '@/db/schema';
import type { ProjectUpdate } from '@/lib/para/queries/updateProject';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface ProjectSettingsViewProps {
  project: ParaProject;
  /** Batch persist (reuses ProjectDashboard.handleUpdate → updateProject + refresh). */
  onUpdate: (updates: ProjectUpdate) => Promise<void>;
  /** Called after the project was actually archived (navigate away + refresh). */
  onArchived?: () => void;
  /** Permanently remove the project (DB row). Caller confirms navigation away. */
  onDelete?: () => Promise<void>;
  /** Auto-computed completion % (done ÷ total) from useProjectTasks — surfaced as
   *  the "Auto" suggestion beside the manual progress slider (TASK-003). */
  computedProgress: number;
}

type ProjectStatus = NonNullable<ProjectUpdate['status']>;
type ProjectPriority = NonNullable<ProjectUpdate['priority']>;

interface Draft {
  name: string;
  description: string;
  status: ProjectStatus;
  priority: ProjectPriority;
  startDate: string;
  deadline: string;
  estimatedCompletion: string;
  progress: number;
  areaId: string | null;
  tags: string[];
  goal: string;
}

const STATUS_OPTIONS: { value: ProjectStatus; label: string }[] = [
  { value: 'active', label: 'Active' },
  { value: 'paused', label: 'Paused' },
  { value: 'completed', label: 'Completed' },
];
const PRIORITY_OPTIONS: { value: ProjectPriority; label: string }[] = [
  { value: 'high', label: 'High' },
  { value: 'medium', label: 'Medium' },
  { value: 'low', label: 'Low' },
];

const NAV_ITEMS: { id: string; label: string; danger?: boolean }[] = [
  { id: 'general', label: 'General' },
  { id: 'timeline', label: 'Timeline' },
  { id: 'organization', label: 'Organization' },
  { id: 'context', label: 'Context' },
  { id: 'resources', label: 'Resources' },
  { id: 'automations', label: 'Automations' },
  { id: 'defaults', label: 'Defaults' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'danger', label: 'Danger zone', danger: true },
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function parseTags(tags: string | null | undefined): string[] {
  if (!tags) return [];
  return tags
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
}

function draftFromProject(p: ParaProject): Draft {
  return {
    name: p.name ?? '',
    description: p.description ?? '',
    status: (p.status as ProjectStatus) ?? 'active',
    priority: (p.priority as ProjectPriority) ?? 'medium',
    startDate: p.startDate ?? '',
    deadline: p.deadline ?? '',
    estimatedCompletion: p.estimatedCompletion ?? '',
    progress: typeof p.progress === 'number' ? p.progress : 0,
    areaId: p.areaId ?? null,
    tags: parseTags(p.tags),
    goal: p.goal ?? '',
  };
}

/** Diff the draft against the saved project → only changed ProjectUpdate fields. */
function diffDraft(draft: Draft, p: ParaProject): ProjectUpdate {
  const out: ProjectUpdate = {};
  if (draft.name !== (p.name ?? '')) out.name = draft.name;
  if (draft.description !== (p.description ?? '')) out.description = draft.description || null;
  if (draft.status !== ((p.status as ProjectStatus) ?? 'active')) out.status = draft.status;
  if (draft.priority !== ((p.priority as ProjectPriority) ?? 'medium'))
    out.priority = draft.priority;
  if (draft.startDate !== (p.startDate ?? '')) out.startDate = draft.startDate || null;
  if (draft.deadline !== (p.deadline ?? '')) out.deadline = draft.deadline || null;
  if (draft.estimatedCompletion !== (p.estimatedCompletion ?? ''))
    out.estimatedCompletion = draft.estimatedCompletion || null;
  if (draft.progress !== (typeof p.progress === 'number' ? p.progress : 0))
    out.progress = draft.progress;
  if ((draft.areaId ?? null) !== (p.areaId ?? null)) out.areaId = draft.areaId;
  const tagStr = draft.tags.join(', ');
  if (tagStr !== parseTags(p.tags).join(', ')) out.tags = tagStr || null;
  if (draft.goal !== (p.goal ?? '')) out.goal = draft.goal || null;
  return out;
}

function resolveProjectDir(metaPath: string): string {
  const dir = getProjectDir(metaPath);
  if (dir.startsWith('/')) return dir;
  if (dir.startsWith('~/')) return resolveTilde(dir);
  if (isPathServiceReady()) return `${getHomeDir()}/${dir}`;
  return dir;
}

// ---------------------------------------------------------------------------
// Small field primitives
// ---------------------------------------------------------------------------

const inputCls =
  'w-full rounded-6 border border-orion-border bg-orion-bg-secondary px-3 py-2 text-orion-sm text-orion-fg outline-hidden transition-colors focus:border-orion-gold placeholder:text-orion-fg-faint';

function FieldLabel({ children, hint }: { children: React.ReactNode; hint?: string }) {
  return (
    <label className="mb-1.5 flex items-baseline gap-2 text-orion-xs font-medium text-orion-fg-muted">
      {children}
      {hint && <span className="text-orion-2xs font-normal text-orion-fg-faint">{hint}</span>}
    </label>
  );
}

function SectionHead({ title, soon, danger }: { title: string; soon?: boolean; danger?: boolean }) {
  return (
    <div className="mb-4 flex items-center gap-3">
      <span
        className={cn('text-orion-sm font-semibold', danger ? 'text-orion-error' : 'text-orion-fg')}
      >
        {title}
      </span>
      {soon && (
        <span className="rounded-pill bg-orion-bg-tertiary px-2 py-0.5 text-orion-2xs font-medium uppercase tracking-[0.06em] text-orion-fg-subtle">
          Not yet available
        </span>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function ProjectSettingsView({
  project,
  onUpdate,
  onArchived,
  onDelete,
  computedProgress,
}: ProjectSettingsViewProps) {
  const openFile = useCanvasStore((s) => s.openFile);
  const [draft, setDraft] = useState<Draft>(() => draftFromProject(project));
  const [areas, setAreas] = useState<{ id: string; name: string }[]>([]);
  const [saving, setSaving] = useState(false);
  const [activeNav, setActiveNav] = useState<string>('general');
  const [claudeMd, setClaudeMd] = useState<string | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deleting, setDeleting] = useState(false);
  // AI-WITH-YOU progress (TASK-003): Auto OFF by default — the saved manual value
  // is authoritative and never silently overwritten. Flipping Auto ON is an
  // explicit opt-in that makes the draft track the computed done÷total %.
  const [autoProgress, setAutoProgress] = useState(false);

  const dir = useMemo(() => resolveProjectDir(project.path), [project.path]);

  // Re-seed the draft whenever the saved project changes (post-save refresh).
  useEffect(() => {
    setDraft(draftFromProject(project));
  }, [project]);

  // Areas for the Organization → Area select.
  useEffect(() => {
    let cancelled = false;
    getAllAreas()
      .then((list) => {
        if (!cancelled) setAreas(list.map((a) => ({ id: a.id, name: a.name })));
      })
      .catch((e) => logger.error('[ProjectSettingsView] getAllAreas failed:', e));
    return () => {
      cancelled = true;
    };
  }, []);

  // Behavioral-context preview (live CLAUDE.md, first ~600 chars).
  useEffect(() => {
    let cancelled = false;
    readTextFile(`${dir}/CLAUDE.md`)
      .then((text) => {
        if (!cancelled) setClaudeMd(text);
      })
      .catch(() => {
        if (!cancelled) setClaudeMd(null);
      });
    return () => {
      cancelled = true;
    };
  }, [dir]);

  const patch = useCallback(<K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
  }, []);

  // When Auto is on, mirror the computed % into the draft (explicit + dirty-gated
  // — persists only on Save). Auto off leaves the user's manual value untouched.
  useEffect(() => {
    if (autoProgress) patch('progress', computedProgress);
  }, [autoProgress, computedProgress, patch]);

  const changes = useMemo(() => diffDraft(draft, project), [draft, project]);
  const dirty = Object.keys(changes).length > 0;

  const handleSave = useCallback(async () => {
    if (!dirty || saving) return;
    setSaving(true);
    try {
      await onUpdate(changes);
    } catch (e) {
      logger.error('[ProjectSettingsView] save failed:', e);
    } finally {
      setSaving(false);
    }
  }, [dirty, saving, onUpdate, changes]);

  const handleDiscard = useCallback(() => setDraft(draftFromProject(project)), [project]);

  const handleEditContext = useCallback(() => {
    const path = `${dir}/CLAUDE.md`;
    const mode = getCanvasModeOrFallback(getExtension('CLAUDE.md'));
    if (mode) openFile(path, mode);
    else
      void revealInFinder(path).catch((e) =>
        logger.error('[ProjectSettingsView] open CLAUDE.md failed:', e),
      );
  }, [dir, openFile]);

  const handleArchive = useCallback(async () => {
    // The REAL archive cornerstone (F-005): moves the directory into
    // Archive/<Category>/<YYYY-MM>/, flips the DB row, and decides task fate
    // (open-tasks seam). The old `onUpdate({status:'archived'})` status-only
    // flip left a half-archived project whose open tasks stayed live.
    try {
      // sourcePath MUST be the project DIRECTORY — legacy rows carry the
      // absolute _meta.yaml path, so strip it via getProjectDir (mirrors
      // ProjectsSection's archive wiring).
      const archived = await useArchiveStore
        .getState()
        .archiveItem(project.id, 'project', getProjectDir(project.path), project.name);
      if (archived) {
        onArchived?.();
      }
      // `false` → open tasks block the archive; the global
      // ArchiveOpenTasksDialog takes over (it owns post-resolve navigation).
    } catch (e) {
      logger.error('[ProjectSettingsView] archive failed:', e);
    }
  }, [project.id, project.path, project.name, onArchived]);

  const handleDelete = useCallback(async () => {
    if (!onDelete || deleteConfirm.trim() !== project.name) return;
    setDeleting(true);
    try {
      await onDelete();
    } catch (e) {
      logger.error('[ProjectSettingsView] delete failed:', e);
      setDeleting(false);
    }
  }, [onDelete, deleteConfirm, project.name]);

  const addTag = useCallback((raw: string) => {
    const t = raw.replace(/^#/, '').trim();
    if (!t) return;
    setDraft((d) => (d.tags.includes(t) ? d : { ...d, tags: [...d.tags, t] }));
  }, []);

  return (
    <div className="relative">
      <div
        className="grid items-start gap-10"
        style={{ gridTemplateColumns: '150px minmax(0, 1fr)' }}
      >
        {/* Jump nav */}
        <aside className="sticky top-4 flex flex-col gap-0.5 max-[900px]:hidden">
          {NAV_ITEMS.map((n) => (
            <a
              key={n.id}
              href={`#set-${n.id}`}
              onClick={() => setActiveNav(n.id)}
              className={cn(
                'rounded-5 px-2.5 py-1.5 text-orion-sm transition-colors',
                activeNav === n.id
                  ? 'bg-orion-gold/[0.08] text-orion-gold'
                  : n.danger
                    ? 'text-orion-error/70 hover:text-orion-error'
                    : 'text-orion-fg-subtle hover:text-orion-fg-muted',
              )}
            >
              {n.label}
            </a>
          ))}
        </aside>

        {/* Body */}
        <div className="min-w-0 pb-24">
          {/* GENERAL */}
          <section id="set-general" className="mb-10 scroll-mt-4">
            <SectionHead title="General" />
            <div className="flex flex-col gap-5">
              <div>
                <FieldLabel>Project name</FieldLabel>
                <input
                  className={inputCls}
                  value={draft.name}
                  onChange={(e) => patch('name', e.target.value)}
                />
              </div>
              <div>
                <FieldLabel>Description</FieldLabel>
                <textarea
                  className={cn(inputCls, 'min-h-[72px] resize-y leading-relaxed')}
                  value={draft.description}
                  onChange={(e) => patch('description', e.target.value)}
                />
              </div>
              <div className="flex flex-wrap gap-x-10 gap-y-5">
                <div>
                  <FieldLabel>Status</FieldLabel>
                  <SegmentedControl
                    options={STATUS_OPTIONS}
                    value={draft.status}
                    onChange={(v) => patch('status', v)}
                    goldActive
                  />
                </div>
                <div>
                  <FieldLabel>Priority</FieldLabel>
                  <SegmentedControl
                    options={PRIORITY_OPTIONS}
                    value={draft.priority}
                    onChange={(v) => patch('priority', v)}
                    goldActive
                  />
                </div>
              </div>
            </div>
          </section>

          {/* TIMELINE */}
          <section id="set-timeline" className="mb-10 scroll-mt-4">
            <SectionHead title="Timeline" />
            <div className="flex flex-wrap gap-x-10 gap-y-5">
              <div>
                <FieldLabel>Start date</FieldLabel>
                <DateChip value={draft.startDate} onChange={(v) => patch('startDate', v || '')} />
              </div>
              <div>
                <FieldLabel>Deadline</FieldLabel>
                <DateChip value={draft.deadline} onChange={(v) => patch('deadline', v || '')} />
              </div>
              <div>
                <FieldLabel hint="optional">Estimated completion</FieldLabel>
                <DateChip
                  value={draft.estimatedCompletion}
                  onChange={(v) => patch('estimatedCompletion', v || '')}
                />
              </div>
              <div className="min-w-[240px] flex-1">
                <div className="flex items-center justify-between gap-3">
                  <FieldLabel>Progress · {draft.progress}%</FieldLabel>
                  <label className="flex items-center gap-1.5 text-orion-2xs uppercase tracking-wider text-orion-fg-subtle">
                    Auto
                    <Toggle
                      checked={autoProgress}
                      onChange={setAutoProgress}
                      aria-label="Auto-compute progress from done tasks"
                    />
                  </label>
                </div>
                <ProgressSlider
                  value={draft.progress}
                  onChange={(v) => patch('progress', v)}
                  disabled={autoProgress}
                  aria-label="Project progress"
                  className="mt-1"
                />
                <span className="mt-1.5 block text-orion-2xs text-orion-fg-faint">
                  {autoProgress
                    ? `Auto tracks done ÷ total (${computedProgress}%). Switch off to set it yourself.`
                    : `Set it yourself, or switch Auto on to track done ÷ total (${computedProgress}%).`}
                </span>
              </div>
            </div>
          </section>

          {/* ORGANIZATION */}
          <section id="set-organization" className="mb-10 scroll-mt-4">
            <SectionHead title="Organization" />
            <div className="flex flex-col gap-5">
              <div className="flex flex-wrap gap-x-10 gap-y-5">
                <div className="min-w-[220px]">
                  <FieldLabel>Area</FieldLabel>
                  <select
                    className={inputCls}
                    value={draft.areaId ?? ''}
                    onChange={(e) => patch('areaId', e.target.value || null)}
                  >
                    <option value="">— No area —</option>
                    {areas.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                  <span className="mt-1 block text-orion-2xs text-orion-fg-faint">
                    Group this project under a PARA Area.
                  </span>
                </div>
                <div className="min-w-[220px]">
                  <FieldLabel>Owner</FieldLabel>
                  <input
                    className={cn(inputCls, 'cursor-default opacity-70')}
                    value={project.owner || 'You'}
                    readOnly
                  />
                </div>
              </div>
              <div>
                <FieldLabel>Tags</FieldLabel>
                <TagEditor
                  tags={draft.tags}
                  onAdd={addTag}
                  onRemove={(t) =>
                    patch(
                      'tags',
                      draft.tags.filter((x) => x !== t),
                    )
                  }
                />
              </div>
              <div>
                <FieldLabel hint="seeds the project's CLAUDE.md">Goal</FieldLabel>
                <input
                  className={inputCls}
                  value={draft.goal}
                  onChange={(e) => patch('goal', e.target.value)}
                />
              </div>
            </div>
          </section>

          {/* CONTEXT */}
          <section id="set-context" className="mb-10 scroll-mt-4">
            <SectionHead title="Behavioral context" />
            <p className="mb-4 max-w-[640px] text-orion-xs-lg leading-relaxed text-orion-fg-subtle">
              Orion reads this file at the start of every session in this project — it&apos;s how
              the assistant stays on-voice and remembers what matters here.
            </p>
            <div className="rounded-10 border border-orion-border bg-orion-bg-secondary">
              <div className="flex items-center gap-3 px-4 py-3">
                <span className="inline-flex items-center gap-1.5 text-orion-sm font-medium text-orion-fg">
                  <FileText className="h-3.5 w-3.5 text-orion-fg-muted" strokeWidth={1.8} />
                  CLAUDE.md
                </span>
                {claudeMd != null && (
                  <span className="inline-flex items-center gap-1 text-orion-2xs text-orion-success">
                    <Check className="h-2.5 w-2.5" strokeWidth={3} />
                    Auto-loaded
                  </span>
                )}
                <span className="flex-1" />
                <Button variant="tertiary" size="sm" onClick={handleEditContext}>
                  Edit
                </Button>
              </div>
              <div className="px-4 pb-4">
                {claudeMd ? (
                  <pre className="max-h-[180px] overflow-hidden whitespace-pre-wrap font-sans text-orion-xs-lg leading-relaxed text-orion-fg-muted">
                    {claudeMd.slice(0, 600)}
                    {claudeMd.length > 600 ? '…' : ''}
                  </pre>
                ) : (
                  <p className="text-orion-xs-lg text-orion-fg-subtle">
                    No CLAUDE.md yet — add one to give Orion standing context for this project.
                  </p>
                )}
              </div>
            </div>
          </section>

          {/* RESOURCES (gated — no project-scoped resource store yet) */}
          <section id="set-resources" className="mb-10 scroll-mt-4">
            <SectionHead title="Linked resources" />
            <p className="max-w-[640px] text-orion-xs-lg leading-relaxed text-orion-fg-subtle">
              References Orion can reach from this project. Link docs, contacts, and notes from the{' '}
              <span className="text-orion-fg-muted">Library</span> — per-project linking lands with
              the resources layer.
            </p>
          </section>

          {/* AUTOMATIONS (gated — manage in global Automations) */}
          <section id="set-automations" className="mb-10 scroll-mt-4">
            <SectionHead title="Automations" />
            <p className="max-w-[640px] text-orion-xs-lg leading-relaxed text-orion-fg-subtle">
              Scheduled jobs that run with this project&apos;s context. Manage them in{' '}
              <span className="text-orion-fg-muted">Settings → Automations</span> — project-scoped
              scheduling surfaces here next.
            </p>
          </section>

          {/* DEFAULTS (preview) */}
          <section id="set-defaults" className="mb-10 scroll-mt-4">
            <SectionHead title="Defaults" />
            <div className="mb-8">
              <FieldLabel hint="Overrides your house style for this project only.">
                Design system
              </FieldLabel>
              <DesignSystemSection projectDir={dir} />
            </div>
            <p className="mb-4 max-w-[640px] text-orion-xs-lg leading-relaxed text-orion-fg-subtle">
              Per-project model + effort defaults are coming.
            </p>
            <div className="pointer-events-none flex flex-wrap gap-x-10 gap-y-5 opacity-50">
              <div>
                <FieldLabel>Default model</FieldLabel>
                <SegmentedControl
                  options={[{ value: 'global', label: 'Use global' }]}
                  value="global"
                  onChange={() => {}}
                  disabled
                />
              </div>
              <div>
                <FieldLabel>Default effort</FieldLabel>
                <SegmentedControl
                  options={[
                    { value: 'low', label: 'Low' },
                    { value: 'medium', label: 'Medium' },
                    { value: 'high', label: 'High' },
                  ]}
                  value="high"
                  onChange={() => {}}
                  disabled
                />
              </div>
            </div>
          </section>

          {/* APPEARANCE (preview) */}
          <section id="set-appearance" className="mb-10 scroll-mt-4">
            <SectionHead title="Appearance" soon />
            <p className="max-w-[640px] text-orion-xs-lg leading-relaxed text-orion-fg-subtle">
              A project color and icon to tell projects apart at a glance. Coming soon.
            </p>
          </section>

          {/* DANGER ZONE */}
          <section id="set-danger" className="mb-2 scroll-mt-4">
            <SectionHead title="Danger zone" danger />
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-6 rounded-10 border border-orion-border bg-orion-bg-secondary px-4 py-3.5">
                <div className="min-w-0">
                  <div className="text-orion-sm font-medium text-orion-fg">Archive project</div>
                  <div className="mt-0.5 text-orion-xs-lg text-orion-fg-subtle">
                    Move to Archive. Sessions, tasks, and files are preserved and read-only —
                    restore anytime.
                  </div>
                </div>
                <Button variant="secondary" size="sm" onClick={handleArchive} className="shrink-0">
                  Archive project
                </Button>
              </div>
              <div className="rounded-10 border border-orion-error/30 bg-orion-error/[0.04] px-4 py-3.5">
                <div className="flex items-center justify-between gap-6">
                  <div className="min-w-0">
                    <div className="text-orion-sm font-medium text-orion-fg">Delete project</div>
                    <div className="mt-0.5 text-orion-xs-lg text-orion-fg-subtle">
                      Permanently remove this project. This cannot be undone.
                    </div>
                  </div>
                </div>
                {onDelete && (
                  <div className="mt-3 flex items-center gap-2.5">
                    <input
                      className={cn(inputCls, 'max-w-[280px]')}
                      placeholder={`Type "${project.name}" to confirm`}
                      value={deleteConfirm}
                      onChange={(e) => setDeleteConfirm(e.target.value)}
                    />
                    <Button
                      variant="destructive"
                      size="sm"
                      className="shrink-0"
                      disabled={deleteConfirm.trim() !== project.name || deleting}
                      onClick={handleDelete}
                    >
                      {deleting ? 'Deleting…' : 'Delete project'}
                    </Button>
                  </div>
                )}
              </div>
            </div>
          </section>
        </div>
      </div>

      {/* Sticky save-bar (only when dirty) */}
      {dirty && (
        <div className="sticky bottom-0 z-10 -mx-2 mt-4 flex items-center gap-3 bg-orion-surface/95 px-4 py-3 shadow-[0_-8px_24px_rgba(0,0,0,0.18)] backdrop-blur-sm">
          <span className="inline-flex items-center gap-2 text-orion-sm text-orion-fg-muted">
            <span className="rounded-dot h-1.5 w-1.5 bg-orion-gold" />
            You have unsaved changes
          </span>
          <span className="flex-1" />
          <Button variant="tertiary" size="sm" onClick={handleDiscard} disabled={saving}>
            Discard
          </Button>
          <Button variant="default" size="sm" onClick={handleSave} disabled={saving}>
            {saving ? 'Saving…' : 'Save changes'}
          </Button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tag editor
// ---------------------------------------------------------------------------

function TagEditor({
  tags,
  onAdd,
  onRemove,
}: {
  tags: string[];
  onAdd: (raw: string) => void;
  onRemove: (tag: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (adding) inputRef.current?.focus();
  }, [adding]);

  const commit = () => {
    onAdd(value);
    setValue('');
    setAdding(false);
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      {tags.map((t) => (
        <span
          key={t}
          className="rounded-pill inline-flex items-center gap-1.5 bg-orion-bg-tertiary px-2.5 py-1 text-orion-xs text-orion-fg-muted"
        >
          #{t}
          <button
            type="button"
            onClick={() => onRemove(t)}
            className="text-orion-fg-faint transition-colors hover:text-orion-error"
            aria-label={`Remove ${t}`}
          >
            ×
          </button>
        </span>
      ))}
      {adding ? (
        <input
          ref={inputRef}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commit();
            } else if (e.key === 'Escape') {
              setValue('');
              setAdding(false);
            }
          }}
          placeholder="tag"
          className="rounded-pill w-[100px] border border-orion-border bg-orion-bg-secondary px-2.5 py-1 text-orion-xs text-orion-fg outline-hidden focus:border-orion-gold"
        />
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="rounded-pill border border-dashed border-orion-border px-2.5 py-1 text-orion-xs text-orion-fg-subtle transition-colors hover:border-orion-border-strong hover:text-orion-fg-muted"
        >
          + tag
        </button>
      )}
    </div>
  );
}
