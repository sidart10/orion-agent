'use client'

/**
 * AutomationsColumn
 *
 * Standalone wrapper for the Automations view, rendered from the main sidebar.
 * Manages list/detail navigation internally via state (not hash-routing).
 *
 * Reuses AutomationsSection (list) and AutomationSettingsView (detail) from
 * the settings package, passing callback props to override their hash-based
 * navigation.
 */

import { useState, useCallback } from 'react'
import { AutomationsSection } from '@/components/settings/AutomationsSection'
import { AutomationSettingsView } from '@/components/settings/AutomationSettingsView'
import { AutomationFailureDetail } from '@/components/settings/AutomationFailureDetail'
import { RunsView } from '@/components/settings/CronRunHistory'
import { useCronStore } from '@/stores/cronStore'

/** Local-state sub-views (no hash routing): list → detail → runs. */
type AutomationsSubView = 'list' | 'detail' | 'runs'

export function AutomationsColumn() {
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null)
  const [subView, setSubView] = useState<AutomationsSubView>('list')

  // TASK-004: user-invoked failure detail. `failureJobId` is set ONLY by a
  // click on a failing row's status (onOpenFailure) — never auto-set. Held
  // additively alongside the subView nav; rendered as a modal over the list.
  const [failureJobId, setFailureJobId] = useState<string | null>(null)
  const jobs = useCronStore((s) => s.jobs)
  const toggleJob = useCronStore((s) => s.toggleJob)
  const runJobNow = useCronStore((s) => s.runJobNow)
  const failureJob = failureJobId ? jobs.find((j) => j.id === failureJobId) ?? null : null

  const handleOpenFailure = useCallback((jobId: string) => {
    setFailureJobId(jobId)
  }, [])

  const handleCloseFailure = useCallback(() => {
    setFailureJobId(null)
  }, [])

  const handleNavigateToSettings = useCallback((jobId: string) => {
    setSelectedJobId(jobId)
    setSubView('detail')
  }, [])

  const handleBack = useCallback(() => {
    setSelectedJobId(null)
    setSubView('list')
  }, [])

  // TASK-003: open the full Runs viewer for a job from cron-detail's
  // "View all runs →" seam.
  const handleViewAllRuns = useCallback((jobId: string) => {
    setSelectedJobId(jobId)
    setSubView('runs')
  }, [])

  // Back from the Runs viewer returns to the cron-detail for the same job.
  const handleBackToDetail = useCallback(() => {
    setSubView('detail')
  }, [])

  if (selectedJobId && subView === 'runs') {
    return (
      <div className="flex-1 overflow-hidden">
        <RunsView jobId={selectedJobId} onBack={handleBackToDetail} />
      </div>
    )
  }

  if (selectedJobId && subView === 'detail') {
    return (
      <div className="flex-1 overflow-y-auto">
        <AutomationSettingsView
          jobId={selectedJobId}
          onBack={handleBack}
          onViewAllRuns={handleViewAllRuns}
        />
      </div>
    )
  }

  return (
    <div className="flex-1 overflow-y-auto">
      <AutomationsSection
        onNavigateToSettings={handleNavigateToSettings}
        onOpenFailure={handleOpenFailure}
      />
      {failureJob && (
        <AutomationFailureDetail
          job={failureJob}
          open={failureJobId !== null}
          onClose={handleCloseFailure}
          onEdit={() => handleNavigateToSettings(failureJob.id)}
          onDisable={() => {
            void toggleJob(failureJob.id, false)
          }}
          onRetry={() => {
            void runJobNow(failureJob.id)
          }}
        />
      )}
    </div>
  )
}
