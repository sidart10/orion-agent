/**
 * TaskListView — calm grouped task list.
 *
 * Groups by status (In progress → Todo → Queued → Blocked → Done), separated
 * by whitespace — no divider hairlines, no column-header row. Each row is one
 * quiet 44px line: check circle · T-{seq} · title · note ·· (hover: "Let Orion
 * take it") · due · P{n} · assignee. Empty groups are hidden.
 *
 * Inline editing preserved: check toggles done, priority + due are quiet
 * dropdown/date triggers, assignee uses the SAME shared picker as the board
 * card + detail panel (Orion → Me → agents → Unassigned; choosing Orion hands
 * the task off — see assignee-menu.tsx). Status moves happen on the board or
 * in the detail panel (status = the group here).
 */

'use client'

import React, { useState, useCallback, useRef, useEffect, useMemo } from 'react'
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'
import { toggleTaskComplete, updateTask } from '@/lib/ipc/task-commands'
import { useProjectTasks } from '@/hooks/useProjectTasks'
import { useTaskExecution } from '@/hooks/useTaskExecution'
import { useAgents } from '@/hooks/useAgents'
import { isPickableVisibility } from '@/lib/agents/visibility'
import type { TaskGroup } from '@/hooks/useProjectTasks'
import type { ActiveTaskWithProject } from '@/lib/para/queries/tasks'
import { localDateString } from '@/lib/calendar-utils'
import { TASK_STATUSES, PRIORITY_LABELS, STATUS_STYLES, type TaskStatus } from '@/lib/para/task-constants'
import {
  buildAssigneeMenuItems,
  isOrionAssignee,
  ORION_ASSIGNEE_ID,
  type AssigneeChoice,
  type AssigneeMenuAgent,
} from '@/lib/para/assignee-menu'
import { AssigneeAvatar } from './ProjectTaskCard'
import { DropdownMenu } from '@/components/ui/dropdown-menu'
import { InlineTaskForm } from '@/components/command-center/InlineTaskForm'
import { DateChip } from '@/components/command-center/DateChip'
import { toast } from 'sonner'
import type { ParaProject } from '@/db/schema'

// Mockup group order — live work first, done last.
const GROUP_ORDER: TaskStatus[] = ['in_progress', 'todo', 'queued', 'blocked', 'done']

// ---------------------------------------------------------------------------
// Inline Dropdown (priority editing)
// ---------------------------------------------------------------------------

interface InlineDropdownProps {
  options: { value: string; label: string; dotColor?: string }[]
  currentValue: string
  onSelect: (value: string) => void
  renderTrigger: (props: { onClick: (e: React.MouseEvent) => void }) => React.ReactNode
}

function InlineDropdown({ options, currentValue, onSelect, renderTrigger }: InlineDropdownProps) {
  const [open, setOpen] = useState(false)
  const [highlightedIndex, setHighlightedIndex] = useState(-1)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    function handleClickOutside(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [open])

  useEffect(() => { setHighlightedIndex(-1) }, [open])

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (!open) return
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault()
        e.stopPropagation()
        setHighlightedIndex(i => Math.min(i + 1, options.length - 1))
        break
      case 'ArrowUp':
        e.preventDefault()
        e.stopPropagation()
        setHighlightedIndex(i => Math.max(i - 1, 0))
        break
      case 'Enter':
        e.preventDefault()
        e.stopPropagation()
        if (highlightedIndex >= 0) {
          onSelect(options[highlightedIndex].value)
          setOpen(false)
        }
        break
      case 'Escape':
        e.preventDefault()
        e.stopPropagation()
        setOpen(false)
        break
    }
  }, [open, highlightedIndex, options, onSelect])

  return (
    <div ref={ref} className="relative" data-dropdown onKeyDown={handleKeyDown}>
      {renderTrigger({
        onClick: (e) => {
          e.stopPropagation()
          setOpen(!open)
        },
      })}
      {open && (
        <div className="rounded-card absolute top-full right-0 mt-1 z-50 bg-orion-surface border border-orion-border shadow-luxury min-w-[120px] py-1">
          {options.map((opt, index) => (
            <button
              key={opt.value}
              data-dropdown-option
              onClick={(e) => {
                e.stopPropagation()
                onSelect(opt.value)
                setOpen(false)
              }}
              onPointerEnter={() => setHighlightedIndex(index)}
              className={cn(
                'flex items-center gap-2 w-full px-3 py-1.5 text-[11px] text-left transition-colors',
                index === highlightedIndex
                  ? 'bg-orion-gold/[0.08]'
                  : 'hover:bg-orion-gold/[0.06]',
                opt.value === currentValue
                  ? 'text-orion-gold font-semibold'
                  : 'text-orion-fg',
              )}
            >
              {opt.dotColor && <span className={`w-1.5 h-1.5 shrink-0 ${opt.dotColor}`} />}
              {opt.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

const PRIORITY_OPTIONS = Object.entries(PRIORITY_LABELS).map(([key, label]) => ({
  value: String(Number(key)),
  label,
}))

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type RowAssignee = { type: 'human' | 'agent' | 'orion' | 'none'; label: string; initials: string }

/** Derive the row's assignee display from the typed model (legacy raw-string fallback). */
function rowAssignee(task: ActiveTaskWithProject): RowAssignee {
  if (isOrionAssignee(task)) return { type: 'orion', label: 'Orion', initials: '' }
  if (task.assigneeType === 'agent' && task.assignee) {
    return { type: 'agent', label: task.assignee, initials: initialsOf(task.assignee) }
  }
  if (task.assigneeType === 'user' || task.assignee === 'user' || task.assignee === 'me') {
    return { type: 'human', label: 'you', initials: 'S' }
  }
  if (task.assignee) return { type: 'human', label: task.assignee, initials: initialsOf(task.assignee) }
  return { type: 'none', label: 'Unassigned', initials: '' }
}

function initialsOf(name: string): string {
  const p = name.trim().split(/[\s-]+/).filter(Boolean)
  if (p.length === 0) return '?'
  return (p.length === 1 ? p[0].slice(0, 2) : p[0][0] + p[p.length - 1][0]).toUpperCase()
}

/** Due tone — LOCAL date comparison (never UTC toISOString). */
function dueTone(dueDate: string | null | undefined): 'overdue' | 'soon' | undefined {
  if (!dueDate) return undefined
  const today = localDateString()
  if (dueDate < today) return 'overdue'
  const soon = localDateString(new Date(Date.now() + 3 * 86_400_000))
  if (dueDate <= soon) return 'soon'
  return undefined
}

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface TaskListViewProps {
  // Mode 1: Project-scoped (existing behavior)
  projectId?: string
  projectName?: string

  // Mode 2: Pre-fetched tasks
  tasks?: ActiveTaskWithProject[]

  // Common
  projects: ParaProject[]
  onSelectTask?: (task: ActiveTaskWithProject) => void

  // When true, show the task's project name in the note slot (multi-project mode)
  showProjectColumn?: boolean
}

// ---------------------------------------------------------------------------
// StatusGroupHeader — dot + uppercase label + count, whitespace-separated
// ---------------------------------------------------------------------------

function StatusGroupHeader({ group, collapsed, onToggle }: {
  group: TaskGroup
  collapsed: boolean
  onToggle: () => void
}) {
  return (
    <button
      onClick={onToggle}
      className="group flex w-full items-center gap-2.5 px-2.5 pb-2 text-left"
      data-testid={`group-header-${group.id}`}
    >
      <span className={`w-[7px] h-[7px] rounded-dot shrink-0 ${group.dotColor}`} />
      <span className="text-[11px] uppercase tracking-[0.1em] font-semibold text-orion-fg-muted">
        {group.label}
      </span>
      <span className="text-[11px] text-orion-fg-faint tabular-nums">{group.tasks.length}</span>
      <ChevronDown className={cn(
        'w-3 h-3 text-orion-fg-faint opacity-0 transition-[transform,opacity] group-hover:opacity-100',
        collapsed && '-rotate-90 opacity-100',
      )} />
    </button>
  )
}

// ---------------------------------------------------------------------------
// TaskRow — one quiet 44px line
// ---------------------------------------------------------------------------

function TaskRow({ task, onSelect, onToggleComplete, onExecute, onUpdateField, onAssign, assigneeMenuAgents, isExecuting, showProjectColumn }: {
  task: ActiveTaskWithProject
  onSelect: (task: ActiveTaskWithProject) => void
  onToggleComplete: (task: ActiveTaskWithProject) => void
  onExecute: (task: ActiveTaskWithProject) => void
  onUpdateField: (taskId: string, field: string, value: string) => void
  onAssign: (task: ActiveTaskWithProject, choice: AssigneeChoice) => void
  assigneeMenuAgents: AssigneeMenuAgent[]
  isExecuting: boolean
  showProjectColumn?: boolean
}) {
  const isDone = task.status === 'done'
  const tid = typeof task.seq === 'number' ? `T-${task.seq}` : (task.identifier ?? null)
  const assignee = rowAssignee(task)
  const tone = isDone ? undefined : dueTone(task.dueDate)
  const p = task.priority ?? null
  // Hand-off affordance: human-owned (or unassigned), not done, not already running.
  const showTake = !isDone && !isExecuting && (assignee.type === 'human' || assignee.type === 'none')

  const assigneeMenu = useMemo(
    () => buildAssigneeMenuItems(assigneeMenuAgents, (choice) => onAssign(task, choice)),
    [assigneeMenuAgents, onAssign, task],
  )

  return (
    <div
      data-testid="task-row"
      onClick={() => onSelect(task)}
      className={cn(
        'rounded-card group flex h-11 cursor-pointer items-center gap-3 px-2.5 transition-colors duration-100 hover:bg-orion-bg-secondary',
        isDone && 'opacity-60',
      )}
    >
      {/* check circle — toggles done */}
      <button
        type="button"
        data-testid="task-checkbox"
        aria-label={isDone ? 'Mark as not done' : 'Mark as done'}
        onClick={(e) => {
          e.stopPropagation()
          onToggleComplete(task)
        }}
        className={cn(
          'rounded-dot flex h-[15px] w-[15px] shrink-0 items-center justify-center border-[1.5px] transition-colors',
          isDone
            ? 'border-transparent bg-orion-bg-tertiary text-orion-fg-muted'
            : 'border-orion-border-strong hover:border-orion-fg-muted',
        )}
      >
        {isDone && <span className="text-[9px] leading-none">✓</span>}
      </button>

      {/* T-{seq} */}
      <span className="w-[38px] shrink-0 text-[11px] font-medium tabular-nums text-orion-fg-faint">
        {tid}
      </span>

      {/* title */}
      <span className={cn(
        'truncate text-[13px] font-medium text-orion-fg',
        isDone && 'font-normal text-orion-fg-muted',
      )}>
        {task.title}
      </span>

      {/* note: live execution · waiting-on · project name (multi-project) */}
      {isExecuting ? (
        <span className="flex min-w-0 items-center gap-1.5 truncate text-[11px] text-orion-gold">
          <span className="rounded-dot h-[5px] w-[5px] shrink-0 animate-pulse bg-orion-gold" />
          running
        </span>
      ) : task.blockedBy ? (
        <span className="min-w-0 truncate text-[11px] text-orion-fg-subtle">waiting on {task.blockedBy}</span>
      ) : showProjectColumn && task.projectName ? (
        <span className="min-w-0 truncate text-[11px] text-orion-fg-subtle">{task.projectName}</span>
      ) : null}

      <span className="flex-1" />

      {/* hover hand-off — the one gold action on the row */}
      {showTake && (
        <button
          type="button"
          data-testid="task-execute"
          onClick={(e) => {
            e.stopPropagation()
            onExecute(task)
          }}
          className="rounded-5 shrink-0 whitespace-nowrap bg-orion-gold px-2.5 py-1 text-[10.5px] font-medium text-[#1A1A1A] opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100"
        >
          Let Orion take it
        </button>
      )}

      {/* due — quiet date trigger, overdue/soon toned */}
      <div className="w-[58px] shrink-0 text-right" onClick={e => e.stopPropagation()}>
        <DateChip
          value={task.dueDate ?? ''}
          onChange={(v) => onUpdateField(task.id, 'dueDate', v)}
          direction="down"
          align="right"
          triggerClassName={cn(
            'ml-auto text-[11px]',
            tone === 'overdue' ? 'text-orion-error' : tone === 'soon' ? 'text-orion-gold' : task.dueDate ? 'text-orion-fg-subtle' : 'text-orion-fg-faint',
          )}
        />
      </div>

      {/* priority — quiet P{n} dropdown trigger */}
      <div className="w-7 shrink-0 text-right" onClick={e => e.stopPropagation()}>
        <InlineDropdown
          options={PRIORITY_OPTIONS}
          currentValue={String(p ?? 4)}
          onSelect={(value) => onUpdateField(task.id, 'priority', value)}
          renderTrigger={({ onClick }) => (
            <button
              onClick={onClick}
              className={cn(
                'ml-auto block w-full text-right text-[10px] font-semibold tracking-[0.04em] transition-colors hover:text-orion-fg-muted',
                p === 1 ? 'text-orion-gold' : 'text-orion-fg-faint',
              )}
            >
              {p != null ? `P${p}` : '—'}
            </button>
          )}
        />
      </div>

      {/* assignee — shared picker (Orion · Me · agents · Unassigned) */}
      <div className="w-[130px] shrink-0" onClick={e => e.stopPropagation()}>
        <DropdownMenu
          trigger={
            <button
              type="button"
              className={cn(
                'rounded-5 -mr-1.5 flex w-full items-center gap-1.5 px-1.5 py-1 text-[11px] transition-colors hover:bg-orion-bg-tertiary',
                assignee.type === 'none' ? 'text-orion-fg-faint' : 'text-orion-fg-subtle hover:text-orion-fg-muted',
              )}
            >
              {assignee.type === 'none' ? (
                <span className="rounded-dot h-[17px] w-[17px] shrink-0 border border-dashed border-orion-border-strong" />
              ) : (
                <AssigneeAvatar type={assignee.type} initials={assignee.initials} />
              )}
              <span className="truncate">{assignee.label}</span>
            </button>
          }
          items={assigneeMenu}
          align="right"
        />
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// TaskListView (main export)
// ---------------------------------------------------------------------------

/** Group pre-fetched tasks into TaskGroups (same shape as useProjectTasks output). */
function groupTasksIntoGroups(tasks: ActiveTaskWithProject[]): TaskGroup[] {
  return TASK_STATUSES.map(statusId => {
    const style = STATUS_STYLES[statusId]
    return {
      id: statusId,
      label: style?.label ?? statusId,
      dotColor: style?.dot ?? 'bg-orion-fg-muted',
      badgeBg: style?.bg ?? '',
      badgeText: style?.text ?? '',
      tasks: tasks.filter(t => t.status === statusId),
    }
  })
}

export function TaskListView({ projectId, projectName, tasks: externalTasks, projects, onSelectTask, showProjectColumn }: TaskListViewProps) {
  // If tasks are provided directly, use them. Otherwise fetch via hook.
  const hookResult = useProjectTasks(
    externalTasks ? null : (projectId ?? null),
    projectName
  )

  const effectiveTaskGroups = externalTasks
    ? groupTasksIntoGroups(externalTasks)
    : hookResult.taskGroups
  const effectiveIsLoading = externalTasks ? false : hookResult.isLoading
  const refreshTasks = hookResult.refresh

  const { executeTask, executingTaskIds } = useTaskExecution()
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set())

  // Chat-pickable agents for the shared assignee picker (same source as the
  // board card + TaskDetailPanel — useAgents' 5s cache).
  const { agents } = useAgents()
  const pickableAgents = useMemo<AssigneeMenuAgent[]>(
    () => agents.filter((a) => isPickableVisibility(a.visibility)).map((a) => ({ id: a.id, name: a.name })),
    [agents],
  )

  // Mockup order: live work first, done last. Empty groups are hidden.
  const orderedGroups = useMemo(
    () =>
      GROUP_ORDER
        .map(id => effectiveTaskGroups.find(g => g.id === id))
        .filter((g): g is TaskGroup => !!g && g.tasks.length > 0),
    [effectiveTaskGroups],
  )

  // In multi-project mode, pre-select first project for InlineTaskForm (Risk 10 fix)
  const effectiveDefaultProjectId = showProjectColumn ? projects[0]?.id : projectId
  const effectiveProjectList = showProjectColumn
    ? projects
    : projects.filter(p => p.id === projectId)

  const toggleGroup = useCallback((groupId: string) => {
    setCollapsedGroups(prev => {
      const next = new Set(prev)
      if (next.has(groupId)) next.delete(groupId)
      else next.add(groupId)
      return next
    })
  }, [])

  const handleToggleComplete = useCallback(async (task: ActiveTaskWithProject) => {
    try {
      await toggleTaskComplete(task.id, task.status)
    } catch {
      toast.error('Failed to update task')
    }
  }, [])

  const handleUpdateField = useCallback(async (taskId: string, field: string, value: string) => {
    try {
      await updateTask(taskId, { [field]: value })
      await refreshTasks()
    } catch {
      toast.error(`Failed to update ${field}`)
    }
  }, [refreshTasks])

  // Shared-picker write (typed model) — choosing Orion ALSO hands the task off
  // ("hands it off now"), same execution path as "Let Orion take it".
  const handleAssign = useCallback(async (task: ActiveTaskWithProject, choice: AssigneeChoice) => {
    try {
      await updateTask(task.id, {
        assigneeType: choice.type,
        assigneeId: choice.id,
        assignee: choice.name,
      })
      if (choice.id === ORION_ASSIGNEE_ID && task.status !== 'done') executeTask(task)
      await refreshTasks()
    } catch {
      toast.error('Failed to update assignee')
    }
  }, [executeTask, refreshTasks])

  if (effectiveIsLoading) {
    return <div className="py-12 text-center text-orion-fg-subtle text-sm">Loading tasks...</div>
  }

  return (
    <div className="w-full">
      {orderedGroups.length === 0 && (
        <p className="py-12 text-center text-sm text-orion-fg-subtle">No tasks yet.</p>
      )}

      {/* Grouped task rows — whitespace separation, no divider lines */}
      {orderedGroups.map(group => (
        <section key={group.id} className="mb-8">
          <StatusGroupHeader
            group={group}
            collapsed={collapsedGroups.has(group.id)}
            onToggle={() => toggleGroup(group.id)}
          />
          {!collapsedGroups.has(group.id) && group.tasks.map(task => (
            <TaskRow
              key={task.id}
              task={task}
              onSelect={onSelectTask ?? (() => {})}
              onToggleComplete={handleToggleComplete}
              onExecute={executeTask}
              onUpdateField={handleUpdateField}
              onAssign={handleAssign}
              assigneeMenuAgents={pickableAgents}
              isExecuting={executingTaskIds.has(task.id)}
              showProjectColumn={showProjectColumn}
            />
          ))}
        </section>
      ))}

      {/* Inline task creation */}
      <div className="mt-2">
        <InlineTaskForm projects={effectiveProjectList} defaultProjectId={effectiveDefaultProjectId} />
      </div>
    </div>
  )
}
