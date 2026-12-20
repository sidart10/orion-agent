/**
 * WorkflowProgress Component
 *
 * Data-driven CCW workflow progress renderer. Replaces TodoPanel in the
 * ContextSidebar when a workflow is active. Reads generic fields from
 * the CCW event payload — does NOT branch on workflow type.
 *
 * Event normalization handles polymorphic payloads:
 * - Queue events nest status/items under `state`
 * - Loop LOOP_COMPLETED uses `finalStatus` instead of `status`
 * - Loop LOOP_STEP_COMPLETED has no status field at all
 */

import { useEffect, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import { Icon } from '@iconify/react'

// ─── Types ───────────────────────────────────────────────────────────────────

export interface WorkflowProgressProps {
  event: {
    type: string
    timestamp: number
    [key: string]: unknown
  }
  /** Called when auto-dismiss completes (workflow finished + delay elapsed) */
  onDismiss?: () => void
}

interface NormalizedEvent {
  status: string
  items: Array<{ id: string; status: string; [key: string]: unknown }> | undefined
  nodeStates: Record<string, { status: string; startedAt?: string; completedAt?: string; error?: string }> | undefined
  error: string | undefined
  label: string | undefined
  currentAction: string | undefined
  currentIteration: number | undefined
  currentCliStep: number | undefined
  raw: WorkflowProgressProps['event']
}

// ─── Status colors (orion tokens only) ───────────────────────────────────────

const STATUS_COLORS: Record<string, { bar: string; text: string; dot: string }> = {
  running:   { bar: 'bg-orion-gold',    text: 'text-orion-gold',    dot: 'bg-orion-gold' },
  paused:    { bar: 'bg-orion-warning',  text: 'text-orion-warning',  dot: 'bg-orion-warning' },
  completed: { bar: 'bg-orion-success',  text: 'text-orion-success',  dot: 'bg-orion-success' },
  failed:    { bar: 'bg-orion-error',    text: 'text-orion-error',    dot: 'bg-orion-error' },
}

const DEFAULT_COLORS = { bar: 'bg-orion-gold', text: 'text-orion-gold', dot: 'bg-orion-gold' }

// ─── Step status rendering ───────────────────────────────────────────────────

const STEP_STATUS_MAP: Record<string, 'completed' | 'running' | 'pending' | 'failed' | 'skipped'> = {
  completed: 'completed',
  running: 'running',
  in_progress: 'running',
  executing: 'running',
  pending: 'pending',
  queued: 'pending',
  failed: 'failed',
  skipped: 'skipped',
  cancelled: 'skipped',
}

function normalizeStepStatus(status: string): 'completed' | 'running' | 'pending' | 'failed' | 'skipped' {
  return STEP_STATUS_MAP[status] ?? 'pending'
}

// ─── Event normalization ─────────────────────────────────────────────────────

/** Normalize polymorphic CCW events into a flat shape the renderer can consume */
export function normalizeCcwEvent(event: WorkflowProgressProps['event']): NormalizedEvent {
  const state = event.state as Record<string, unknown> | undefined
  const status = (event.status ?? event.finalStatus ?? state?.status ?? 'unknown') as string
  const rawItems = (event.items ?? state?.items) as Array<{ id: string; status: string }> | undefined
  const rawNodeStates = event.nodeStates as NormalizedEvent['nodeStates'] | undefined
  const error = (event.error ?? state?.error) as string | undefined
  const label = event.label as string | undefined
  const currentAction = event.currentAction as string | undefined
  const currentIteration = event.currentIteration as number | undefined
  const currentCliStep = event.currentCliStep as number | undefined

  return { status, items: rawItems, nodeStates: rawNodeStates, error, label, currentAction, currentIteration, currentCliStep, raw: event }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Derive step list from whichever field is present (nodeStates or items) */
function getSteps(norm: NormalizedEvent): Array<{ id: string; status: string; label?: string; durationMs?: number; startedAt?: string }> {
  if (norm.nodeStates) {
    return Object.entries(norm.nodeStates).map(([id, node]) => ({
      id,
      status: node.status,
      startedAt: node.startedAt,
      durationMs: node.startedAt && node.completedAt
        ? new Date(node.completedAt).getTime() - new Date(node.startedAt).getTime()
        : undefined,
    }))
  }
  if (norm.items) {
    return norm.items.map((item) => ({
      id: item.id,
      status: item.status,
      label: (item as Record<string, unknown>).label as string | undefined,
      durationMs: (item as Record<string, unknown>).durationMs as number | undefined,
    }))
  }
  return []
}

function formatDuration(ms: number): string {
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  const remainingSeconds = seconds % 60
  return `${minutes}m ${remainingSeconds.toString().padStart(2, '0')}s`
}

function isTerminalStatus(status: string): boolean {
  return status === 'completed' || status === 'failed'
}

/** Whether a CCW event represents an active (non-dismissed) workflow */
export function isActiveWorkflow(event: { type: string; timestamp: number; [key: string]: unknown }): boolean {
  const norm = normalizeCcwEvent(event)
  // Failed workflows always show (persist until next event / conversation switch)
  if (norm.status === 'failed') return true
  // Completed workflows are active briefly (auto-dismiss handles the delay)
  // Non-terminal statuses are always active
  return !isTerminalStatus(norm.status) || norm.status === 'completed'
}

// ─── Component ───────────────────────────────────────────────────────────────

export function WorkflowProgress({ event, onDismiss }: WorkflowProgressProps) {
  const norm = normalizeCcwEvent(event)
  const colors = STATUS_COLORS[norm.status] ?? DEFAULT_COLORS
  const steps = getSteps(norm)

  const completedCount = steps.filter((s) => normalizeStepStatus(s.status) === 'completed').length
  const totalCount = steps.length
  const progressPercent = totalCount === 0 ? 0 : Math.round((completedCount / totalCount) * 100)

  // Auto-dismiss on completion (5s delay)
  const [dismissed, setDismissed] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const onDismissRef = useRef(onDismiss)
  useEffect(() => { onDismissRef.current = onDismiss }, [onDismiss])

  useEffect(() => {
    if (norm.status === 'completed') {
      timerRef.current = setTimeout(() => {
        setDismissed(true)
        onDismissRef.current?.()
      }, 5000)
    } else {
      // Reset if status changes away from completed
      setDismissed(false)
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [norm.status])

  if (dismissed) return null

  return (
    <div data-testid="workflow-progress">
      {/* Header */}
      <div className="flex items-center justify-between mb-3">
        <h4 className="text-orion-xs font-bold text-orion-fg-muted uppercase tracking-[0.15em]">
          Workflow
        </h4>
        <div className="flex items-center gap-1.5">
          <span className={cn('w-1.5 h-1.5', colors.dot, norm.status === 'running' && 'animate-pulse')} />
          <span className={cn('text-orion-xs capitalize', colors.text)}>
            {norm.status}
          </span>
        </div>
      </div>

      {/* Workflow label */}
      {norm.label && (
        <p className="text-[13px] font-medium text-orion-fg font-serif mb-2">
          {norm.label}
        </p>
      )}

      {/* Progress bar (only if steps available) */}
      {totalCount > 0 && (
        <>
          <div className="h-1 bg-orion-border mb-1">
            <div
              data-testid="workflow-progress-bar"
              className={cn('h-full transition-all duration-300', colors.bar)}
              style={{ width: `${progressPercent}%` }}
            />
          </div>
          <p className="text-orion-2xs text-orion-fg-muted mb-3">
            {completedCount} of {totalCount} steps
          </p>
        </>
      )}

      {/* Loop iteration info (no step list available) */}
      {norm.currentIteration !== undefined && totalCount === 0 && (
        <p className="text-orion-2xs text-orion-fg-muted mb-3">
          Iteration {norm.currentIteration}
          {norm.currentCliStep !== undefined && <>, step {norm.currentCliStep}</>}
        </p>
      )}

      {/* Step list */}
      {steps.length > 0 && (
        <div className="flex flex-col gap-1">
          {steps.map((step) => {
            const stepNorm = normalizeStepStatus(step.status)
            return (
              <div
                key={step.id}
                data-testid={`workflow-step-${step.id}`}
                className={cn(
                  'flex items-start gap-2 py-1',
                  stepNorm === 'running' && 'border-l-2 border-orion-gold pl-2',
                  stepNorm === 'completed' && 'opacity-60',
                )}
              >
                {/* Status icon */}
                <StepIcon status={stepNorm} />

                {/* Label + duration */}
                <span
                  className={cn(
                    'text-orion-2xs leading-tight flex-1',
                    stepNorm === 'running' && 'text-orion-fg font-medium',
                    stepNorm === 'pending' && 'text-orion-fg-muted',
                    stepNorm === 'completed' && 'text-orion-fg-muted line-through',
                    stepNorm === 'failed' && 'text-orion-error',
                    stepNorm === 'skipped' && 'text-orion-fg-muted opacity-40',
                  )}
                >
                  {step.label ?? step.id}
                </span>

                {step.durationMs !== undefined && (
                  <span className="text-[9px] text-orion-fg-subtle tabular-nums shrink-0">
                    {formatDuration(step.durationMs)}
                  </span>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* Error detail */}
      {norm.error && (
        <p className="text-orion-2xs text-orion-error mt-2">
          {norm.error}
        </p>
      )}

      {/* Current action hint */}
      {norm.currentAction && (
        <>
          <div className="h-px bg-orion-border-muted my-2" />
          <p className="text-[9px] text-orion-fg-subtle">
            {norm.currentAction}
          </p>
        </>
      )}
    </div>
  )
}

// ─── Step Icon Sub-component ─────────────────────────────────────────────────

function StepIcon({ status }: { status: 'completed' | 'running' | 'pending' | 'failed' | 'skipped' }) {
  switch (status) {
    case 'completed':
      return (
        <span className="shrink-0">
          <Icon icon="lucide:check" className="w-3.5 h-3.5 mt-0.5 text-orion-success" />
        </span>
      )
    case 'running':
      return (
        <span className="shrink-0">
          <Icon icon="lucide:loader-2" className="w-3.5 h-3.5 mt-0.5 text-orion-gold animate-spin" />
        </span>
      )
    case 'failed':
      return (
        <span className="shrink-0">
          <Icon icon="lucide:x" className="w-3.5 h-3.5 mt-0.5 text-orion-error" />
        </span>
      )
    case 'skipped':
      return (
        <span className="shrink-0">
          <Icon icon="lucide:minus" className="w-3.5 h-3.5 mt-0.5 text-orion-fg-muted" />
        </span>
      )
    default: // pending
      return (
        <div className="w-3.5 h-3.5 mt-0.5 border border-orion-border shrink-0" />
      )
  }
}
