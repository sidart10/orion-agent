'use client'

import { useState, useEffect } from 'react'
import { listCronRuns } from '@/lib/ipc/cron'

// =============================================================================
// Types
// =============================================================================

export interface JobHealthStats {
  /** Success rate 0-100, computed from loaded runs */
  successRate: number
  /** Total number of runs loaded */
  totalRuns: number
  /** Error message from the most recent error run, or null */
  lastErrorMessage: string | null
  /** Whether the hook is still fetching run data */
  loading: boolean
}

// =============================================================================
// Hook
// =============================================================================

/**
 * Compute health summary stats from a job's recent run history.
 *
 * Fetches up to 50 recent runs on mount and computes:
 * - successRate (percentage of 'ok' runs, rounded to integer)
 * - lastErrorMessage (from the most recent error run)
 *
 * @param jobId - The cron job ID to fetch runs for
 */
export function useJobHealthStats(jobId: string): JobHealthStats {
  const [stats, setStats] = useState<JobHealthStats>({
    successRate: 0,
    totalRuns: 0,
    lastErrorMessage: null,
    loading: true,
  })

  useEffect(() => {
    let cancelled = false

    async function fetchStats() {
      try {
        const runs = await listCronRuns(jobId, { limit: 50 })

        if (cancelled) return

        const totalRuns = runs.length
        if (totalRuns === 0) {
          setStats({ successRate: 0, totalRuns: 0, lastErrorMessage: null, loading: false })
          return
        }

        const okRuns = runs.filter(r => r.status === 'ok').length
        const successRate = Math.round((okRuns / totalRuns) * 100)
        // listCronRuns returns runs newest-first; .find() picks the most recent error
        const lastErrorMessage = runs.find(r => r.status === 'error')?.error ?? null

        setStats({ successRate, totalRuns, lastErrorMessage, loading: false })
      } catch {
        if (!cancelled) {
          setStats({ successRate: 0, totalRuns: 0, lastErrorMessage: null, loading: false })
        }
      }
    }

    fetchStats()

    return () => {
      cancelled = true
    }
  }, [jobId])

  return stats
}
