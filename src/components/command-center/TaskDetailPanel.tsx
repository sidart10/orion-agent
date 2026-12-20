/**
 * TaskDetailPanel — Right overlay panel for viewing/editing task details.
 *
 * Overlays the kanban board when a task card is clicked (absolute positioned).
 * Editable: title (click-to-edit), status, priority, project, due date,
 *           assignee, estimate, description/notes.
 * Shows progress bar (derived from subtask checkboxes in notes),
 * activity timeline, and action buttons (execute/view/archive).
 *
 * Plan: MC-C (task detail)
 */

'use client'

import { useState, useCallback, useMemo, useRef, useEffect } from 'react'
import { X, ChevronDown, Play, ArrowRight, Trash2 } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { invoke } from '@tauri-apps/api/core'
import { updateTask } from '@/lib/ipc/task-commands'
import { useTaskExecution } from '@/hooks/useTaskExecution'
import { useTaskActivity } from '@/hooks/useTaskActivity'
import { useAgents } from '@/hooks/useAgents'
import { isPickableVisibility } from '@/lib/agents/visibility'
import { buildAssigneeMenuItems, ORION_ASSIGNEE_ID, type AssigneeChoice } from '@/lib/para/assignee-menu'
import { useSessionStore, type Session } from '@/stores/sessionStore'
import { useLayoutStore } from '@/stores/layoutStore'
import { DropdownMenu } from '@/components/ui/dropdown-menu'
import { StatusDot, ProgressFill } from '@/components/project/_primitives'
import { cn } from '@/lib/utils'
import { BreathingDots } from '@/components/session/BreathingDots'
import { deriveActivityMilestones } from './activity-monitor-utils'
import { DateChip } from './DateChip'
import { toast } from 'sonner'
import { TASK_STATUSES, STATUS_STYLES, PRIORITY_LABELS, PRIORITY_COLORS } from '@/lib/para/task-constants'
import type { ActiveTaskWithProject } from '@/lib/para/queries/tasks'
import type { ParaProject } from '@/db/schema'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Creates a tiny dot icon component for use in DropdownMenuItem.icon */
function makeDot(colorClass: string) {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  return function Dot({ className }: { className?: string }) {
    return <span className={`w-2 h-2 rounded-dot ${colorClass}`} />
  }
}

const STATUS_OPTIONS = TASK_STATUSES.map((s) => ({
  value: s,
  label: STATUS_STYLES[s].label,
  dotColor: STATUS_STYLES[s].dot,
  DotIcon: makeDot(STATUS_STYLES[s].dot),
}))

const PRIORITY_OPTIONS = Object.entries(PRIORITY_LABELS).map(([key, label]) => {
  const n = Number(key)
  const color = `bg-${PRIORITY_COLORS[n]}`
  return {
    value: n,
    label,
    dotColor: color,
    DotIcon: makeDot(color),
  }
})

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Derive progress from checkbox patterns in notes: - [x] / - [ ] */
function deriveProgress(notes: string | null): { completed: number; total: number } | null {
  if (!notes) return null
  const checkboxes = notes.match(/- \[(x| )\]/g)
  if (!checkboxes || checkboxes.length === 0) return null
  const completed = checkboxes.filter((c) => c === '- [x]').length
  return { completed, total: checkboxes.length }
}


// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface TaskDetailPanelProps {
  task: ActiveTaskWithProject
  projects: ParaProject[]
  onClose: () => void
}


// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function TaskDetailPanel({ task, projects, onClose }: TaskDetailPanelProps) {
  const { executeTask, executingTaskIds } = useTaskExecution()
  const isExecuting = executingTaskIds.has(task.id)
  const { items: activityItems, isLoading: activityLoading } = useTaskActivity(
    task.sessionId ?? null,
    isExecuting
  )
  const milestones = useMemo(
    () => deriveActivityMilestones(activityItems),
    [activityItems]
  )

  // ── Title editing ──────────────────────────────────────────────────────
  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState(task.title)

  // ── Description ────────────────────────────────────────────────────────
  const [notesDraft, setNotesDraft] = useState(task.notes ?? '')
  const notesRef = useRef<HTMLTextAreaElement>(null)

  // Sync draft when task changes (e.g. selecting a different task)
  useEffect(() => {
    setNotesDraft(task.notes ?? '')
  }, [task.id, task.notes])

  // ── Handlers ───────────────────────────────────────────────────────────

  const handleChange = useCallback(
    async (field: string, value: unknown) => {
      try {
        await updateTask(task.id, { [field]: value })
      } catch (err) {
        toast.error(`Failed to update ${field}`)
        console.error('[TaskDetailPanel] updateTask failed:', field, value, err)
      }
    },
    [task.id]
  )

  const handleAssign = useCallback(
    async (choice: AssigneeChoice) => {
      try {
        await updateTask(task.id, {
          assigneeType: choice.type,
          assigneeId: choice.id,
          assignee: choice.name,
        })
        // Assigning to Orion IS the hand-off ("hands it off now") — same
        // execution path as the panel's Execute button.
        if (choice.id === ORION_ASSIGNEE_ID && task.status !== 'done') executeTask(task)
      } catch (err) {
        toast.error('Failed to update assignee')
        console.error('[TaskDetailPanel] assignee update failed:', choice, err)
      }
    },
    [task, executeTask]
  )

  const handleViewSession = useCallback(async () => {
    if (!task.sessionId) return
    try {
      const session = await invoke<Session>('load_session', { sessionId: task.sessionId })
      useSessionStore.getState().setActiveSession(session)
      useLayoutStore.getState().setViewMode('chat')
    } catch {
      toast.error('Could not load session')
    }
  }, [task.sessionId])

  const handleArchive = useCallback(async () => {
    await updateTask(task.id, { isArchived: 1 })
    toast.success('Task archived')
    onClose()
  }, [task.id, onClose])

  // ── Derived state ──────────────────────────────────────────────────────

  const progress = useMemo(() => deriveProgress(task.notes), [task.notes])

  const statusOption = STATUS_OPTIONS.find((o) => o.value === task.status) ?? STATUS_OPTIONS[0]
  const priorityOption = PRIORITY_OPTIONS.find((o) => o.value === task.priority) ?? PRIORITY_OPTIONS[2]

  // Real agents — chat-pickable only (the curated 'both' allowlist). useAgents
  // shares a 5s module cache, so this is cheap even alongside the board's call.
  const { agents } = useAgents()
  const pickableAgents = useMemo(
    () => agents.filter((a) => isPickableVisibility(a.visibility)).map((a) => ({ id: a.id, name: a.name })),
    [agents]
  )
  const assigneeItems = useMemo(
    () => buildAssigneeMenuItems(pickableAgents, handleAssign),
    [pickableAgents, handleAssign]
  )
  // Current label: agent name (resolved by id, with legacy text fallback) /
  // "Me" / raw legacy assignee text / "Unassigned".
  const assigneeLabel =
    task.assigneeType === 'agent'
      ? pickableAgents.find((a) => a.id === task.assigneeId)?.name ?? task.assignee ?? 'Agent'
      : task.assigneeType === 'user'
        ? 'Me'
        : task.assignee
          ? task.assignee
          : 'Unassigned'


  // ── Render ─────────────────────────────────────────────────────────────

  return (
    <aside
      data-testid="task-detail-panel"
      className="absolute right-0 top-0 bottom-0 z-10 flex flex-col overflow-hidden bg-orion-surface border-l border-orion-border w-[380px] shadow-[-8px_0_24px_rgba(0,0,0,0.25)]"
    >
      {/* ── Header ─────────────────────────────────────────────────── */}
      <div className="flex items-start gap-3 px-5 pt-5 pb-4">
        <div className="flex-1 min-w-0">
          <TitleEditor
            title={task.title}
            editing={editingTitle}
            draft={titleDraft}
            onStartEdit={() => { setTitleDraft(task.title); setEditingTitle(true) }}
            onChange={setTitleDraft}
            onCommit={() => {
              if (titleDraft.trim() && titleDraft !== task.title) {
                handleChange('title', titleDraft.trim())
              }
              setEditingTitle(false)
            }}
          />
        </div>
        <button
          onClick={onClose}
          className="text-orion-fg-subtle hover:text-orion-fg transition-colors p-1 -mr-1 -mt-1"
          aria-label="Close detail panel"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* ── Scrollable body ────────────────────────────────────────── */}
      <div className="flex-1 overflow-y-auto custom-scrollbar px-5 py-1 space-y-5">

        {/* ── Property grid ──────────────────────────────────────── */}
        <div className="space-y-0">
          {/* Status */}
          <PropertyRow label="Status">
            <DropdownMenu
              trigger={
                <button className="text-xs text-orion-fg flex items-center gap-1.5 cursor-pointer">
                  <StatusDot variant={task.status} size={8} />
                  {statusOption.label}
                  <ChevronDown className="w-3 h-3 text-orion-fg-muted" />
                </button>
              }
              items={STATUS_OPTIONS.map((opt) => ({
                label: opt.label,
                icon: opt.DotIcon,
                onClick: () => handleChange('status', opt.value),
              }))}
              align="right"
            />
          </PropertyRow>

          {/* Priority */}
          <PropertyRow label="Priority">
            <DropdownMenu
              trigger={
                <button className="text-xs text-orion-fg flex items-center gap-1.5 cursor-pointer">
                  <span className={`w-2 h-2 rounded-dot ${priorityOption.dotColor}`} />
                  {priorityOption.label}
                  <ChevronDown className="w-3 h-3 text-orion-fg-muted" />
                </button>
              }
              items={PRIORITY_OPTIONS.map((opt) => ({
                label: opt.label,
                icon: opt.DotIcon,
                onClick: () => handleChange('priority', opt.value),
              }))}
              align="right"
            />
          </PropertyRow>

          {/* Project */}
          <PropertyRow label="Project">
            <DropdownMenu
              trigger={
                <button className="text-xs text-orion-fg flex items-center gap-1 cursor-pointer">
                  {task.projectName ?? 'None'}
                  <ChevronDown className="w-3 h-3 text-orion-fg-muted" />
                </button>
              }
              items={[
                { label: 'None', onClick: () => handleChange('projectId', null) },
                ...projects.map((p) => ({
                  label: p.name,
                  onClick: () => handleChange('projectId', p.id),
                })),
              ]}
              align="right"
            />
          </PropertyRow>

          {/* Due date */}
          <PropertyRow label="Due">
            <DateChip
              value={task.dueDate ?? ''}
              onChange={(v) => handleChange('dueDate', v || null)}
              align="right"
            />
          </PropertyRow>

          {/* Assignee */}
          <PropertyRow label="Assignee">
            <DropdownMenu
              trigger={
                <button className="text-xs text-orion-fg flex items-center gap-1 cursor-pointer">
                  {assigneeLabel}
                  <ChevronDown className="w-3 h-3 text-orion-fg-muted" />
                </button>
              }
              items={assigneeItems}
              align="right"
            />
          </PropertyRow>

          {/* Estimate */}
          <PropertyRow label="Estimate">
            <DropdownMenu
              trigger={
                <button className="text-xs text-orion-fg flex items-center gap-1 cursor-pointer">
                  {task.estimateMinutes
                    ? task.estimateMinutes >= 60
                      ? `${Math.floor(task.estimateMinutes / 60)}h${task.estimateMinutes % 60 ? ` ${task.estimateMinutes % 60}m` : ''}`
                      : `${task.estimateMinutes}m`
                    : 'None'}
                  <ChevronDown className="w-3 h-3 text-orion-fg-muted" />
                </button>
              }
              items={[
                { label: 'None', onClick: () => handleChange('estimateMinutes', null) },
                { label: '15m', onClick: () => handleChange('estimateMinutes', 15) },
                { label: '30m', onClick: () => handleChange('estimateMinutes', 30) },
                { label: '1h', onClick: () => handleChange('estimateMinutes', 60) },
                { label: '2h', onClick: () => handleChange('estimateMinutes', 120) },
                { label: '4h', onClick: () => handleChange('estimateMinutes', 240) },
                { label: '1 day', onClick: () => handleChange('estimateMinutes', 480) },
              ]}
              align="right"
            />
          </PropertyRow>
        </div>

        {/* ── Progress bar ───────────────────────────────────────── */}
        {progress && progress.total > 0 && (() => {
          const pct = Math.round((progress.completed / progress.total) * 100)
          return (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-2xs text-orion-fg-muted uppercase tracking-wider">Progress</span>
                <span className="text-xs font-medium text-orion-gold">
                  {pct}%
                </span>
              </div>
              <ProgressFill value={pct} height={4} />
              <span className="text-2xs text-orion-fg-subtle">
                {progress.completed}/{progress.total} subtasks
              </span>
            </div>
          )
        })()}

        {/* ── Description / Notes ────────────────────────────────── */}
        <div>
          <span className="text-xs text-orion-fg-muted uppercase tracking-wider block mb-2">Description</span>
          <DescriptionEditor
            notes={task.notes}
            draft={notesDraft}
            textareaRef={notesRef}
            onChange={setNotesDraft}
            onBlur={() => {
              if (notesDraft !== (task.notes ?? '')) {
                handleChange('notes', notesDraft || null)
              }
            }}
          />
        </div>

        {/* ── Subtasks checklist ──────────────────────────────────── */}
        {progress && progress.total > 0 && task.notes && (
          <SubtaskChecklist notes={task.notes} taskId={task.id} />
        )}

        {/* ── Activity Monitor (SDK execution) ──────────────────── */}
        {task.sessionId && (
          <div className="pt-1">
            <div className="mb-3">
              <span className="text-xs uppercase tracking-wider font-semibold text-orion-fg-muted">
                Activity Monitor
              </span>
            </div>
            {activityLoading ? (
              <p className="text-[11px] text-orion-fg-subtle">Loading...</p>
            ) : milestones.toolCount > 0 || milestones.subagents.length > 0 ? (
              <div className="space-y-1.5 text-[11px]">
                {/* Subagent milestones */}
                {milestones.subagents.map((sa, i) => (
                  <div key={i} className="flex items-start gap-2">
                    <span className={cn(
                      'w-1.5 h-1.5 rounded-dot shrink-0 mt-1',
                      sa.status === 'running' ? 'bg-orion-gold animate-pulse' :
                      sa.status === 'error' ? 'bg-orion-error' :
                      'bg-orion-success'
                    )} />
                    <span className="text-orion-fg-muted flex-1">
                      {sa.status === 'running'
                        ? `Agent running: ${sa.description}`
                        : sa.status === 'error'
                        ? `Agent failed: ${sa.description}`
                        : `Agent completed: ${sa.description}`}
                    </span>
                    {sa.durationMs != null && (
                      <span className="text-orion-fg-subtle shrink-0">
                        {sa.durationMs < 1000 ? `${sa.durationMs}ms` : `${(sa.durationMs / 1000).toFixed(1)}s`}
                      </span>
                    )}
                  </div>
                ))}

                {/* Tool summary line */}
                {milestones.toolSummary && milestones.toolSummary !== 'Processing...' && (
                  <div className="flex items-start gap-2">
                    <span className="w-1.5 h-1.5 rounded-dot shrink-0 bg-orion-fg-muted/50 mt-1" />
                    <span className="text-orion-fg-muted">{milestones.toolSummary}</span>
                  </div>
                )}

                {/* Duration + status footer */}
                <div className="flex items-center gap-2 pt-1 text-orion-fg-subtle">
                  {milestones.isActive ? (
                    <span className="text-orion-gold">In progress...</span>
                  ) : milestones.hasErrors ? (
                    <span className="text-orion-error">Completed with errors</span>
                  ) : (
                    <span className="text-orion-success">Completed</span>
                  )}
                  {milestones.totalDurationMs != null && (
                    <span className="ml-auto">
                      {milestones.totalDurationMs < 1000
                        ? `${milestones.totalDurationMs}ms`
                        : milestones.totalDurationMs < 60000
                        ? `${(milestones.totalDurationMs / 1000).toFixed(1)}s`
                        : `${Math.floor(milestones.totalDurationMs / 60000)}m ${Math.floor((milestones.totalDurationMs % 60000) / 1000)}s`}
                    </span>
                  )}
                </div>
              </div>
            ) : (
              <p className="text-[11px] text-orion-fg-subtle">No activity recorded</p>
            )}
          </div>
        )}

        {/* ── Previous Sessions ─────────────────────────────────── */}
        {task.sessionId && (
          <div>
            <div className="mb-3">
              <span className="text-xs uppercase tracking-wider font-semibold text-orion-fg-muted">
                Sessions
              </span>
            </div>
            <button
              onClick={handleViewSession}
              className="flex items-center gap-2 w-full text-left py-1.5 text-[11px] text-orion-fg-muted hover:text-orion-fg transition-colors"
            >
              {isExecuting ? (
                <BreathingDots />
              ) : (
                <span className="w-1.5 h-1.5 rounded-dot shrink-0 bg-orion-success" />
              )}
              <span className="flex-1 truncate">Latest session</span>
              <ArrowRight className="w-3 h-3 text-orion-fg-subtle" />
            </button>
          </div>
        )}
      </div>

      {/* ── Action buttons (pinned to bottom) ──────────────────────── */}
      <div className="px-5 pt-4 pb-3">
        {isExecuting ? (
          <div className="flex items-center gap-2 text-sm text-orion-gold">
            <span className="w-2 h-2 rounded-dot bg-orion-gold animate-pulse" />
            Executing...
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <button
              onClick={() => executeTask(task)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-5 text-xs font-medium text-orion-gold border border-orion-gold/30 hover:bg-orion-gold/10 transition-colors"
            >
              <Play className="w-3 h-3" />
              Execute
            </button>
            <button
              onClick={handleArchive}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-5 text-xs font-medium text-orion-error/70 border border-orion-error/20 hover:bg-orion-error/10 hover:text-orion-error transition-colors ml-auto"
            >
              <Trash2 className="w-3 h-3" />
              Archive
            </button>
          </div>
        )}
      </div>
    </aside>
  )
}

// ---------------------------------------------------------------------------
// TitleEditor — auto-sizing textarea that matches the h2 exactly
// ---------------------------------------------------------------------------

function TitleEditor({
  title, editing, draft, onStartEdit, onChange, onCommit,
}: {
  title: string
  editing: boolean
  draft: string
  onStartEdit: () => void
  onChange: (v: string) => void
  onCommit: () => void
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  // Auto-resize textarea to match content height (no fixed rows)
  useEffect(() => {
    const el = textareaRef.current
    if (!el || !editing) return
    el.style.height = '0'
    el.style.height = `${el.scrollHeight}px`
  }, [editing, draft])

  // Focus + select all on mount
  useEffect(() => {
    if (editing && textareaRef.current) {
      textareaRef.current.focus()
      textareaRef.current.setSelectionRange(0, textareaRef.current.value.length)
    }
  }, [editing])

  if (!editing) {
    return (
      <h2
        className="font-serif text-lg text-orion-fg cursor-text leading-snug"
        onClick={onStartEdit}
      >
        {title}
      </h2>
    )
  }

  return (
    <textarea
      ref={textareaRef}
      value={draft}
      onChange={(e) => onChange(e.target.value)}
      onBlur={onCommit}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault()
          e.currentTarget.blur()
        }
      }}
      className="font-serif text-lg w-full bg-transparent text-orion-fg outline-none border-b border-orion-gold leading-snug resize-none overflow-hidden"
    />
  )
}

// ---------------------------------------------------------------------------
// PropertyRow — label + value row in the property grid
// ---------------------------------------------------------------------------

function PropertyRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between py-2">
      <span className="text-xs text-orion-fg-muted uppercase tracking-wider">{label}</span>
      {children}
    </div>
  )
}

// ---------------------------------------------------------------------------
// SubtaskChecklist — toggleable checkboxes parsed from notes
// ---------------------------------------------------------------------------

function SubtaskChecklist({ notes, taskId }: { notes: string; taskId: string }) {
  const lines = notes.split('\n')
  const checkboxLines = lines
    .map((line, idx) => {
      const match = line.match(/^(\s*)-\s\[(x| )\]\s*(.*)$/)
      if (!match) return null
      return { idx, indent: match[1], checked: match[2] === 'x', text: match[3] }
    })
    .filter(Boolean) as { idx: number; indent: string; checked: boolean; text: string }[]

  if (checkboxLines.length === 0) return null

  const toggleCheckbox = async (lineIdx: number, newChecked: boolean) => {
    const updatedLines = [...lines]
    const line = updatedLines[lineIdx]
    updatedLines[lineIdx] = newChecked
      ? line.replace('- [ ]', '- [x]')
      : line.replace('- [x]', '- [ ]')
    await updateTask(taskId, { notes: updatedLines.join('\n') })
  }

  return (
    <div>
      <span className="text-xs text-orion-fg-muted uppercase tracking-wider block mb-2">
        Subtasks
      </span>
      <div className="space-y-1">
        {checkboxLines.map((item) => (
          <label
            key={item.idx}
            className="flex items-start gap-2 cursor-pointer group"
          >
            <input
              type="checkbox"
              checked={item.checked}
              onChange={(e) => toggleCheckbox(item.idx, e.target.checked)}
              className="mt-0.5 accent-orion-gold"
            />
            <span
              className={`text-sm ${
                item.checked
                  ? 'line-through text-orion-fg-subtle'
                  : 'text-orion-fg'
              }`}
            >
              {item.text}
            </span>
          </label>
        ))}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// DescriptionEditor — read mode (rendered markdown) / edit mode (textarea)
// ---------------------------------------------------------------------------

function DescriptionEditor({
  notes: _notes, draft, textareaRef, onChange, onBlur,
}: {
  notes: string | null | undefined
  draft: string
  textareaRef: React.RefObject<HTMLTextAreaElement | null>
  onChange: (v: string) => void
  onBlur: () => void
}) {
  const [editing, setEditing] = useState(false)

  // Auto-resize textarea to fit content
  useEffect(() => {
    const el = textareaRef.current
    if (!el || !editing) return
    el.style.height = '0'
    el.style.height = `${Math.max(el.scrollHeight, 60)}px`
  }, [draft, textareaRef, editing])

  // Focus textarea when entering edit mode
  useEffect(() => {
    if (editing && textareaRef.current) {
      textareaRef.current.focus()
    }
  }, [editing, textareaRef])

  // Read mode — render markdown
  if (!editing) {
    if (!draft) {
      return (
        <div
          onClick={() => setEditing(true)}
          className="w-full text-sm text-orion-fg-subtle bg-orion-bg-tertiary rounded-card p-2.5 cursor-text min-h-[60px]"
        >
          Add a description...
        </div>
      )
    }

    return (
      <div
        onClick={() => setEditing(true)}
        className={cn(
          'w-full text-sm text-orion-fg bg-orion-bg-tertiary rounded-card p-2.5 cursor-text min-h-[60px]',
          'prose prose-sm max-w-none text-orion-md leading-relaxed',
          '[&>*:first-child]:mt-0 [&>*:last-child]:mb-0',
          // Keep headings proportional in this compact panel
          '[&_h1]:text-lg [&_h2]:text-base [&_h2]:font-semibold [&_h3]:text-sm [&_h3]:font-semibold',
          '[&_h1]:font-sans [&_h2]:font-sans [&_h3]:font-sans',
        )}
      >
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            // v3: GFM task-list checkboxes as styled rounded gold boxes (read-only
            // preview — editing happens in the Subtasks list / textarea), not raw
            // native gray checkboxes.
            input: ({ checked }) => (
              <input
                type="checkbox"
                checked={Boolean(checked)}
                readOnly
                className="mr-1.5 w-3.5 h-3.5 appearance-none rounded-3 border border-orion-border align-middle checked:bg-orion-gold checked:border-orion-gold"
              />
            ),
          }}
        >
          {draft}
        </ReactMarkdown>
      </div>
    )
  }

  // Edit mode — raw textarea
  return (
    <textarea
      ref={textareaRef}
      value={draft}
      placeholder="Add a description..."
      onChange={(e) => onChange(e.target.value)}
      onBlur={() => {
        setEditing(false)
        onBlur()
      }}
      className="w-full text-sm text-orion-fg bg-orion-bg-tertiary rounded-card p-2.5 outline-none border border-transparent focus:border-orion-border-subtle resize-none overflow-hidden transition-colors min-h-[60px]"
    />
  )
}
