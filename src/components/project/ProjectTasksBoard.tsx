'use client'

/**
 * ProjectTasksBoard — the v3 Tasks-tab content.
 * A SINGLE rich Kanban board (no Board/List/Calendar switcher), data-driven + interactive.
 *
 * TASK-001 = shell. TASK-003 = drag-and-drop (@dnd-kit, reusing the proven
 * command-center/KanbanBoard pattern + its execution-routing invariant) + functional
 * toolbar (All/Assigned-to-me/Agent-owned filters · tag toggle · search · Priority sort),
 * all client-side over the incoming task list. TASK-005 binds the handlers to real data
 * (onMoveTask→updateTask, onExecuteTask→useTaskExecution.executeTask).
 *
 * Renders only the per-tab content — the shared ProjectHeader (project hero) +
 * ProjectTabBar (sub-nav) sit above it in ProjectDashboard. Board is the WIDTH
 * EXCEPTION: uncapped grid (min-width 1260) with its own horizontal scroll.
 *
 * Token-only; no decorative divider hairlines (related strip = whitespace). Drag/reflow
 * motion is gated by useReducedMotion (degrades to instant).
 */

import { useEffect, useMemo, useRef, useState, useCallback } from 'react'
import { Plus, Search, ChevronDown } from 'lucide-react'
import { useReducedMotion } from 'motion/react'
import {
  DndContext,
  DragOverlay,
  closestCorners,
  useSensors,
  useSensor,
  PointerSensor,
  KeyboardSensor,
  useDroppable,
  type DragStartEvent,
  type DragEndEvent,
  type DragOverEvent,
} from '@dnd-kit/core'
import {
  SortableContext,
  verticalListSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { cn } from '@/lib/utils'
import { StatusDot } from './_primitives'
import { ProjectTaskCard, type ProjectTaskCardData } from './ProjectTaskCard'
import { useAgents } from '@/hooks/useAgents'
import { isPickableVisibility } from '@/lib/agents/visibility'
import { buildAssigneeMenuItems, type AssigneeChoice, type AssigneeMenuAgent } from '@/lib/para/assignee-menu'
import { getTaskStatusDiagnostics, isDoneTaskStatus, normalizeTaskStatus } from '@/lib/para/task-constants'
import { logger } from '@/lib/logger'

export type BoardTaskStatus = 'todo' | 'queued' | 'in_progress' | 'done' | 'blocked'

/** Column render order + labels (the 5 PARA statuses, migration 0034). */
const COLUMN_META: { status: BoardTaskStatus; label: string }[] = [
  { status: 'todo', label: 'Todo' },
  { status: 'queued', label: 'Queued' },
  { status: 'in_progress', label: 'In progress' },
  { status: 'done', label: 'Done' },
  { status: 'blocked', label: 'Blocked' },
]
const COLUMN_IDS = new Set<string>(COLUMN_META.map((c) => c.status))
/** Dragging a todo/queued card into In progress hands it to an agent (execute), not a status bump. */
const PRE_EXECUTION = new Set<BoardTaskStatus>(['todo', 'queued'])

type FilterKey = 'all' | 'mine' | 'agent'

export interface BoardRelated {
  label: string
  onOpen?: () => void
}

export interface ProjectTasksBoardProps {
  /** Project-scoped task list (mock in the story; real via useProjectTasks in TASK-005). */
  tasks: ProjectTaskCardData[]
  related?: BoardRelated[]
  onNewTask?: () => void
  onSelectTask?: (id: string) => void
  /** Plain cross-column move → status update (TASK-005: updateTask). */
  onMoveTask?: (taskId: string, toStatus: BoardTaskStatus) => void
  /** todo/queued → in_progress → execute (TASK-005: useTaskExecution.executeTask). */
  onExecuteTask?: (taskId: string) => void
  onAddInColumn?: (status: BoardTaskStatus) => void
  /** Per-card assignee pick → updateTask({assigneeType,assigneeId,assignee}) + refresh. */
  onAssignTask?: (taskId: string, choice: AssigneeChoice) => void
}

// ── collision: only resolve to the 5 columns, never to a task ────────────────
function columnOnlyCollision(args: Parameters<typeof closestCorners>[0]) {
  return closestCorners({
    ...args,
    droppableContainers: args.droppableContainers.filter((c) => COLUMN_IDS.has(c.id as string)),
  })
}
function findColumnFor(id: string, grouped: Record<BoardTaskStatus, ProjectTaskCardData[]>): BoardTaskStatus | null {
  if (COLUMN_IDS.has(id)) return id as BoardTaskStatus
  for (const meta of COLUMN_META) {
    if (grouped[meta.status].some((t) => t.id === id)) return meta.status
  }
  return null
}

function toBoardTaskStatus(status: unknown): BoardTaskStatus {
  return normalizeTaskStatus(status) ?? 'todo'
}

function normalizeBoardTasks(tasks: ProjectTaskCardData[]): ProjectTaskCardData[] {
  const diagnostics = getTaskStatusDiagnostics(tasks.map((task) => task.status))
  if (diagnostics.hasUnknownStatuses) {
    logger.warn('[ProjectTasksBoard] Unknown task statuses normalized to todo for board visibility', diagnostics.unknownStatuses)
  }

  return tasks.map((task) => ({
    ...task,
    status: toBoardTaskStatus(task.status),
  }))
}

function groupByStatus(tasks: ProjectTaskCardData[]): Record<BoardTaskStatus, ProjectTaskCardData[]> {
  const groups = Object.fromEntries(COLUMN_META.map((c) => [c.status, [] as ProjectTaskCardData[]])) as Record<
    BoardTaskStatus,
    ProjectTaskCardData[]
  >
  for (const t of tasks) {
    const status = toBoardTaskStatus(t.status)
    groups[status].push(status === t.status ? t : { ...t, status })
  }
  return groups
}

// ── sortable wrapper (keeps ProjectTaskCard a pure presentational component) ──
function SortableTaskCard({
  task,
  onSelect,
  onAdvance,
  agents,
  onAssign,
  reduce,
}: {
  task: ProjectTaskCardData
  onSelect?: (id: string) => void
  onAdvance?: (id: string) => void
  agents: AssigneeMenuAgent[]
  onAssign?: (taskId: string, choice: AssigneeChoice) => void
  reduce: boolean
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: task.id })
  const assigneeMenu = useMemo(
    () => (onAssign ? buildAssigneeMenuItems(agents, (c) => onAssign(task.id, c)) : undefined),
    [agents, onAssign, task.id],
  )
  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition: reduce ? undefined : transition,
        opacity: isDragging ? 0.4 : 1,
      }}
      {...attributes}
      {...listeners}
    >
      <ProjectTaskCard
        {...task}
        onClick={() => onSelect?.(task.id)}
        onAdvance={onAdvance ? () => onAdvance(task.id) : undefined}
        assigneeMenu={assigneeMenu}
      />
    </div>
  )
}

export function ProjectTasksBoard({
  tasks,
  related,
  onNewTask,
  onSelectTask,
  onMoveTask,
  onExecuteTask,
  onAddInColumn,
  onAssignTask,
}: ProjectTasksBoardProps) {
  const reduce = !!useReducedMotion()

  // Chat-pickable agents for the per-card assignee picker (shares useAgents' 5s
  // cache with the detail panel). Empty list still yields a Me/Unassigned menu.
  const { agents } = useAgents()
  const pickableAgents = useMemo<AssigneeMenuAgent[]>(
    () => agents.filter((a) => isPickableVisibility(a.visibility)).map((a) => ({ id: a.id, name: a.name })),
    [agents],
  )
  const incomingTasks = useMemo(() => normalizeBoardTasks(tasks), [tasks])

  // Optimistic local copy (synced from props on server-confirm / parent change).
  const [localTasks, setLocalTasks] = useState(incomingTasks)
  useEffect(() => setLocalTasks(incomingTasks), [incomingTasks])

  // Toolbar state (client-side derivations over the incoming list).
  const [filter, setFilter] = useState<FilterKey>('all')
  const [activeTags, setActiveTags] = useState<Set<string>>(new Set())
  const [search, setSearch] = useState('')

  const [activeId, setActiveId] = useState<string | null>(null)
  const [highlight, setHighlight] = useState<BoardTaskStatus | null>(null)
  const sourceStatusRef = useRef<BoardTaskStatus | null>(null)

  // Derived counts (over the unfiltered list) + available tags.
  const counts = useMemo(
    () => ({
      all: localTasks.length,
      mine: localTasks.filter((t) => t.assignee.type !== 'agent').length,
      agent: localTasks.filter((t) => t.assignee.type === 'agent').length,
      open: localTasks.filter((t) => !isDoneTaskStatus(t.status)).length,
    }),
    [localTasks],
  )
  const availableTags = useMemo(() => {
    const set = new Set<string>()
    for (const t of localTasks) for (const tag of t.tags ?? []) set.add(tag)
    return [...set]
  }, [localTasks])

  // Filter → search → sort (priority asc), then group by status.
  const grouped = useMemo(() => {
    const q = search.trim().toLowerCase()
    const filtered = localTasks.filter((t) => {
      if (filter === 'mine' && t.assignee.type === 'agent') return false
      if (filter === 'agent' && t.assignee.type !== 'agent') return false
      if (activeTags.size > 0 && !(t.tags ?? []).some((tag) => activeTags.has(tag))) return false
      if (q && !t.title.toLowerCase().includes(q)) return false
      return true
    })
    filtered.sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99))
    return groupByStatus(filtered)
  }, [localTasks, filter, activeTags, search])

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  const handleDragStart = useCallback(
    (e: DragStartEvent) => {
      const t = localTasks.find((x) => x.id === e.active.id)
      setActiveId(t?.id ?? null)
      sourceStatusRef.current = t?.status ?? null
    },
    [localTasks],
  )
  const handleDragOver = useCallback((e: DragOverEvent) => {
    setHighlight(e.over ? (e.over.id as BoardTaskStatus) : null)
  }, [])
  const handleDragEnd = useCallback(
    (e: DragEndEvent) => {
      const { active, over } = e
      setActiveId(null)
      setHighlight(null)
      const source = sourceStatusRef.current
      sourceStatusRef.current = null
      if (!over) return

      const taskId = active.id as string
      const task = localTasks.find((t) => t.id === taskId)
      if (!task) return

      const target = findColumnFor(over.id as string, groupByStatus(localTasks)) ?? task.status
      if (!source || source === target) return

      // Blocked guard — can't start a blocked task without resolving its blocker.
      if (target === 'in_progress' && task.blockedBy) return

      // Optimistic move.
      setLocalTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, status: target } : t)))

      // Execution-routing invariant: todo/queued → in_progress = hand to agent (execute).
      if (target === 'in_progress' && PRE_EXECUTION.has(source)) onExecuteTask?.(taskId)
      else onMoveTask?.(taskId, target)
    },
    [localTasks, onExecuteTask, onMoveTask],
  )

  const activeTask = activeId ? localTasks.find((t) => t.id === activeId) ?? null : null
  const toggleTag = (tag: string) =>
    setActiveTags((prev) => {
      const next = new Set(prev)
      if (next.has(tag)) next.delete(tag)
      else next.add(tag)
      return next
    })

  const FILTERS: { key: FilterKey; label: string; count: number }[] = [
    { key: 'all', label: 'All', count: counts.all },
    { key: 'mine', label: 'Assigned to me', count: counts.mine },
    { key: 'agent', label: 'Agent-owned', count: counts.agent },
  ]

  return (
    <div>
      {/* Intro line + the tab's single gold action */}
      <div className="mb-5 flex items-start justify-between gap-6">
        <p className="max-w-[720px] text-orion-base-lg text-orion-fg-muted">
          <span className="text-orion-fg">{counts.open}</span> open across five stages
          <span className="mx-1.5 text-orion-fg-faint" aria-hidden="true">·</span>
          drag to move, hover to hand a task to Orion, use{' '}
          <strong className="font-medium text-orion-fg">tags</strong> to group by milestone
        </p>
        {onNewTask && (
          <button
            type="button"
            onClick={onNewTask}
            className="rounded-6 inline-flex shrink-0 items-center gap-1.5 bg-orion-gold px-4 py-2 text-orion-sm font-medium text-[#1A1A1A] transition-opacity hover:opacity-90"
          >
            <Plus className="h-[13px] w-[13px]" strokeWidth={2.5} />
            New task
          </button>
        )}
      </div>

      {/* Toolbar: filter pills · tag chips · search · sort */}
      <div className="mb-5 flex flex-wrap items-center gap-2.5">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            onClick={() => setFilter(f.key)}
            className={cn(
              'rounded-pill inline-flex items-center gap-1.5 border px-3 py-[5px] text-orion-xs-lg transition-colors',
              filter === f.key
                ? 'border-orion-border bg-orion-bg-tertiary text-orion-fg'
                : 'border-transparent bg-orion-bg-secondary text-orion-fg-subtle hover:text-orion-fg-muted',
            )}
          >
            {f.label}
            <span className={cn('text-orion-xs', filter === f.key ? 'text-orion-gold' : 'text-orion-fg-faint')}>
              {f.count}
            </span>
          </button>
        ))}

        {availableTags.length > 0 && <span className="mx-0.5 h-[18px] w-px bg-orion-border" aria-hidden="true" />}

        {availableTags.map((tag) => {
          const on = activeTags.has(tag)
          return (
            <button
              key={tag}
              type="button"
              onClick={() => toggleTag(tag)}
              className={cn(
                'rounded-pill border px-2.5 py-1 text-orion-xs transition-colors',
                on
                  ? 'border-transparent bg-orion-gold/[0.08] text-orion-gold'
                  : 'border-orion-border text-orion-fg-subtle hover:border-orion-border-strong hover:text-orion-fg-muted',
              )}
            >
              {tag}
            </button>
          )
        })}

        <div className="rounded-card ml-auto flex min-w-[220px] items-center gap-[7px] border border-orion-border bg-orion-bg-secondary px-[11px] py-1.5">
          <Search className="h-[13px] w-[13px] shrink-0 text-orion-fg-subtle" strokeWidth={1.8} />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search tasks…"
            className="w-full flex-1 bg-transparent text-orion-sm text-orion-fg outline-hidden placeholder:text-orion-fg-faint"
          />
        </div>

        <button
          type="button"
          className="rounded-card inline-flex items-center gap-1.5 border border-orion-border px-[11px] py-1.5 text-orion-sm text-orion-fg-muted transition-colors hover:border-orion-border-strong"
        >
          Priority
          <ChevronDown className="h-[11px] w-[11px]" strokeWidth={2} />
        </button>
      </div>

      {/* Related sessions — whitespace separation, no divider hairline */}
      {related && related.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-3 text-orion-2xs text-orion-fg-subtle">
          <span>Related:</span>
          {related.map((r, i) => (
            <button
              key={i}
              type="button"
              onClick={r.onOpen}
              className="text-orion-fg-muted transition-colors hover:text-orion-fg"
            >
              {r.label}
            </button>
          ))}
        </div>
      )}

      {/* Kanban — width EXCEPTION: uncapped grid (min-width 1260) w/ own h-scroll */}
      <DndContext
        sensors={sensors}
        collisionDetection={columnOnlyCollision}
        onDragStart={handleDragStart}
        onDragOver={handleDragOver}
        onDragEnd={handleDragEnd}
        onDragCancel={() => {
          setActiveId(null)
          setHighlight(null)
        }}
      >
        <div className="overflow-x-auto pb-1">
          <div
            className="grid gap-5 pt-1"
            style={{ gridTemplateColumns: 'repeat(5, minmax(200px, 1fr))' }}
          >
            {COLUMN_META.map(({ status, label }) => (
              <BoardColumn
                key={status}
                status={status}
                label={label}
                tasks={grouped[status]}
                highlighted={highlight === status}
                reduce={reduce}
                onSelectTask={onSelectTask}
                onExecuteTask={onExecuteTask}
                onAdd={onAddInColumn}
                agents={pickableAgents}
                onAssign={onAssignTask}
              />
            ))}
          </div>
        </div>

        <DragOverlay dropAnimation={reduce ? null : undefined}>
          {activeTask ? <ProjectTaskCard {...activeTask} /> : null}
        </DragOverlay>
      </DndContext>
    </div>
  )
}

// ── column (droppable) ───────────────────────────────────────────────────────
function BoardColumn({
  status,
  label,
  tasks,
  highlighted,
  reduce,
  onSelectTask,
  onExecuteTask,
  onAdd,
  agents,
  onAssign,
}: {
  status: BoardTaskStatus
  label: string
  tasks: ProjectTaskCardData[]
  highlighted: boolean
  reduce: boolean
  onSelectTask?: (id: string) => void
  onExecuteTask?: (id: string) => void
  onAdd?: (status: BoardTaskStatus) => void
  agents: AssigneeMenuAgent[]
  onAssign?: (taskId: string, choice: AssigneeChoice) => void
}) {
  const { setNodeRef } = useDroppable({ id: status })
  return (
    <section ref={setNodeRef} className="flex min-h-0 flex-col">
      <header className="sticky top-0 z-[2] flex items-center gap-2 bg-orion-bg px-1 pb-3 pt-2.5">
        <StatusDot variant={status} size={7} />
        <span className="text-orion-xs font-semibold uppercase tracking-[0.1em] text-orion-fg-muted">{label}</span>
        <span className="text-orion-xs text-orion-fg-faint">{tasks.length}</span>
        <button
          type="button"
          onClick={() => onAdd?.(status)}
          aria-label={`Add task to ${label}`}
          className="ml-auto text-orion-fg-faint transition-colors hover:text-orion-fg-muted"
        >
          <Plus className="h-[13px] w-[13px]" strokeWidth={2} />
        </button>
      </header>
      <SortableContext items={tasks.map((t) => t.id)} strategy={verticalListSortingStrategy}>
        <div
          className={cn(
            'flex min-h-[80px] flex-col gap-2.5 px-0.5 pb-3 transition-colors',
            highlighted && 'bg-orion-gold/[0.05]',
          )}
        >
          {tasks.map((t) => (
            <SortableTaskCard
              key={t.id}
              task={t}
              reduce={reduce}
              onSelect={onSelectTask}
              onAdvance={onExecuteTask}
              agents={agents}
              onAssign={onAssign}
            />
          ))}
        </div>
      </SortableContext>
    </section>
  )
}
