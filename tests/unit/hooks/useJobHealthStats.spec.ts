/**
 * Tests for useJobHealthStats hook
 *
 * Verifies:
 * - Loading state on mount
 * - Success rate computation from run history
 * - lastErrorMessage extraction from most recent error run
 * - Edge cases: no runs, all errors, all successes
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { useJobHealthStats } from '@/hooks/useJobHealthStats'
import type { CronRunRecord } from '@/lib/ipc/cron'

// Mock the IPC module
vi.mock('@/lib/ipc/cron', () => ({
  listCronRuns: vi.fn(),
}))

import { listCronRuns } from '@/lib/ipc/cron'
const mockListCronRuns = vi.mocked(listCronRuns)

function makeRun(overrides: Partial<CronRunRecord> = {}): CronRunRecord {
  return {
    id: `run-${Math.random().toString(36).slice(2, 8)}`,
    jobId: 'job-1',
    startedAt: '2026-02-19T10:00:00Z',
    completedAt: '2026-02-19T10:00:05Z',
    status: 'ok',
    error: null,
    durationMs: 5000,
    sdkSessionId: null,
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    summary: null,
    createdAt: '2026-02-19T10:00:00Z',
    ...overrides,
  }
}

describe('useJobHealthStats', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('returns loading state initially', () => {
    // Never resolve so we stay in loading state
    mockListCronRuns.mockReturnValue(new Promise(() => {}))

    const { result } = renderHook(() => useJobHealthStats('job-1'))

    expect(result.current.loading).toBe(true)
    expect(result.current.successRate).toBe(0)
    expect(result.current.totalRuns).toBe(0)
    expect(result.current.lastErrorMessage).toBeNull()
  })

  it('computes 100% success rate when all runs succeed', async () => {
    const runs = [makeRun(), makeRun(), makeRun(), makeRun(), makeRun()]
    mockListCronRuns.mockResolvedValue(runs)

    const { result } = renderHook(() => useJobHealthStats('job-1'))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(result.current.successRate).toBe(100)
    expect(result.current.totalRuns).toBe(5)
    expect(result.current.lastErrorMessage).toBeNull()
  })

  it('computes 0% success rate when all runs fail', async () => {
    const runs = [
      makeRun({ status: 'error', error: 'Network timeout' }),
      makeRun({ status: 'error', error: 'API key expired' }),
      makeRun({ status: 'error', error: 'Rate limited' }),
    ]
    mockListCronRuns.mockResolvedValue(runs)

    const { result } = renderHook(() => useJobHealthStats('job-1'))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(result.current.successRate).toBe(0)
    expect(result.current.totalRuns).toBe(3)
  })

  it('computes mixed success rate with Math.round', async () => {
    // 2 ok + 1 error = 66.666...% -> should round to 67
    const runs = [
      makeRun({ status: 'ok' }),
      makeRun({ status: 'ok' }),
      makeRun({ status: 'error', error: 'fail' }),
    ]
    mockListCronRuns.mockResolvedValue(runs)

    const { result } = renderHook(() => useJobHealthStats('job-1'))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(result.current.successRate).toBe(67)
    expect(result.current.totalRuns).toBe(3)
  })

  it('extracts lastErrorMessage from the most recent error run', async () => {
    // Runs are reverse chronological, so first error in array is most recent
    const runs = [
      makeRun({ status: 'ok' }),
      makeRun({ status: 'error', error: 'Most recent error' }),
      makeRun({ status: 'error', error: 'Older error' }),
      makeRun({ status: 'ok' }),
    ]
    mockListCronRuns.mockResolvedValue(runs)

    const { result } = renderHook(() => useJobHealthStats('job-1'))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(result.current.lastErrorMessage).toBe('Most recent error')
  })

  it('returns null lastErrorMessage when no errors exist', async () => {
    const runs = [makeRun({ status: 'ok' }), makeRun({ status: 'ok' })]
    mockListCronRuns.mockResolvedValue(runs)

    const { result } = renderHook(() => useJobHealthStats('job-1'))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(result.current.lastErrorMessage).toBeNull()
  })

  it('handles empty run list (no runs)', async () => {
    mockListCronRuns.mockResolvedValue([])

    const { result } = renderHook(() => useJobHealthStats('job-1'))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(result.current.successRate).toBe(0)
    expect(result.current.totalRuns).toBe(0)
    expect(result.current.lastErrorMessage).toBeNull()
  })

  it('handles fetch error gracefully', async () => {
    mockListCronRuns.mockRejectedValue(new Error('IPC failed'))

    const { result } = renderHook(() => useJobHealthStats('job-1'))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    // Should return safe defaults on error
    expect(result.current.successRate).toBe(0)
    expect(result.current.totalRuns).toBe(0)
    expect(result.current.lastErrorMessage).toBeNull()
  })

  it('fetches with limit 50 and jobId', async () => {
    mockListCronRuns.mockResolvedValue([])

    renderHook(() => useJobHealthStats('job-xyz'))

    await waitFor(() => {
      expect(mockListCronRuns).toHaveBeenCalledWith('job-xyz', { limit: 50 })
    })
  })

  it('counts skipped and timeout runs as non-ok', async () => {
    // 1 ok, 1 skipped, 1 timeout = 1/3 = 33%
    const runs = [
      makeRun({ status: 'ok' }),
      makeRun({ status: 'skipped' }),
      makeRun({ status: 'timeout' }),
    ]
    mockListCronRuns.mockResolvedValue(runs)

    const { result } = renderHook(() => useJobHealthStats('job-1'))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(result.current.successRate).toBe(33)
    expect(result.current.totalRuns).toBe(3)
  })

  it('refetches when jobId changes', async () => {
    mockListCronRuns.mockResolvedValue([makeRun()])

    const { rerender } = renderHook(
      ({ jobId }) => useJobHealthStats(jobId),
      { initialProps: { jobId: 'job-1' } },
    )

    await waitFor(() => {
      expect(mockListCronRuns).toHaveBeenCalledWith('job-1', { limit: 50 })
    })

    mockListCronRuns.mockClear()
    mockListCronRuns.mockResolvedValue([makeRun({ status: 'error', error: 'err' })])

    rerender({ jobId: 'job-2' })

    await waitFor(() => {
      expect(mockListCronRuns).toHaveBeenCalledWith('job-2', { limit: 50 })
    })
  })
})
