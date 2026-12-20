'use client'

/**
 * AutomationStatSentence
 *
 * The honest single-line stat sentence for the Automations home, replacing the
 * old 4-card stat grid:
 *
 *   "Background agents that run on a schedule or react to events.
 *    N automations · X active · Y paused · Z failing."
 *
 * NOTE: the mockup also shows "· W runs this week." — OMITTED here because no
 * cheap aggregate weekly-runs selector exists (cron_runs is per-job, fetched
 * async via listCronRuns). Per the grounding rule we show only real counts
 * rather than fabricate a number.
 *
 * @see src/stores/cronStore.ts — summaryStats()
 */

import { useShallow } from 'zustand/react/shallow'
import { useCronStore } from '@/stores/cronStore'

export function AutomationStatSentence() {
  const stats = useCronStore(useShallow((s) => s.summaryStats()))

  if (stats.total === 0) return null

  return (
    <p
      className="text-[13.5px] text-orion-fg-muted max-w-[620px]"
      data-testid="automation-stat-sentence"
    >
      Background agents that run on a schedule or react to events.{' '}
      <strong className="font-medium text-orion-fg">
        {stats.total} {stats.total === 1 ? 'automation' : 'automations'}
      </strong>{' '}
      &middot; {stats.active} active &middot; {stats.paused} paused &middot;{' '}
      {stats.erroring} failing.
    </p>
  )
}
