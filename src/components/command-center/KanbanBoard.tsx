/**
 * KanbanBoard — 5-Column DnD Kanban Board
 *
 * Columns: Todo, Queued, In Progress, Done, Blocked
 * Drag todo/queued→in_progress triggers full SDK task execution (onExecuteTask).
 * All other cross-column drags are simple status updates via updateTask().
 * Blocked tasks are placed in their last-known column (via activity log) with a badge overlay.
 *
 * Accepts pre-filtered tasks — filtering is handled by the parent
 * (ProjectDashboard) via shared FilterBar.
 *
 * Uses @dnd-kit for drag-and-drop with optimistic local state.
 *
 * Plan: B4 (mc-b-kanban) → Phase 1 Kanban Reactivity
 */

'use client'

import React, { useState, useRef, useEffect, useCallback } from 'react'
import { RefreshCwIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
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
} from '@dnd-kit/sortable'
import { TaskCard } from './TaskCard'
import { InlineTaskForm } from './InlineTaskForm'
import { updateTask, archiveCompletedTasks } from '@/lib/ipc/task-commands'
import { toast } from 'sonner'
import { useOnboardingTourStore } from '@/stores/onboardingTourStore'
import { KANBAN_COLUMNS, type KanbanColumnId, type TaskStatus } from '@/lib/para/task-constants'
import type { ActiveTaskWithProject } from '@/lib/para/queries/tasks'
import type { ParaProject } from '@/db/schema'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface KanbanBoardProps {
  tasks: ActiveTaskWithProject[]
  projects: ParaProject[]
  executingTaskIds: Set<string>
  onExecuteTask: (task: ActiveTaskWithProject) => void
  onSelectTask?: (task: ActiveTaskWithProject) => void
  defaultProjectId?: string
  onRefresh?: () => void | Promise<void>
}

// ---------------------------------------------------------------------------
// Constants (derived from shared task-constants)
// ---------------------------------------------------------------------------

/** Column IDs for the kanban board */
const COLUMN_IDS = new Set<string>(KANBAN_COLUMNS.map((c) => c.id))

/** Map each status to the kanban column that contains it */
const STATUS_TO_COLUMN: Record<string, KanbanColumnId> = {}
for (const col of KANBAN_COLUMNS) {
  for (const s of col.statuses) {
    STATUS_TO_COLUMN[s] = col.id
  }
}

/** Inverse map: column → canonical status (first status in column definition) */
const COLUMN_TO_STATUS: Record<KanbanColumnId, TaskStatus> = Object.fromEntries(
  KANBAN_COLUMNS.map((c) => [c.id, c.statuses[0]])
) as Record<KanbanColumnId, TaskStatus>

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function groupByColumn(
  tasks: ActiveTaskWithProject[]
): Record<KanbanColumnId, ActiveTaskWithProject[]> {
  const groups = Object.fromEntries(
    KANBAN_COLUMNS.map((c) => [c.id, [] as ActiveTaskWithProject[]])
  ) as Record<KanbanColumnId, ActiveTaskWithProject[]>
  for (const task of tasks) {
    const colId = STATUS_TO_COLUMN[task.status] ?? 'todo'
    groups[colId].push(task)
  }
  return groups
}

/**
 * Custom collision detection: only consider column-level droppables (useDroppable),
 * ignoring task-level sortables (useSortable). This prevents closestCorners from
 * resolving to a task in a nearby populated column instead of the intended column.
 */
function columnOnlyCollision(args: Parameters<typeof closestCorners>[0]) {
  return closestCorners({
    ...args,
    droppableContainers: args.droppableContainers.filter((c) =>
      COLUMN_IDS.has(c.id as string)
    ),
  })
}

/**
 * Determine which column an ID belongs to.
 * The ID may be a column ID directly (from useDroppable) or a task ID.
 */
function findColumnForId(
  id: string,
  grouped: Record<KanbanColumnId, ActiveTaskWithProject[]>
): KanbanColumnId | null {
  if (COLUMN_IDS.has(id)) return id as KanbanColumnId
  for (const [colId, tasks] of Object.entries(grouped)) {
    if (tasks.some((t) => t.id === id)) return colId as KanbanColumnId
  }
  return null
}

// ---------------------------------------------------------------------------
// KanbanColumn
// ---------------------------------------------------------------------------

interface KanbanColumnProps {
  columnId: KanbanColumnId
  label: string
  tasks: ActiveTaskWithProject[]
  executingTaskIds: Set<string>
  onSelectTask?: (task: ActiveTaskWithProject) => void
  onExecuteTask?: (task: ActiveTaskWithProject) => void
  isHighlighted?: boolean
  onArchive?: () => void
  projects?: ParaProject[]
  defaultProjectId?: string
}

function KanbanColumn({
  columnId,
  label,
  tasks,
  executingTaskIds,
  onSelectTask,
  onExecuteTask,
  isHighlighted,
  onArchive,
  projects,
  defaultProjectId,
}: KanbanColumnProps) {
  const { setNodeRef } = useDroppable({ id: columnId })
  const taskIds = tasks.map((t) => t.id)

  return (
    <div
      data-testid={`column-${columnId}`}
      ref={setNodeRef}
      className={`flex flex-col min-h-[200px] px-2 py-3 -mx-2 transition-colors duration-150 ${
        isHighlighted ? 'bg-orion-gold/[0.05]' : ''
      }`}
    >
      {/* Column header — editorial serif */}
      <div className="mb-5">
        <h3 className="font-serif text-sm text-orion-fg">{label}</h3>
        <p className="text-2xs text-orion-fg-subtle mt-0.5">
          {tasks.length} {tasks.length === 1 ? 'task' : 'tasks'}
        </p>
      </div>

      {/* Task list */}
      <SortableContext items={taskIds} strategy={verticalListSortingStrategy}>
        <div className="flex flex-col gap-2.5 min-h-[80px]">
          {tasks.length === 0 ? (
            <p className="text-sm text-orion-fg-subtle py-8 text-center">
              No tasks
            </p>
          ) : (
            tasks.map((task, index) => (
              <TaskCard
                key={task.id}
                task={task}
                onSelect={onSelectTask}
                isExecuting={executingTaskIds.has(task.id)}
                isOnboardingTarget={
                  columnId === 'todo' &&
                  index === 0 &&
                  task.id.startsWith('task_onboard_')
                }
                onExecute={onExecuteTask}
              />
            ))
          )}
        </div>
      </SortableContext>

      {/* Inline task creation — Todo column only */}
      {columnId === 'todo' && projects && (
        <div className="mt-2">
          <InlineTaskForm projects={projects} defaultProjectId={defaultProjectId} />
        </div>
      )}

      {/* Archive footer — below task list, only on Done column */}
      {onArchive && tasks.length > 0 && (
        <button
          type="button"
          data-testid="archive-completed-btn"
          onClick={onArchive}
          className="mt-4 w-full py-1.5 text-2xs text-orion-fg-muted hover:text-orion-gold border-t border-orion-border-subtle transition-colors text-center"
        >
          Clear completed
        </button>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// KanbanBoard (main export)
// ---------------------------------------------------------------------------

export function KanbanBoard({
  tasks,
  projects,
  executingTaskIds,
  onExecuteTask,
  onSelectTask,
  defaultProjectId,
  onRefresh,
}: KanbanBoardProps) {
  // ── Optimistic local state (tasks are pre-filtered by parent) ─────────
  const [localTasks, setLocalTasks] = useState(tasks)
  const [activeTask, setActiveTask] = useState<ActiveTaskWithProject | null>(null)
  const [highlightedColumn, setHighlightedColumn] = useState<KanbanColumnId | null>(null)
  const originalColumnRef = useRef<KanbanColumnId | null>(null)

  // Sync with props when server confirms or parent filters change
  useEffect(() => {
    setLocalTasks(tasks)
  }, [tasks])

  // ── Grouped tasks for rendering ───────────────────────────────────────
  const grouped = groupByColumn(localTasks)

  // ── Sensors ───────────────────────────────────────────────────────────
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  )

  // ── Event: Drag Start ─────────────────────────────────────────────────
  const handleDragStart = useCallback(
    (event: DragStartEvent) => {
      const task = localTasks.find((t) => t.id === event.active.id)
      setActiveTask(task || null)
      if (task) {
        originalColumnRef.current = STATUS_TO_COLUMN[task.status] ?? 'todo'
      }
    },
    [localTasks]
  )

  // ── Event: Drag Over (highlight only — no task mutation) ──────────────
  // This ONLY sets which column to highlight. It does NOT move tasks between
  // columns in local state — that was the state-poisoning bug the previous
  // session removed. Safe because columnOnlyCollision guarantees over.id is
  // always a column ID, never a task ID.
  const handleDragOver = useCallback((event: DragOverEvent) => {
    const { over } = event
    setHighlightedColumn(over ? (over.id as KanbanColumnId) : null)
  }, [])

  // ── Event: Drag End (finalize + branch logic) ─────────────────────────
  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event
      setActiveTask(null)
      setHighlightedColumn(null)

      if (!over) return

      const taskId = active.id as string
      const task = tasks.find((t) => t.id === taskId)
      if (!task) return

      // Resolve target from stable (un-mutated) state
      const stableGrouped = groupByColumn(tasks)
      const targetColumn =
        findColumnForId(over.id as string, stableGrouped) ||
        (STATUS_TO_COLUMN[task.status] ?? 'todo')
      const sourceColumn = originalColumnRef.current

      originalColumnRef.current = null

      if (sourceColumn === targetColumn) return

      // Blocked guard
      if (targetColumn === 'in_progress' && task.blockedBy) {
        toast.warning('Task is blocked — resolve blocker first')
        return
      }

      const newStatus = COLUMN_TO_STATUS[targetColumn]

      // Optimistic UI: move card to target column immediately
      setLocalTasks((prev) =>
        prev.map((t) =>
          t.id === taskId
            ? { ...t, status: newStatus }
            : t
        )
      )

      // Branch: drag to in_progress from pre-execution columns triggers SDK execution
      const PRE_EXECUTION_COLUMNS = new Set<KanbanColumnId>(['todo', 'queued'])
      if (targetColumn === 'in_progress' && sourceColumn && PRE_EXECUTION_COLUMNS.has(sourceColumn)) {
        onExecuteTask(task)
      } else {
        updateTask(taskId, { status: newStatus })
      }

      // Onboarding: advance tour when onboarding task moves to in_progress
      if (targetColumn === 'in_progress' && task.id.startsWith('task_onboard_')) {
        useOnboardingTourStore.getState().completePhase('tour-tasks')
      }
    },
    [tasks, onExecuteTask]
  )

  // ── Archive done tasks ───────────────────────────────────────────────
  const handleArchiveCompleted = useCallback(async () => {
    const completedTasks = grouped.done
    if (completedTasks.length === 0) return
    const ids = completedTasks.map((t) => t.id)
    try {
      const { archived, failed } = await archiveCompletedTasks(ids)
      if (failed === 0) {
        toast.success(`Archived ${archived} completed task${archived > 1 ? 's' : ''}`)
      } else {
        toast.warning(`Archived ${archived} task${archived > 1 ? 's' : ''}, ${failed} failed`)
      }
    } catch {
      toast.error('Failed to archive tasks')
    }
  }, [grouped.done])

  // ── Render ────────────────────────────────────────────────────────────
  return (
    <div>
      {/* Board toolbar — refresh button */}
      {onRefresh && (
        <div className="flex justify-end mb-3">
          <Button
            size="icon"
            variant="tertiary"
            onClick={onRefresh}
            title="Refresh tasks"
          >
            <RefreshCwIcon className="w-3.5 h-3.5" />
          </Button>
        </div>
      )}

      <DndContext
        sensors={sensors}
        collisionDetection={columnOnlyCollision}
        onDragStart={handleDragStart}
        onDragOver={handleDragOver}
        onDragEnd={handleDragEnd}
        onDragCancel={() => {
          setActiveTask(null)
          setHighlightedColumn(null)
        }}
      >
        <div className="grid grid-cols-5 gap-6">
          {KANBAN_COLUMNS.map((col) => (
            <KanbanColumn
              key={col.id}
              columnId={col.id}
              label={col.label}
              tasks={grouped[col.id]}
              executingTaskIds={executingTaskIds}
              onSelectTask={onSelectTask}
              onExecuteTask={onExecuteTask}
              isHighlighted={highlightedColumn === col.id}
              onArchive={col.id === 'done' ? handleArchiveCompleted : undefined}
              projects={col.id === 'todo' ? projects : undefined}
              defaultProjectId={col.id === 'todo' ? defaultProjectId : undefined}
            />
          ))}
        </div>

        <DragOverlay>
          {activeTask ? (
            <TaskCard
              task={activeTask}
              isExecuting={executingTaskIds.has(activeTask.id)}
            />
          ) : null}
        </DragOverlay>
      </DndContext>
    </div>
  )
}
