/**
 * CronRunHistory Component Tests
 *
 * Tests for the per-job run history viewer.
 * Covers:
 * - Loading state
 * - Empty state
 * - Run list rendering (status badges, duration, cost)
 * - Error display for failed runs
 * - Load more pagination
 * - Close button
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CronRunHistory } from '@/components/settings/CronRunHistory'
import type { CronRunRecord } from '@/lib/ipc/cron'

// =============================================================================
// Mocks
// =============================================================================

const mockListCronRuns = vi.fn()

vi.mock('@/lib/ipc/cron', () => ({
  listCronRuns: (...args: unknown[]) => mockListCronRuns(...args),
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
  },
}))

// =============================================================================
// Test Data
// =============================================================================

function makeRun(overrides: Partial<CronRunRecord> = {}): CronRunRecord {
  return {
    id: 'crun_test001',
    jobId: 'cjob_test001',
    startedAt: '2026-02-09T09:00:00Z',
    completedAt: '2026-02-09T09:00:12Z',
    status: 'ok',
    error: null,
    durationMs: 12300,
    sdkSessionId: 'sess_abc',
    inputTokens: 1500,
    outputTokens: 500,
    costUsd: '0.003',
    summary: 'Completed daily review',
    createdAt: '2026-02-09T09:00:00Z',
    ...overrides,
  }
}

const sampleRuns: CronRunRecord[] = [
  makeRun({ id: 'crun_001', startedAt: '2026-02-09T09:00:00Z', durationMs: 12300, costUsd: '0.003' }),
  makeRun({ id: 'crun_002', startedAt: '2026-02-08T09:00:00Z', durationMs: 8700, costUsd: '0.002' }),
  makeRun({
    id: 'crun_003',
    startedAt: '2026-02-07T09:00:00Z',
    status: 'error',
    error: 'Connection timeout',
    durationMs: null,
    costUsd: null,
  }),
]

// =============================================================================
// Tests
// =============================================================================

describe('CronRunHistory', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockListCronRuns.mockResolvedValue(sampleRuns)
  })

  // ---------------------------------------------------------------------------
  // Loading & Empty States
  // ---------------------------------------------------------------------------

  it('shows loading text initially', () => {
    // Make the promise hang
    mockListCronRuns.mockReturnValue(new Promise(() => {}))

    render(
      <CronRunHistory jobId="cjob_test001" jobName="Morning Briefing" onClose={vi.fn()} />,
    )

    expect(screen.getByText('Loading runs...')).toBeInTheDocument()
  })

  it('shows empty state when no runs exist', async () => {
    mockListCronRuns.mockResolvedValue([])

    render(
      <CronRunHistory jobId="cjob_test001" jobName="Morning Briefing" onClose={vi.fn()} />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('run-history-empty')).toBeInTheDocument()
    })
    expect(screen.getByText('No runs yet')).toBeInTheDocument()
  })

  // ---------------------------------------------------------------------------
  // Run List Rendering
  // ---------------------------------------------------------------------------

  it('renders the job name in the header', async () => {
    render(
      <CronRunHistory jobId="cjob_test001" jobName="Morning Briefing" onClose={vi.fn()} />,
    )

    await waitFor(() => {
      expect(screen.getByText('Run History: Morning Briefing')).toBeInTheDocument()
    })
  })

  it('renders run rows for each run', async () => {
    render(
      <CronRunHistory jobId="cjob_test001" jobName="Morning Briefing" onClose={vi.fn()} />,
    )

    await waitFor(() => {
      const rows = screen.getAllByTestId('run-row')
      expect(rows).toHaveLength(3)
    })
  })

  it('renders status badges', async () => {
    render(
      <CronRunHistory jobId="cjob_test001" jobName="Morning Briefing" onClose={vi.fn()} />,
    )

    await waitFor(() => {
      const badges = screen.getAllByTestId('run-status-badge')
      expect(badges).toHaveLength(3)
    })
  })

  it('shows error message for failed runs', async () => {
    render(
      <CronRunHistory jobId="cjob_test001" jobName="Morning Briefing" onClose={vi.fn()} />,
    )

    await waitFor(() => {
      expect(screen.getByText('Connection timeout')).toBeInTheDocument()
    })
  })

  it('shows cost for successful runs', async () => {
    render(
      <CronRunHistory jobId="cjob_test001" jobName="Morning Briefing" onClose={vi.fn()} />,
    )

    await waitFor(() => {
      expect(screen.getByText('$0.0030')).toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // Close Button
  // ---------------------------------------------------------------------------

  it('calls onClose when close button is clicked', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()

    render(
      <CronRunHistory jobId="cjob_test001" jobName="Morning Briefing" onClose={onClose} />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('close-run-history')).toBeInTheDocument()
    })

    await user.click(screen.getByTestId('close-run-history'))
    expect(onClose).toHaveBeenCalledOnce()
  })

  // ---------------------------------------------------------------------------
  // Pagination
  // ---------------------------------------------------------------------------

  it('shows "Load More" when result count equals page size', async () => {
    // Return exactly 20 results (PAGE_SIZE) to trigger "has more"
    const fullPage = Array.from({ length: 20 }, (_, i) =>
      makeRun({ id: `crun_${String(i).padStart(3, '0')}` }),
    )
    mockListCronRuns.mockResolvedValue(fullPage)

    render(
      <CronRunHistory jobId="cjob_test001" jobName="Morning Briefing" onClose={vi.fn()} />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('load-more-runs')).toBeInTheDocument()
    })
  })

  it('does not show "Load More" when results are fewer than page size', async () => {
    render(
      <CronRunHistory jobId="cjob_test001" jobName="Morning Briefing" onClose={vi.fn()} />,
    )

    await waitFor(() => {
      expect(screen.getAllByTestId('run-row')).toHaveLength(3)
    })

    expect(screen.queryByTestId('load-more-runs')).not.toBeInTheDocument()
  })

  it('loads more runs when Load More is clicked', async () => {
    const user = userEvent.setup()
    const fullPage = Array.from({ length: 20 }, (_, i) =>
      makeRun({ id: `crun_${String(i).padStart(3, '0')}` }),
    )
    mockListCronRuns
      .mockResolvedValueOnce(fullPage)
      .mockResolvedValueOnce([makeRun({ id: 'crun_extra' })])

    render(
      <CronRunHistory jobId="cjob_test001" jobName="Morning Briefing" onClose={vi.fn()} />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('load-more-runs')).toBeInTheDocument()
    })

    await user.click(screen.getByTestId('load-more-runs'))

    await waitFor(() => {
      expect(mockListCronRuns).toHaveBeenCalledTimes(2)
      expect(mockListCronRuns).toHaveBeenLastCalledWith('cjob_test001', { limit: 20, offset: 20 })
    })
  })

  // ---------------------------------------------------------------------------
  // IPC integration
  // ---------------------------------------------------------------------------

  it('calls listCronRuns with correct jobId on mount', async () => {
    render(
      <CronRunHistory jobId="cjob_test001" jobName="Morning Briefing" onClose={vi.fn()} />,
    )

    await waitFor(() => {
      expect(mockListCronRuns).toHaveBeenCalledWith('cjob_test001', { limit: 20 })
    })
  })

  // ---------------------------------------------------------------------------
  // Embedded Mode
  // ---------------------------------------------------------------------------

  describe('embedded mode', () => {
    it('hides header when embedded=true', async () => {
      render(
        <CronRunHistory jobId="cjob_test001" jobName="Morning Briefing" onClose={vi.fn()} embedded />,
      )

      await waitFor(() => {
        expect(screen.getAllByTestId('run-row')).toHaveLength(3)
      })

      // Header text and close button should not be present
      expect(screen.queryByText('Run History: Morning Briefing')).not.toBeInTheDocument()
      expect(screen.queryByTestId('close-run-history')).not.toBeInTheDocument()
    })

    it('shows header when embedded=false', async () => {
      render(
        <CronRunHistory jobId="cjob_test001" jobName="Morning Briefing" onClose={vi.fn()} embedded={false} />,
      )

      await waitFor(() => {
        expect(screen.getByText('Run History: Morning Briefing')).toBeInTheDocument()
      })
      expect(screen.getByTestId('close-run-history')).toBeInTheDocument()
    })

    it('shows header by default (no embedded prop)', async () => {
      render(
        <CronRunHistory jobId="cjob_test001" jobName="Morning Briefing" onClose={vi.fn()} />,
      )

      await waitFor(() => {
        expect(screen.getByText('Run History: Morning Briefing')).toBeInTheDocument()
      })
      expect(screen.getByTestId('close-run-history')).toBeInTheDocument()
    })
  })
})
