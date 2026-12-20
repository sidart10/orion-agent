/**
 * updateProject Mutation Tests
 *
 * Tests for the dynamic SQL builder + YAML writeback:
 * - Builds correct SQL for single field update
 * - Builds correct SQL for multiple field updates
 * - Always sets updated_at
 * - Maps camelCase keys to snake_case columns
 * - Handles null values correctly
 * - Skips undefined values
 * - Does not inject unknown keys into SQL
 * - Dispatches para-entity-synced event
 * - Best-effort YAML writeback (catches errors)
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

// Track db.execute calls
const mockExecute = vi.fn()
vi.mock('@/db', () => ({
  db: {
    execute: (...args: unknown[]) => mockExecute(...args),
    select: vi.fn().mockResolvedValue([]),
  },
}))

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))

// Mock getProjectById to return a project with a path
const mockGetProjectById = vi.fn()
vi.mock('@/lib/para/queries/projects', () => ({
  getProjectById: (...args: unknown[]) => mockGetProjectById(...args),
}))

// Mock Tauri FS
const mockReadTextFile = vi.fn()
const mockWriteTextFile = vi.fn()
vi.mock('@tauri-apps/plugin-fs', () => ({
  readTextFile: (...args: unknown[]) => mockReadTextFile(...args),
  writeTextFile: (...args: unknown[]) => mockWriteTextFile(...args),
}))

// Mock yaml
vi.mock('yaml', () => ({
  parse: vi.fn((str: string) => {
    try { return JSON.parse(str) } catch { return {} }
  }),
  stringify: vi.fn((obj: unknown) => JSON.stringify(obj)),
}))

import { updateProject } from '@/lib/para/queries/updateProject'

describe('updateProject', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockExecute.mockResolvedValue(undefined)
    mockGetProjectById.mockResolvedValue(null)
    mockReadTextFile.mockResolvedValue('{}')
    mockWriteTextFile.mockResolvedValue(undefined)
  })

  it('builds SQL for a single field update', async () => {
    await updateProject('proj_1', { name: 'New Name' })

    expect(mockExecute).toHaveBeenCalledTimes(1)
    const [sql, params] = mockExecute.mock.calls[0]
    expect(sql).toContain('UPDATE para_projects SET')
    expect(sql).toContain('name = ?')
    expect(sql).toContain("updated_at = datetime('now')")
    expect(sql).toContain('WHERE id = ?')
    expect(params).toContain('New Name')
    expect(params[params.length - 1]).toBe('proj_1')
  })

  it('builds SQL for multiple field updates', async () => {
    await updateProject('proj_2', { name: 'Updated', status: 'paused', priority: 'high' })

    const [sql, params] = mockExecute.mock.calls[0]
    expect(sql).toContain('name = ?')
    expect(sql).toContain('status = ?')
    expect(sql).toContain('priority = ?')
    expect(params).toContain('Updated')
    expect(params).toContain('paused')
    expect(params).toContain('high')
  })

  it('always sets updated_at in the SQL', async () => {
    await updateProject('proj_3', { status: 'completed' })

    const [sql] = mockExecute.mock.calls[0]
    expect(sql).toContain("updated_at = datetime('now')")
  })

  it('maps camelCase keys to snake_case columns', async () => {
    await updateProject('proj_4', {
      areaId: 'area_123',
      startDate: '2026-01-01',
      estimatedCompletion: '2026-06-01',
    })

    const [sql] = mockExecute.mock.calls[0]
    expect(sql).toContain('area_id = ?')
    expect(sql).toContain('start_date = ?')
    expect(sql).toContain('estimated_completion = ?')
    // Should NOT contain the camelCase versions
    expect(sql).not.toContain('areaId')
    expect(sql).not.toContain('startDate')
    expect(sql).not.toContain('estimatedCompletion')
  })

  it('handles null values correctly', async () => {
    await updateProject('proj_5', { deadline: null, owner: null })

    const [sql, params] = mockExecute.mock.calls[0]
    expect(sql).toContain('deadline = ?')
    expect(sql).toContain('owner = ?')
    expect(params).toContain(null)
  })

  it('skips undefined values', async () => {
    await updateProject('proj_6', { name: 'Keep', status: undefined })

    const [sql] = mockExecute.mock.calls[0]
    expect(sql).toContain('name = ?')
    expect(sql).not.toContain('status = ?')
  })

  it('does not execute SQL when updates object is empty', async () => {
    await updateProject('proj_7', {})

    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('dispatches para-entity-synced event', async () => {
    const dispatchSpy = vi.spyOn(window, 'dispatchEvent')
    await updateProject('proj_8', { name: 'Event Test' })

    const customEvents = dispatchSpy.mock.calls
      .map(c => c[0])
      .filter((e): e is CustomEvent => e instanceof CustomEvent && e.type === 'para-entity-synced')
    expect(customEvents.length).toBe(1)
    dispatchSpy.mockRestore()
  })

  it('does best-effort YAML writeback when project has path', async () => {
    mockGetProjectById.mockResolvedValue({
      id: 'proj_9',
      path: '/Users/test/Orion/vaults/uid/Projects/my-project',
    })
    mockReadTextFile.mockResolvedValue('{"name":"Old"}')

    await updateProject('proj_9', { name: 'New Name' })

    expect(mockGetProjectById).toHaveBeenCalledWith('proj_9')
    expect(mockReadTextFile).toHaveBeenCalled()
    expect(mockWriteTextFile).toHaveBeenCalled()
  })

  it('continues without error when YAML writeback fails', async () => {
    mockGetProjectById.mockResolvedValue({
      id: 'proj_10',
      path: '/Users/test/Orion/vaults/uid/Projects/failing-project',
    })
    mockReadTextFile.mockRejectedValue(new Error('File not found'))

    // Should NOT throw
    await expect(updateProject('proj_10', { name: 'Still works' })).resolves.toBeUndefined()
    expect(mockExecute).toHaveBeenCalledTimes(1)
  })

  it('handles progress field as a number', async () => {
    await updateProject('proj_11', { progress: 75 })

    const [sql, params] = mockExecute.mock.calls[0]
    expect(sql).toContain('progress = ?')
    expect(params).toContain(75)
  })
})
