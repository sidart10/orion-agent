/**
 * TaskCard — Sortable task card with visual state variants.
 *
 * Variants by task.status:
 * - todo/queued:  Priority dot + title (wrapping) + metadata row
 * - in_progress:  Priority dot + title + metadata + pulse animation
 * - done:         Strikethrough muted title + "Completed Xh ago"
 * - blocked:      Priority dot + title + metadata + red blocker text + badge
 *
 * Integrates with @dnd-kit/sortable for Kanban drag-and-drop.
 * Wrapped in React.memo to avoid dnd-kit re-render thrash.
 */

'use client'

import React, { useState } from 'react'
import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import type { ActiveTaskWithProject } from '@/lib/para/queries/tasks'
import { PRIORITY_DOT_COLOR } from '@/lib/para/task-constants'
import { OnboardingTooltip } from '@/components/onboarding/OnboardingTooltip'
import { useOnboardingTourStore } from '@/stores/onboardingTourStore'
import { Play } from 'lucide-react'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface TaskCardProps {
  task: ActiveTaskWithProject
  onSelect?: (task: ActiveTaskWithProject) => void
  isExecuting?: boolean
  isOnboardingTarget?: boolean
  onExecute?: (task: ActiveTaskWithProject) => void
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatTimeAgo(completedAt: string): string {
  const hours = Math.floor(
    (Date.now() - new Date(completedAt).getTime()) / 3600000
  )
  if (hours < 1) return 'just now'
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

/** Returns true if task was completed more than 3 days ago */
function isStale(completedAt: string | null): boolean {
  if (!completedAt) return false
  const threeDaysMs = 3 * 24 * 60 * 60 * 1000
  return Date.now() - new Date(completedAt).getTime() > threeDaysMs
}

function formatDueLabel(dueDate: string): string {
  const today = new Date().toISOString().slice(0, 10)
  if (dueDate === today) return 'Today'
  if (dueDate < today) {
    const days = Math.floor(
      (new Date(today).getTime() - new Date(dueDate).getTime()) / 86400000
    )
    return `${days}d overdue`
  }
  const days = Math.floor(
    (new Date(dueDate).getTime() - new Date(today).getTime()) / 86400000
  )
  if (days <= 7) return `${days}d`
  return new Date(dueDate).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  })
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

function TaskCardInner({ task, onSelect, isExecuting, isOnboardingTarget, onExecute }: TaskCardProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: task.id })

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition: transition ?? undefined,
  }

  const isDone = task.status === 'done'
  const stale = isDone && isStale(task.completedAt)
  const isBlocked = task.status === 'blocked'
  const dotColor =
    PRIORITY_DOT_COLOR[task.priority ?? 4] ?? PRIORITY_DOT_COLOR[4]

  // Onboarding tooltip state
  const [tooltipDismissed, setTooltipDismissed] = useState(false)
  const { tourActive, isComplete: tourComplete } = useOnboardingTourStore()
  const showTooltip = isOnboardingTarget && tourActive && !tourComplete && !tooltipDismissed

  return (
    <div className="relative">
      <div
        ref={setNodeRef}
        style={style}
        data-testid="task-card"
        className={[
          'relative border border-orion-border bg-orion-surface px-4 py-3 h-[96px] flex flex-col overflow-hidden',
          'hover:border-[rgba(212,175,55,0.3)] transition-colors cursor-pointer',
          isDragging ? 'opacity-50' : '',
          isExecuting ? 'animate-pulse' : '',
          isBlocked ? 'opacity-60' : '',
          stale ? 'opacity-50' : '',
          isOnboardingTarget ? 'onboarding-task-highlight' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        onClick={() => onSelect?.(task)}
        {...attributes}
        {...listeners}
      >
      {/* Blocked badge overlay */}
      {isBlocked && (
        <span className="absolute top-2 right-2 text-2xs px-1.5 py-0.5 bg-orion-error/20 text-orion-error font-medium">
          Blocked
        </span>
      )}

      {/* Title row — grows to fill available space */}
      <div className="flex items-start gap-2.5 flex-1">
        {/* Priority dot — hidden for done tasks */}
        {!isDone && (
          <span
            data-testid="priority-dot"
            className={`w-1.5 h-1.5 shrink-0 round mt-[7px] ${dotColor}`}
          />
        )}

        {/* Title — clamp to 2 lines for uniform card height */}
        <span
          className={[
            'text-sm leading-relaxed flex-1 line-clamp-2',
            isDone ? 'line-through text-orion-fg-muted' : 'text-orion-fg',
          ].join(' ')}
        >
          {task.title}
        </span>
      </div>

      {/* Metadata row — pinned to bottom, project left / date+execute right */}
      <div className="flex items-center justify-between mt-auto pt-2 pl-4">
        <span
          data-testid="project-badge"
          className="text-2xs uppercase tracking-wider text-orion-gold/70 font-medium"
        >
          {task.projectName ?? 'Inbox'}
        </span>

        <div className="flex items-center gap-2">
          {!isDone && task.dueDate ? (
            <span data-testid="due-date" className="text-2xs text-orion-fg-muted">
              {formatDueLabel(task.dueDate)}
            </span>
          ) : isDone && task.completedAt ? (
            <span className="text-2xs text-orion-fg-subtle">
              {formatTimeAgo(task.completedAt)}
            </span>
          ) : null}

          {/* Execute button — onboarding cards only */}
          {isOnboardingTarget && onExecute && !isExecuting && (
            <button
              type="button"
              aria-label="Execute task"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation()
                onExecute(task)
              }}
              className="text-orion-gold hover:text-orion-gold/80 transition-colors"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
            </button>
          )}
        </div>
      </div>

      {/* Blocked: blocker text */}
      {isBlocked && (
        <p data-testid="blocker-text" className="text-2xs text-orion-error pt-1 pl-4">
          {task.blockedBy ?? 'Blocked'}
        </p>
      )}
      </div>

      {/* Onboarding tooltip — below the card */}
      {showTooltip && (
        <div className="mt-1">
          <OnboardingTooltip
            text="Click ▶ or drag to Executing to start"
            visible={true}
            onDismiss={() => setTooltipDismissed(true)}
          />
        </div>
      )}
    </div>
  )
}

export const TaskCard = React.memo(TaskCardInner)
