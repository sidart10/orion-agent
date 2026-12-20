/**
 * Cron Jobs IPC Wrapper Tests
 *
 * TDD RED Phase: Cron Jobs / Background Scheduler feature
 *
 * These tests verify:
 * - CronJobRecord and CronRunRecord type definitions exist with correct fields
 * - All IPC wrappers call invoke with correct Tauri command names and parameters
 * - Error handling propagates correctly
 * - PARA entity filtering (by project, by area) works
 *
 * RED Phase TDD: These tests will FAIL until implementation exists.
 * The module @/lib/ipc/cron does NOT exist yet.
 *
 * Test ID Convention: CRON-IPC-{SEQ}
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// =============================================================================
// Mock Setup
// =============================================================================

const mockInvoke = vi.fn()

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

// =============================================================================
// Type Definitions (expected shape - these will come from @/lib/ipc/cron)
// =============================================================================

/**
 * Expected CronJobRecord interface.
 * All fields use camelCase to match Rust serde(rename_all = "camelCase").
 */
interface ExpectedCronJobRecord {
  id: string
  name: string
  description: string | null
  scheduleKind: 'at' | 'every' | 'cron' | 'trigger'
  scheduleConfig: string
  payload: string
  projectId: string | null
  areaId: string | null
  enabled: boolean
  deleteAfterRun: boolean
  nextRunAt: string | null
  lastRunAt: string | null
  lastStatus: 'ok' | 'error' | 'skipped' | 'timeout' | null
  lastError: string | null
  lastDurationMs: number | null
  consecutiveErrors: number
  runningAtMs: number | null
  permissionMode: 'restricted' | 'preapproved'
  approvedTools: string
  maxBudgetUsd: string | null
  maxConsecutiveErrors: number
  timeoutSeconds: number
  createdBy: 'user' | 'agent'
  createdAt: string
  updatedAt: string
  triggerSlug: string | null
  triggerId: string | null
  triggerConfig: string
  triggerStatus: string | null
  triggerCooldownMs: number
  services: string
}

/**
 * Expected CronRunRecord interface.
 * Represents a single execution of a cron job.
 */
interface ExpectedCronRunRecord {
  id: string
  jobId: string
  startedAt: string
  completedAt: string | null
  status: 'running' | 'ok' | 'error' | 'skipped' | 'timeout'
  error: string | null
  durationMs: number | null
  sdkSessionId: string | null
  inputTokens: number | null
  outputTokens: number | null
  costUsd: string | null
  summary: string | null
  createdAt: string
}

// =============================================================================
// Test Fixtures
// =============================================================================

const createMockCronJob = (overrides: Partial<ExpectedCronJobRecord> = {}): ExpectedCronJobRecord => ({
  id: 'cron_abc123',
  name: 'Daily inbox review',
  description: 'Review inbox and triage items',
  scheduleKind: 'cron',
  scheduleConfig: '{"expression":"0 9 * * *"}',
  payload: '{"prompt":"Review inbox and triage items"}',
  projectId: null,
  areaId: null,
  enabled: true,
  deleteAfterRun: false,
  lastRunAt: null,
  nextRunAt: '2026-02-11T09:00:00Z',
  lastStatus: null,
  lastError: null,
  lastDurationMs: null,
  consecutiveErrors: 0,
  runningAtMs: null,
  permissionMode: 'restricted',
  approvedTools: '[]',
  maxBudgetUsd: null,
  maxConsecutiveErrors: 3,
  timeoutSeconds: 300,
  createdBy: 'user',
  createdAt: '2026-02-10T12:00:00Z',
  updatedAt: '2026-02-10T12:00:00Z',
  triggerSlug: null,
  triggerId: null,
  triggerConfig: '{}',
  triggerStatus: null,
  triggerCooldownMs: 60000,
  services: '[]',
  ...overrides,
})

const createMockCronRun = (overrides: Partial<ExpectedCronRunRecord> = {}): ExpectedCronRunRecord => ({
  id: 'run_xyz789',
  jobId: 'cron_abc123',
  startedAt: '2026-02-10T09:00:00Z',
  completedAt: '2026-02-10T09:00:05Z',
  status: 'ok',
  error: null,
  durationMs: 5000,
  sdkSessionId: 'session_xyz',
  inputTokens: 150,
  outputTokens: 50,
  costUsd: '0.000123',
  summary: 'Triaged 3 items',
  createdAt: '2026-02-10T09:00:00Z',
  ...overrides,
})

// =============================================================================
// Tests
// =============================================================================

describe('Cron Jobs IPC Wrappers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockInvoke.mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.resetModules()
  })

  // ===========================================================================
  // 1. Type Definitions Exist
  // ===========================================================================

  describe('Type definitions', () => {
    it('CRON-IPC-001: CronJobRecord interface has all required fields (camelCase)', async () => {
      const { listCronJobs } = await import('@/lib/ipc/cron')
      const mockJob = createMockCronJob()
      mockInvoke.mockResolvedValue([mockJob])

      const jobs = await listCronJobs()
      const job = jobs[0]

      // Verify all expected camelCase fields exist on the returned type
      expect(job).toHaveProperty('id')
      expect(job).toHaveProperty('name')
      expect(job).toHaveProperty('description')
      expect(job).toHaveProperty('scheduleKind')
      expect(job).toHaveProperty('scheduleConfig')
      expect(job).toHaveProperty('payload')
      expect(job).toHaveProperty('projectId')
      expect(job).toHaveProperty('areaId')
      expect(job).toHaveProperty('enabled')
      expect(job).toHaveProperty('deleteAfterRun')
      expect(job).toHaveProperty('lastRunAt')
      expect(job).toHaveProperty('nextRunAt')
      expect(job).toHaveProperty('lastStatus')
      expect(job).toHaveProperty('lastError')
      expect(job).toHaveProperty('lastDurationMs')
      expect(job).toHaveProperty('consecutiveErrors')
      expect(job).toHaveProperty('runningAtMs')
      expect(job).toHaveProperty('permissionMode')
      expect(job).toHaveProperty('approvedTools')
      expect(job).toHaveProperty('maxBudgetUsd')
      expect(job).toHaveProperty('maxConsecutiveErrors')
      expect(job).toHaveProperty('timeoutSeconds')
      expect(job).toHaveProperty('createdBy')
      expect(job).toHaveProperty('createdAt')
      expect(job).toHaveProperty('updatedAt')
    })

    it('CRON-IPC-002: CronRunRecord interface has all required fields (camelCase)', async () => {
      const { listCronRuns } = await import('@/lib/ipc/cron')
      const mockRun = createMockCronRun()
      mockInvoke.mockResolvedValue([mockRun])

      const runs = await listCronRuns('cron_abc123')
      const run = runs[0]

      // Verify all expected camelCase fields exist on the returned type
      expect(run).toHaveProperty('id')
      expect(run).toHaveProperty('jobId')
      expect(run).toHaveProperty('startedAt')
      expect(run).toHaveProperty('completedAt')
      expect(run).toHaveProperty('status')
      expect(run).toHaveProperty('error')
      expect(run).toHaveProperty('durationMs')
      expect(run).toHaveProperty('sdkSessionId')
      expect(run).toHaveProperty('inputTokens')
      expect(run).toHaveProperty('outputTokens')
      expect(run).toHaveProperty('costUsd')
      expect(run).toHaveProperty('summary')
      expect(run).toHaveProperty('createdAt')
    })

    it('CRON-IPC-003: CronJobRecord uses snake_case-free field names (no project_id)', async () => {
      const { listCronJobs } = await import('@/lib/ipc/cron')
      const mockJob = createMockCronJob({ projectId: 'proj_test' })
      mockInvoke.mockResolvedValue([mockJob])

      const jobs = await listCronJobs()
      const job = jobs[0]

      // camelCase -- must exist
      expect(job.projectId).toBe('proj_test')
      // snake_case -- must NOT exist (Rust serde rename_all = "camelCase")
      expect((job as unknown as Record<string, unknown>)['project_id']).toBeUndefined()
    })
  })

  // ===========================================================================
  // 2. listCronJobs
  // ===========================================================================

  describe('listCronJobs', () => {
    it('CRON-IPC-010: calls invoke with correct command name and empty filter', async () => {
      const { listCronJobs } = await import('@/lib/ipc/cron')
      mockInvoke.mockResolvedValue([])

      await listCronJobs()

      expect(mockInvoke).toHaveBeenCalledWith('cron_list_jobs', { filter: {} })
    })

    it('CRON-IPC-011: accepts optional filter parameter', async () => {
      const { listCronJobs } = await import('@/lib/ipc/cron')
      mockInvoke.mockResolvedValue([])

      await listCronJobs({ enabled: true, projectId: 'proj_orion' })

      expect(mockInvoke).toHaveBeenCalledWith('cron_list_jobs', {
        filter: { enabled: true, projectId: 'proj_orion' },
      })
    })

    it('CRON-IPC-012: returns array of CronJobRecord objects', async () => {
      const { listCronJobs } = await import('@/lib/ipc/cron')
      const mockJobs = [
        createMockCronJob({ id: 'cron_1', name: 'Daily review' }),
        createMockCronJob({ id: 'cron_2', name: 'Weekly backup' }),
      ]
      mockInvoke.mockResolvedValue(mockJobs)

      const result = await listCronJobs()

      expect(result).toHaveLength(2)
      expect(result[0].name).toBe('Daily review')
      expect(result[1].name).toBe('Weekly backup')
    })

    it('CRON-IPC-013: returns empty array when no jobs exist', async () => {
      const { listCronJobs } = await import('@/lib/ipc/cron')
      mockInvoke.mockResolvedValue([])

      const result = await listCronJobs()

      expect(result).toEqual([])
    })

    it('CRON-IPC-014: propagates invoke errors', async () => {
      const { listCronJobs } = await import('@/lib/ipc/cron')
      mockInvoke.mockRejectedValue(new Error('Database connection failed'))

      await expect(listCronJobs()).rejects.toThrow('Database connection failed')
    })
  })

  // ===========================================================================
  // 3. getCronJob
  // ===========================================================================

  describe('getCronJob', () => {
    it('CRON-IPC-015: calls invoke with jobId', async () => {
      const { getCronJob } = await import('@/lib/ipc/cron')
      const mockJob = createMockCronJob({ id: 'cron_abc123' })
      mockInvoke.mockResolvedValue(mockJob)

      await getCronJob('cron_abc123')

      expect(mockInvoke).toHaveBeenCalledWith('cron_get_job', { jobId: 'cron_abc123' })
    })

    it('CRON-IPC-016: returns single CronJobRecord', async () => {
      const { getCronJob } = await import('@/lib/ipc/cron')
      const mockJob = createMockCronJob({ id: 'cron_abc123', name: 'Test Job' })
      mockInvoke.mockResolvedValue(mockJob)

      const result = await getCronJob('cron_abc123')

      expect(result.id).toBe('cron_abc123')
      expect(result.name).toBe('Test Job')
    })

    it('CRON-IPC-017: propagates not-found errors', async () => {
      const { getCronJob } = await import('@/lib/ipc/cron')
      mockInvoke.mockRejectedValue(new Error('Cron job not found'))

      await expect(getCronJob('cron_nonexistent')).rejects.toThrow('Cron job not found')
    })
  })

  // ===========================================================================
  // 4. addCronJob
  // ===========================================================================

  describe('addCronJob', () => {
    it('CRON-IPC-020: calls invoke with correct command name and job payload', async () => {
      const { addCronJob } = await import('@/lib/ipc/cron')
      const newJob = {
        name: 'Morning standup prep',
        scheduleKind: 'cron' as const,
        scheduleConfig: '{"expression":"0 8 * * 1-5"}',
        payload: '{"prompt":"Summarize yesterday work and today plan"}',
      }
      mockInvoke.mockResolvedValue(createMockCronJob(newJob))

      await addCronJob(newJob)

      expect(mockInvoke).toHaveBeenCalledWith('cron_add_job', { job: newJob })
    })

    it('CRON-IPC-021: returns the created CronJobRecord', async () => {
      const { addCronJob } = await import('@/lib/ipc/cron')
      const createdJob = createMockCronJob({ id: 'cron_new', name: 'New job' })
      mockInvoke.mockResolvedValue(createdJob)

      const result = await addCronJob({
        name: 'New job',
        scheduleKind: 'every',
        scheduleConfig: '{"minutes":30}',
        payload: '{"prompt":"Check notifications"}',
      })

      expect(result.id).toBe('cron_new')
      expect(result.name).toBe('New job')
      expect(result.enabled).toBe(true)
    })

    it('CRON-IPC-022: accepts optional projectId and areaId', async () => {
      const { addCronJob } = await import('@/lib/ipc/cron')
      const jobWithProject = {
        name: 'Project check',
        scheduleKind: 'cron' as const,
        scheduleConfig: '{"expression":"0 10 * * *"}',
        payload: '{"prompt":"Status update"}',
        projectId: 'proj_orion',
        areaId: 'area_career',
      }
      mockInvoke.mockResolvedValue(createMockCronJob(jobWithProject))

      await addCronJob(jobWithProject)

      expect(mockInvoke).toHaveBeenCalledWith('cron_add_job', { job: jobWithProject })
    })

    it('CRON-IPC-023: propagates validation errors', async () => {
      const { addCronJob } = await import('@/lib/ipc/cron')
      mockInvoke.mockRejectedValue(new Error('Invalid cron schedule'))

      await expect(
        addCronJob({
          name: 'Bad schedule',
          scheduleKind: 'cron',
          scheduleConfig: 'not-json',
          payload: '{}',
        })
      ).rejects.toThrow('Invalid cron schedule')
    })
  })

  // ===========================================================================
  // 5. updateCronJob
  // ===========================================================================

  describe('updateCronJob', () => {
    it('CRON-IPC-030: calls invoke with jobId and partial patch', async () => {
      const { updateCronJob } = await import('@/lib/ipc/cron')
      mockInvoke.mockResolvedValue(createMockCronJob({ name: 'Updated name' }))

      await updateCronJob('cron_abc123', { name: 'Updated name' })

      expect(mockInvoke).toHaveBeenCalledWith('cron_update_job', {
        jobId: 'cron_abc123',
        patch: { name: 'Updated name' },
      })
    })

    it('CRON-IPC-031: returns the updated CronJobRecord', async () => {
      const { updateCronJob } = await import('@/lib/ipc/cron')
      const updated = createMockCronJob({ scheduleConfig: '{"expression":"0 12 * * *"}' })
      mockInvoke.mockResolvedValue(updated)

      const result = await updateCronJob('cron_abc123', {
        scheduleConfig: '{"expression":"0 12 * * *"}',
      })

      expect(result.scheduleConfig).toBe('{"expression":"0 12 * * *"}')
    })

    it('CRON-IPC-032: supports toggling enabled', async () => {
      const { updateCronJob } = await import('@/lib/ipc/cron')
      mockInvoke.mockResolvedValue(createMockCronJob({ enabled: false }))

      await updateCronJob('cron_abc123', { enabled: false })

      expect(mockInvoke).toHaveBeenCalledWith('cron_update_job', {
        jobId: 'cron_abc123',
        patch: { enabled: false },
      })
    })

    it('CRON-IPC-033: propagates not-found errors', async () => {
      const { updateCronJob } = await import('@/lib/ipc/cron')
      mockInvoke.mockRejectedValue(new Error('Cron job not found'))

      await expect(
        updateCronJob('cron_nonexistent', { name: 'Ghost' })
      ).rejects.toThrow('Cron job not found')
    })
  })

  // ===========================================================================
  // 6. removeCronJob
  // ===========================================================================

  describe('removeCronJob', () => {
    it('CRON-IPC-040: calls invoke with correct command name and jobId', async () => {
      const { removeCronJob } = await import('@/lib/ipc/cron')
      mockInvoke.mockResolvedValue(undefined)

      await removeCronJob('cron_abc123')

      expect(mockInvoke).toHaveBeenCalledWith('cron_remove_job', { jobId: 'cron_abc123' })
    })

    it('CRON-IPC-041: returns void on success', async () => {
      const { removeCronJob } = await import('@/lib/ipc/cron')
      mockInvoke.mockResolvedValue(undefined)

      const result = await removeCronJob('cron_abc123')

      expect(result).toBeUndefined()
    })

    it('CRON-IPC-042: propagates not-found errors', async () => {
      const { removeCronJob } = await import('@/lib/ipc/cron')
      mockInvoke.mockRejectedValue(new Error('Cron job not found'))

      await expect(removeCronJob('cron_nonexistent')).rejects.toThrow('Cron job not found')
    })

    it('CRON-IPC-043: propagates active-job errors', async () => {
      const { removeCronJob } = await import('@/lib/ipc/cron')
      mockInvoke.mockRejectedValue(new Error('Cannot remove currently running job'))

      await expect(removeCronJob('cron_running')).rejects.toThrow('Cannot remove currently running job')
    })
  })

  // ===========================================================================
  // 7. listCronRuns
  // ===========================================================================

  describe('listCronRuns', () => {
    it('CRON-IPC-050: calls invoke with jobId', async () => {
      const { listCronRuns } = await import('@/lib/ipc/cron')
      mockInvoke.mockResolvedValue([])

      await listCronRuns('cron_abc123')

      expect(mockInvoke).toHaveBeenCalledWith('cron_list_runs', {
        jobId: 'cron_abc123',
      })
    })

    it('CRON-IPC-051: passes optional limit parameter', async () => {
      const { listCronRuns } = await import('@/lib/ipc/cron')
      mockInvoke.mockResolvedValue([])

      await listCronRuns('cron_abc123', { limit: 10 })

      expect(mockInvoke).toHaveBeenCalledWith('cron_list_runs', {
        jobId: 'cron_abc123',
        limit: 10,
      })
    })

    it('CRON-IPC-052: passes optional offset parameter', async () => {
      const { listCronRuns } = await import('@/lib/ipc/cron')
      mockInvoke.mockResolvedValue([])

      await listCronRuns('cron_abc123', { limit: 10, offset: 20 })

      expect(mockInvoke).toHaveBeenCalledWith('cron_list_runs', {
        jobId: 'cron_abc123',
        limit: 10,
        offset: 20,
      })
    })

    it('CRON-IPC-053: returns array of CronRunRecord objects', async () => {
      const { listCronRuns } = await import('@/lib/ipc/cron')
      const mockRuns = [
        createMockCronRun({ id: 'run_1', status: 'ok' }),
        createMockCronRun({ id: 'run_2', status: 'error', error: 'Timeout' }),
      ]
      mockInvoke.mockResolvedValue(mockRuns)

      const result = await listCronRuns('cron_abc123')

      expect(result).toHaveLength(2)
      expect(result[0].status).toBe('ok')
      expect(result[1].status).toBe('error')
      expect(result[1].error).toBe('Timeout')
    })

    it('CRON-IPC-054: returns empty array when no runs exist', async () => {
      const { listCronRuns } = await import('@/lib/ipc/cron')
      mockInvoke.mockResolvedValue([])

      const result = await listCronRuns('cron_abc123')

      expect(result).toEqual([])
    })

    it('CRON-IPC-055: propagates errors', async () => {
      const { listCronRuns } = await import('@/lib/ipc/cron')
      mockInvoke.mockRejectedValue(new Error('Job not found'))

      await expect(listCronRuns('cron_nonexistent')).rejects.toThrow('Job not found')
    })
  })


  // ===========================================================================
  // 8. Edge Cases
  // ===========================================================================

  describe('Edge Cases', () => {
    it('CRON-IPC-080: handles cron schedule with seconds field (6-part)', async () => {
      const { addCronJob } = await import('@/lib/ipc/cron')
      const jobWith6Part = {
        name: 'Every 30 seconds',
        scheduleKind: 'cron' as const,
        scheduleConfig: '{"expression":"*/30 * * * * *"}',
        payload: '{"prompt":"Heartbeat check"}',
      }
      mockInvoke.mockResolvedValue(createMockCronJob(jobWith6Part))

      await addCronJob(jobWith6Part)

      const callArgs = mockInvoke.mock.calls[0][1]
      expect(callArgs.job.scheduleConfig).toBe('{"expression":"*/30 * * * * *"}')
    })

    it('CRON-IPC-081: handles special characters in payload text', async () => {
      const { addCronJob } = await import('@/lib/ipc/cron')
      const jobWithSpecialChars = {
        name: 'Complex command',
        scheduleKind: 'cron' as const,
        scheduleConfig: '{"expression":"0 9 * * *"}',
        payload: '{"prompt":"Review items tagged \\"urgent\\" & summarize -> report.md"}',
      }
      mockInvoke.mockResolvedValue(createMockCronJob(jobWithSpecialChars))

      await addCronJob(jobWithSpecialChars)

      const callArgs = mockInvoke.mock.calls[0][1]
      expect(callArgs.job.payload).toContain('urgent')
      expect(callArgs.job.payload).toContain('&')
    })

    it('CRON-IPC-082: handles null lastRunAt for never-run jobs', async () => {
      const { listCronJobs } = await import('@/lib/ipc/cron')
      mockInvoke.mockResolvedValue([createMockCronJob({ lastRunAt: null })])

      const result = await listCronJobs()

      expect(result[0].lastRunAt).toBeNull()
    })

    it('CRON-IPC-083: handles run with null completedAt (still running)', async () => {
      const { listCronRuns } = await import('@/lib/ipc/cron')
      const runningRun = createMockCronRun({
        status: 'running',
        completedAt: null,
        durationMs: null,
      })
      mockInvoke.mockResolvedValue([runningRun])

      const result = await listCronRuns('cron_abc123')

      expect(result[0].status).toBe('running')
      expect(result[0].completedAt).toBeNull()
      expect(result[0].durationMs).toBeNull()
    })

    it('CRON-IPC-084: filters jobs by projectId using listCronJobs', async () => {
      const { listCronJobs } = await import('@/lib/ipc/cron')
      const mockJobs = [
        createMockCronJob({ id: 'cron_1', projectId: 'proj_orion' }),
        createMockCronJob({ id: 'cron_2', projectId: 'proj_orion' }),
      ]
      mockInvoke.mockResolvedValue(mockJobs)

      await listCronJobs({ projectId: 'proj_orion' })

      expect(mockInvoke).toHaveBeenCalledWith('cron_list_jobs', {
        filter: { projectId: 'proj_orion' },
      })
    })

    it('CRON-IPC-085: filters jobs by areaId using listCronJobs', async () => {
      const { listCronJobs } = await import('@/lib/ipc/cron')
      const mockJobs = [createMockCronJob({ id: 'cron_3', areaId: 'area_health' })]
      mockInvoke.mockResolvedValue(mockJobs)

      await listCronJobs({ areaId: 'area_health' })

      expect(mockInvoke).toHaveBeenCalledWith('cron_list_jobs', {
        filter: { areaId: 'area_health' },
      })
    })
  })

  describe('runCronJobNow', () => {
    it('CRON-IPC-090: calls invoke with cron_run_now and jobId', async () => {
      const { runCronJobNow } = await import('@/lib/ipc/cron')
      mockInvoke.mockResolvedValueOnce(undefined)
      await runCronJobNow('cron_test123')
      expect(mockInvoke).toHaveBeenCalledWith('cron_run_now', { jobId: 'cron_test123' })
    })

    it('CRON-IPC-091: returns void on success', async () => {
      const { runCronJobNow } = await import('@/lib/ipc/cron')
      mockInvoke.mockResolvedValueOnce(undefined)
      const result = await runCronJobNow('cron_abc123')
      expect(result).toBeUndefined()
    })

    it('CRON-IPC-092: propagates errors', async () => {
      const { runCronJobNow } = await import('@/lib/ipc/cron')
      mockInvoke.mockRejectedValue(new Error('Cron service not running'))
      await expect(runCronJobNow('cron_abc123')).rejects.toThrow('Cron service not running')
    })
  })
})
