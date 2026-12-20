/**
 * AutomationsSection
 *
 * The Automations home (list dashboard). Grouped compact rows + honest stat
 * sentence + count-bearing filter pills + chat-creation coaching hint.
 *
 * Composes: AutomationStatSentence + AutomationFilters + grouped AutomationRow[].
 * Clicking a row navigates to the full-page detail (via onNavigateToSettings →
 * selectedJobId in AutomationsColumn). Create/edit stay chat-based.
 *
 * State: useCronStore (Zustand) + useCronEvents (Tauri event subscription)
 *
 * @see src/stores/cronStore.ts
 * @see src/hooks/useCronEvents.ts
 */

'use client'

import { useState, useEffect, useMemo, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { useShallow } from 'zustand/react/shallow'
import { AlertTriangle } from 'lucide-react'
import { createSession } from '@/lib/ipc/conversation'
import { useCronStore } from '@/stores/cronStore'
import { useCronEvents } from '@/hooks/useCronEvents'
import { useSessionStore } from '@/stores/sessionStore'
import { usePendingPromptStore } from '@/stores/pendingPromptStore'
import { RECENT_SESSIONS_LIMIT } from '@/hooks/useSessionLoader'
import { logger } from '@/lib/logger'
import { Button } from '@/components/ui/button'
import type { CronJobRecord } from '@/lib/ipc/cron'
import { AutomationStatSentence } from './CronSummaryBar'
import { AutomationFilters, type SortKey, type FilterCounts } from './AutomationFilters'
import { AutomationRow, getRowStatus } from './AutomationRow'

// =============================================================================
// Chat-creation coaching hint (the AI-WITH-YOU seam — always reachable)
// =============================================================================

function CoachingHint({ onExample }: { onExample: () => void }) {
  return (
    <div
      className="mt-8 px-5 py-4 border border-dashed border-orion-border rounded-card text-center text-[12.5px] leading-relaxed text-orion-fg-subtle"
      data-testid="automations-coaching-hint"
    >
      Don&rsquo;t see the automation you want? Describe it in a chat and Orion will set it up &mdash;{' '}
      <button
        type="button"
        onClick={onExample}
        className="text-orion-gold hover:underline cursor-pointer"
      >
        &ldquo;every Friday at 5 send me a summary of the week&rsquo;s decisions&rdquo;
      </button>{' '}
      works.
    </div>
  )
}

// =============================================================================
// Loading Skeleton
// =============================================================================

function RowSkeleton() {
  return (
    <div className="border border-orion-border rounded-card px-4 py-3 animate-pulse" data-testid="row-skeleton">
      <div className="flex items-center gap-3.5">
        <div className="w-[34px] h-[34px] rounded-card bg-orion-bg-tertiary" />
        <div className="flex-1 space-y-2">
          <div className="h-3.5 w-40 bg-orion-bg-tertiary" />
          <div className="h-3 w-64 bg-orion-bg-tertiary" />
        </div>
        <div className="h-3 w-16 bg-orion-bg-tertiary" />
      </div>
    </div>
  )
}

// =============================================================================
// Grouped section (uppercase label + whitespace; NO hairline dividers)
// =============================================================================

function GroupSection({
  label,
  count,
  children,
}: {
  label: string
  count: number
  children: React.ReactNode
}) {
  return (
    <div className="mb-6">
      <div className="mb-3 flex items-baseline gap-3 text-[10px] font-semibold uppercase tracking-wider text-orion-fg-subtle">
        {label}
        <span className="text-[11px] font-normal tracking-normal text-orion-fg-subtle">{count}</span>
      </div>
      <div className="flex flex-col gap-1">{children}</div>
    </div>
  )
}

// =============================================================================
// Main Component
// =============================================================================

interface AutomationsSectionProps {
  /** Optional callback to navigate to job settings (overrides hash-based routing) */
  onNavigateToSettings?: (jobId: string) => void
  /**
   * Optional callback to open the user-invoked failure detail for a failing
   * job. Wired onto the "Needs attention" rows only; opening is user-invoked.
   */
  onOpenFailure?: (jobId: string) => void
}

export function AutomationsSection({ onNavigateToSettings, onOpenFailure }: AutomationsSectionProps = {}) {
  // Store state
  const jobs = useCronStore(useShallow((s) => s.filteredJobs()))
  const allJobs = useCronStore((s) => s.jobs)
  const stats = useCronStore(useShallow((s) => s.summaryStats()))
  const loading = useCronStore((s) => s.loading)
  const error = useCronStore((s) => s.error)
  const loadJobs = useCronStore((s) => s.loadJobs)
  const toggleJob = useCronStore((s) => s.toggleJob)

  // Navigation
  const router = useRouter()
  const setPendingPrompt = usePendingPromptStore((s) => s.setPending)

  // Local UI state
  const [sortKey, setSortKey] = useState<SortKey>('nextRun')

  // Subscribe to real-time cron events
  useCronEvents()

  // Load on mount
  useEffect(() => {
    loadJobs()
  }, [loadJobs])

  // Handlers
  const handleToggle = useCallback(
    (jobId: string, enabled: boolean) => {
      toggleJob(jobId, enabled)
    },
    [toggleJob],
  )

  // Navigate to chat with a pending prompt for automation creation/editing
  const navigateToChat = useCallback(
    async (prompt: { message: string; automationContext?: { jobId: string; name: string; config: string } }) => {
      try {
        const { sessionId: newSessionId, conversationId } = await createSession('adhoc')
        const newSession = {
          id: newSessionId,
          displayName: prompt.automationContext ? `Edit: ${prompt.automationContext.name}` : 'Automation Setup',
          type: 'adhoc' as const,
          lastActive: new Date().toISOString(),
          messageCount: 0,
          conversationId,
          messages: [],
        }

        // Set pending prompt AFTER session creation succeeds
        setPendingPrompt(prompt)

        const store = useSessionStore.getState()
        store.setActiveSession(newSession)

        // Update sidebar to show new session
        const { messages: _messages, ...metadataOnly } = newSession
        store.setRecentSessions([
          metadataOnly,
          ...(store.recentSessions || []).filter((s) => s.id !== newSessionId).slice(0, RECENT_SESSIONS_LIMIT - 1),
        ])

        router.push('/')
      } catch (err) {
        logger.error('Failed to create session for automation:', err)
        // Don't navigate on failure — show error toast instead
        const { toast } = await import('sonner')
        toast.error('Failed to start automation session')
      }
    },
    [setPendingPrompt, router],
  )

  const handleAddNew = useCallback(() => {
    navigateToChat({ message: `/create-automation` })
  }, [navigateToChat])

  const handleExampleHint = useCallback(() => {
    navigateToChat({
      message: `/create-automation\n\nevery Friday at 5 send me a summary of the week's decisions`,
    })
  }, [navigateToChat])

  const handleOpen = useCallback(
    (jobId: string) => {
      if (onNavigateToSettings) {
        onNavigateToSettings(jobId)
      } else {
        window.history.replaceState(null, '', `#automations/settings/${jobId}`)
        window.dispatchEvent(new HashChangeEvent('hashchange'))
      }
    },
    [onNavigateToSettings],
  )

  // Filter counts (computed from the full job set, independent of active filter)
  const counts: FilterCounts = useMemo(
    () => ({
      all: stats.total,
      active: stats.active,
      paused: stats.paused,
      failing: stats.erroring,
    }),
    [stats],
  )

  // Sort the store's status+search-filtered list.
  const visibleJobs = useMemo(() => {
    const sorted = [...jobs]
    switch (sortKey) {
      case 'name':
        sorted.sort((a, b) => a.name.localeCompare(b.name))
        break
      case 'lastRun':
        sorted.sort((a, b) => {
          const at = a.lastRunAt ? new Date(a.lastRunAt).getTime() : 0
          const bt = b.lastRunAt ? new Date(b.lastRunAt).getTime() : 0
          return bt - at // most recent first
        })
        break
      case 'errors':
        sorted.sort((a, b) => b.consecutiveErrors - a.consecutiveErrors)
        break
      case 'nextRun':
      default:
        sorted.sort((a, b) => {
          const at = a.nextRunAt ? new Date(a.nextRunAt).getTime() : Infinity
          const bt = b.nextRunAt ? new Date(b.nextRunAt).getTime() : Infinity
          return at - bt // soonest first
        })
    }
    return sorted
  }, [jobs, sortKey])

  // Group into Needs attention / Active / Paused (failing wins over enabled state)
  const groups = useMemo(() => {
    const failing: CronJobRecord[] = []
    const active: CronJobRecord[] = []
    const paused: CronJobRecord[] = []
    for (const job of visibleJobs) {
      const status = getRowStatus(job)
      if (status === 'failing') failing.push(job)
      else if (status === 'paused') paused.push(job)
      else active.push(job)
    }
    return { failing, active, paused }
  }, [visibleJobs])

  // Error state
  if (error) {
    return (
      <div className="py-4 px-4 border border-orion-error/50" data-testid="automations-error">
        <div className="flex items-center gap-2 text-orion-error">
          <AlertTriangle className="w-4 h-4" />
          <p className="text-sm">{error}</p>
        </div>
      </div>
    )
  }

  return (
    <div className="max-w-[1000px] mx-auto px-12 py-12" data-testid="automations-section">
      {/* Page header — Cardo H1 + honest stat sentence + New action */}
      <div
        className="flex items-end justify-between gap-5 mb-7 pb-5 border-b border-orion-border"
        data-testid="automations-header"
      >
        <div className="min-w-0">
          <h1 className="font-serif text-[32px] leading-tight text-orion-fg mb-2">Automations</h1>
          <AutomationStatSentence />
        </div>
        <Button onClick={handleAddNew} className="shrink-0" aria-label="New automation" data-testid="add-automation-btn">
          New automation
        </Button>
      </div>

      {/* Filters */}
      {allJobs.length > 0 && (
        <div className="mb-6">
          <AutomationFilters sortKey={sortKey} onSortChange={setSortKey} counts={counts} />
        </div>
      )}

      {/* Content */}
      {loading ? (
        <div className="flex flex-col gap-1" data-testid="automations-loading">
          <RowSkeleton />
          <RowSkeleton />
          <RowSkeleton />
        </div>
      ) : allJobs.length === 0 ? (
        <div data-testid="automations-empty">
          <p className="text-sm text-orion-fg-muted text-center py-8">
            No automations yet. Schedule recurring AI tasks.
          </p>
          <CoachingHint onExample={handleExampleHint} />
        </div>
      ) : visibleJobs.length === 0 ? (
        <div className="py-8 text-center" data-testid="automations-no-results">
          <p className="text-sm text-orion-fg-muted">No automations match the current filters.</p>
        </div>
      ) : (
        <div data-testid="automations-list">
          {groups.failing.length > 0 && (
            <GroupSection label="Needs attention" count={groups.failing.length}>
              {groups.failing.map((job) => (
                <AutomationRow
                  key={job.id}
                  job={job}
                  onOpen={() => handleOpen(job.id)}
                  onToggle={(enabled) => handleToggle(job.id, enabled)}
                  onOpenFailure={onOpenFailure ? () => onOpenFailure(job.id) : undefined}
                />
              ))}
            </GroupSection>
          )}

          {groups.active.length > 0 && (
            <GroupSection label="Active" count={groups.active.length}>
              {groups.active.map((job) => (
                <AutomationRow
                  key={job.id}
                  job={job}
                  onOpen={() => handleOpen(job.id)}
                  onToggle={(enabled) => handleToggle(job.id, enabled)}
                />
              ))}
            </GroupSection>
          )}

          {groups.paused.length > 0 && (
            <GroupSection label="Paused" count={groups.paused.length}>
              {groups.paused.map((job) => (
                <AutomationRow
                  key={job.id}
                  job={job}
                  onOpen={() => handleOpen(job.id)}
                  onToggle={(enabled) => handleToggle(job.id, enabled)}
                />
              ))}
            </GroupSection>
          )}

          <CoachingHint onExample={handleExampleHint} />
        </div>
      )}
    </div>
  )
}
