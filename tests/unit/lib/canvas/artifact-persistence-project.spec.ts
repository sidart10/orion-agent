/**
 * Artifact Persistence — Project Association Tests
 * Phase 3: Project Association UI
 *
 * Tests updateArtifactProject() and extended updateArtifact() with projectId.
 *
 * @see src/lib/canvas/artifact-persistence.ts
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

// =============================================================================
// Mock Setup
// =============================================================================

const mockExecute = vi.fn()
const mockSelect = vi.fn()

vi.mock('@/db/client', () => ({
  db: {
    execute: (...args: unknown[]) => mockExecute(...args),
    select: (...args: unknown[]) => mockSelect(...args),
  },
}))

vi.mock('@/db/schema/id-generator', () => ({
  generateId: (prefix: string) => `${prefix}_mock_001`,
}))

import {
  updateArtifactProject,
  updateArtifact,
} from '@/lib/canvas/artifact-persistence'

// =============================================================================
// Tests
// =============================================================================

describe('artifact-persistence — project association', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.setSystemTime(new Date('2026-03-14T15:00:00.000Z'))
  })

  // ---------------------------------------------------------------------------
  // updateArtifactProject
  // ---------------------------------------------------------------------------

  describe('updateArtifactProject', () => {
    it('is exported as a function', () => {
      expect(typeof updateArtifactProject).toBe('function')
    })

    it('executes SQL to set project_id on the artifact', async () => {
      await updateArtifactProject('art_001', 'proj_abc')

      expect(mockExecute).toHaveBeenCalledTimes(1)
      const [sql, params] = mockExecute.mock.calls[0]
      expect(sql).toContain('UPDATE canvas_artifacts')
      expect(sql).toContain('project_id')
      expect(params).toContain('proj_abc')
      expect(params).toContain('art_001')
    })

    it('passes null when unsetting project association', async () => {
      await updateArtifactProject('art_002', null)

      expect(mockExecute).toHaveBeenCalledTimes(1)
      const [, params] = mockExecute.mock.calls[0]
      expect(params).toContain(null)
      expect(params).toContain('art_002')
    })

    it('sets updated_at to current timestamp', async () => {
      await updateArtifactProject('art_003', 'proj_xyz')

      const [, params] = mockExecute.mock.calls[0]
      expect(params).toContain('2026-03-14T15:00:00.000Z')
    })
  })

  // ---------------------------------------------------------------------------
  // updateArtifact — extended with projectId
  // ---------------------------------------------------------------------------

  describe('updateArtifact with projectId', () => {
    it('includes project_id in SET clause when projectId is provided', async () => {
      await updateArtifact('art_004', { projectId: 'proj_new' })

      expect(mockExecute).toHaveBeenCalledTimes(1)
      const [sql, params] = mockExecute.mock.calls[0]
      expect(sql).toContain('project_id')
      expect(params).toContain('proj_new')
    })

    it('includes project_id alongside other fields', async () => {
      await updateArtifact('art_005', {
        name: 'Renamed',
        projectId: 'proj_combo',
      })

      expect(mockExecute).toHaveBeenCalledTimes(1)
      const [sql, params] = mockExecute.mock.calls[0]
      expect(sql).toContain('name')
      expect(sql).toContain('project_id')
      expect(params).toContain('Renamed')
      expect(params).toContain('proj_combo')
    })

    it('supports setting projectId to null (unassign)', async () => {
      await updateArtifact('art_006', { projectId: null })

      expect(mockExecute).toHaveBeenCalledTimes(1)
      const [sql, params] = mockExecute.mock.calls[0]
      expect(sql).toContain('project_id')
      expect(params).toContain(null)
    })

    it('does not include project_id when projectId is undefined (not provided)', async () => {
      await updateArtifact('art_007', { name: 'No Project Change' })

      expect(mockExecute).toHaveBeenCalledTimes(1)
      const [sql] = mockExecute.mock.calls[0]
      expect(sql).not.toContain('project_id')
    })
  })
})
