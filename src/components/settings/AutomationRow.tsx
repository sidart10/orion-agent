'use client'

/**
 * AutomationRow
 *
 * Compact list-row primitive for the Automations home list view.
 *
 * Grid: schedule-icon | body (title + kind pill + schedule + agent) |
 *       contextual Next/Last/Paused | runs | status dot+label | inline toggle.
 *
 * Derivations come from cron-helpers (getScheduleDescription,
 * formatRelativeTime).
 *
 * @see src/lib/cron-helpers.ts
 */

import { useMemo } from 'react'
import { Clock } from 'lucide-react'
import type { CronJobRecord } from '@/lib/ipc/cron'
import {
  formatRelativeTime,
  getScheduleDescription,
} from '@/lib/cron-helpers'
import { cn } from '@/lib/utils'

// =============================================================================
// Status presentation (success/active = GOLD, never green)
// =============================================================================

type RowStatus = 'active' | 'paused' | 'failing'

const STATUS_STYLES: Record<RowStatus, { dot: string; text: string; label: string }> = {
  active: { dot: 'bg-orion-gold', text: 'text-orion-fg-subtle', label: 'Active' },
  paused: { dot: 'bg-orion-fg-faint', text: 'text-orion-fg-subtle', label: 'Paused' },
  failing: { dot: 'bg-orion-error', text: 'text-orion-error', label: 'Failing' },
}

/**
 * Map a job to the home-list status grouping. Failing wins over enabled/disabled.
 *
 * "failing" uses `consecutiveErrors > 0` — the SAME predicate as the store's
 * `erroring` filter + `summaryStats().erroring` — so the "Needs attention"
 * group, the "Failing" pill count, the status filter, and failure-modal
 * eligibility all agree. (`lastStatus === 'error'` always implies
 * `consecutiveErrors > 0`, since an errored run increments the counter, and
 * `consecutiveErrors >= maxConsecutiveErrors` is itself `> 0`.)
 */
export function getRowStatus(job: CronJobRecord): RowStatus {
  if (job.consecutiveErrors > 0) return 'failing'
  if (!job.enabled) return 'paused'
  return 'active'
}

// =============================================================================
// Props
// =============================================================================

export interface AutomationRowProps {
  job: CronJobRecord
  /** Linked agent slug, if any (rendered as the agent-link chip). */
  agentSlug?: string | null
  /** Navigate to this automation's detail. */
  onOpen: () => void
  /** Enable/disable inline (must NOT navigate — handled with stopPropagation). */
  onToggle: (enabled: boolean) => void
  /** Optional: open the linked agent in Studio. */
  onOpenAgent?: (slug: string) => void
  /**
   * Optional: open the user-invoked failure detail (only wired for failing
   * rows). Clicking the failing status opens the modal WITHOUT navigating —
   * handled with stopPropagation, mirroring the inline toggle.
   */
  onOpenFailure?: () => void
}

// =============================================================================
// Component
// =============================================================================

export function AutomationRow({ job, agentSlug, onOpen, onToggle, onOpenAgent, onOpenFailure }: AutomationRowProps) {
  const status = getRowStatus(job)
  const scheduleDesc = useMemo(() => getScheduleDescription(job), [job])
  const statusStyle = STATUS_STYLES[status]

  // ---- Contextual Next / Last / Paused column ----
  let contextLabel: string
  let contextValue: string
  if (status === 'failing') {
    contextLabel = 'Last run'
    contextValue = job.lastRunAt ? `Failed ${formatRelativeTime(job.lastRunAt)}` : 'Failed'
  } else if (status === 'paused') {
    contextLabel = 'Paused'
    contextValue = formatRelativeTime(job.updatedAt)
  } else {
    contextLabel = 'Next'
    contextValue = job.nextRunAt ? formatRelativeTime(job.nextRunAt) : '—'
  }

  // ---- Runs column (synchronous-only; no fabricated weekly counts) ----
  // Per-run aggregates require a per-job listCronRuns fan-out (not cheap here),
  // so we surface only what the job record carries: the failure count when
  // failing, else a neutral em-dash.
  let runsValue: string
  if (status === 'failing' && job.consecutiveErrors > 0) {
    runsValue = `${job.consecutiveErrors} failed`
  } else {
    runsValue = '—'
  }

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpen()
        }
      }}
      className={cn(
        'group grid items-center gap-3.5 px-4 py-3 cursor-pointer',
        'bg-orion-bg-secondary border border-orion-border rounded-card',
        'transition-colors hover:border-orion-border hover:bg-orion-gold/[0.06]',
        'focus-visible:outline-2 focus-visible:outline-orion-gold focus-visible:outline-offset-2',
        status === 'paused' && 'opacity-60',
      )}
      // Inline grid template (not a Tailwind arbitrary `grid-cols-[…]`) so the
      // compact row layout never depends on the dev-server Tailwind cache
      // regenerating a new arbitrary value — a documented stale-cache gotcha.
      style={{ gridTemplateColumns: '34px 1fr auto auto auto auto' }}
      data-testid="automation-row"
      aria-label={`${job.name} — ${statusStyle.label}`}
    >
      {/* 1. Schedule icon tile */}
      <div className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-card bg-orion-bg-tertiary border border-orion-border text-orion-fg-muted">
        <Clock className="w-[15px] h-[15px]" />
      </div>

      {/* 2. Body: title + kind pill + schedule/condition + agent link */}
      <div className="min-w-0">
        <div className="flex items-baseline gap-2">
          <span className="text-[13.5px] font-medium text-orion-fg truncate">{job.name}</span>
          <span className="shrink-0 px-[7px] py-0.5 text-[9px] font-semibold uppercase tracking-wider rounded-pill bg-orion-bg-tertiary text-orion-fg-subtle">
            Cron
          </span>
        </div>
        <div className="mt-0.5 flex items-center gap-2 text-xs text-orion-fg-muted min-w-0">
          <span className="truncate" title={scheduleDesc}>
            {scheduleDesc}
          </span>
          {agentSlug && (
            <>
              <span className="text-orion-fg-faint shrink-0">&middot;</span>
              {onOpenAgent ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    onOpenAgent(agentSlug)
                  }}
                  className="shrink-0 px-2 py-px text-[11px] rounded-pill bg-orion-bg-tertiary border border-orion-border text-orion-fg-subtle hover:text-orion-fg hover:border-orion-border transition-colors"
                >
                  {agentSlug}
                </button>
              ) : (
                <span className="shrink-0 px-2 py-px text-[11px] rounded-pill bg-orion-bg-tertiary border border-orion-border text-orion-fg-subtle">
                  {agentSlug}
                </span>
              )}
            </>
          )}
        </div>
      </div>

      {/* 3. Contextual Next / Last / Paused */}
      <div className="text-right whitespace-nowrap min-w-[120px]">
        <span className="block text-[9px] font-semibold uppercase tracking-wider text-orion-fg-faint mb-0.5">
          {contextLabel}
        </span>
        <span className="text-[11px] text-orion-fg-muted">{contextValue}</span>
      </div>

      {/* 4. Runs */}
      <div className="text-right whitespace-nowrap min-w-[72px]">
        <span className="block text-[9px] font-semibold uppercase tracking-wider text-orion-fg-faint mb-0.5">
          Runs
        </span>
        <span className="text-[11px] text-orion-fg-muted">{runsValue}</span>
      </div>

      {/* 5. Status dot + label.
          Failing rows expose the user-invoked failure detail here — clicking it
          opens the modal (stopPropagation, so it never navigates), mirroring the
          inline toggle's seam. No auto-pop: the modal opens ONLY on this click. */}
      {status === 'failing' && onOpenFailure ? (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onOpenFailure()
          }}
          className={cn(
            'flex items-center gap-1.5 whitespace-nowrap min-w-[72px] text-[11px] cursor-pointer',
            'rounded-pill px-1.5 py-0.5 -mx-1.5 transition-colors hover:bg-orion-error/10',
            'focus-visible:outline-2 focus-visible:outline-orion-error focus-visible:outline-offset-1',
            statusStyle.text,
          )}
          aria-label={`View failure detail for ${job.name}`}
          data-testid="automation-row-failure-trigger"
        >
          <span className={cn('w-1.5 h-1.5 rounded-dot shrink-0', statusStyle.dot)} />
          {statusStyle.label}
        </button>
      ) : (
        <div className={cn('flex items-center gap-1.5 whitespace-nowrap min-w-[72px] text-[11px]', statusStyle.text)}>
          <span className={cn('w-1.5 h-1.5 rounded-dot shrink-0', statusStyle.dot)} />
          {statusStyle.label}
        </div>
      )}

      {/* 6. Inline enable/disable toggle (stopPropagation — never navigates) */}
      <button
        type="button"
        role="switch"
        aria-checked={job.enabled}
        aria-label={job.enabled ? 'Disable automation' : 'Enable automation'}
        onClick={(e) => {
          e.stopPropagation()
          onToggle(!job.enabled)
        }}
        className={cn(
          'relative h-4 w-7 shrink-0 cursor-pointer rounded-pill border transition-colors',
          job.enabled ? 'bg-orion-gold border-orion-gold' : 'bg-orion-bg-tertiary border-orion-border',
        )}
      >
        <span
          className={cn(
            'absolute top-0.5 left-0.5 h-2.5 w-2.5 rounded-dot bg-orion-bg transition-transform',
            job.enabled ? 'translate-x-3' : 'translate-x-0',
          )}
        />
      </button>
    </div>
  )
}
