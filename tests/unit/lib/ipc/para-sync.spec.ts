/**
 * PARA Sync IPC Wrapper Tests
 *
 * TDD Phase 3.5: Frontend IPC wrapper for PARA filesystem sync
 *
 * Architecture Flow:
 * 1. Sidecar emits `paraSync` event -> Rust -> Frontend
 * 2. Frontend calls Tauri command `sync_para_entity`
 * 3. Rust command reads YAML file and upserts to SQLite
 *
 * RED Phase TDD: These tests will FAIL until implementation exists.
 * The module `src/lib/ipc/para.ts` does NOT exist yet.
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
// Test Constants
// =============================================================================

const TEST_PROJECT_PATH = '/Users/test/Orion/projects/my-project/_meta.yaml'
const TEST_AREA_PATH = '/Users/test/Orion/areas/health/_meta.yaml'
const TEST_RESOURCE_PATH = '/Users/test/Orion/resources/recipes/_meta.yaml'
const TEST_INBOX_PATH = '/Users/test/Orion/inbox/tasks.yaml'

const TEST_FILE_MTIME = 1738512000000 // 2025-02-02T12:00:00Z

// =============================================================================
// Tests
// =============================================================================

describe('PARA Sync IPC Wrappers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockInvoke.mockResolvedValue({ ok: true })
  })

  afterEach(() => {
    vi.resetModules()
  })

  // ===========================================================================
  // 3.5.1 syncParaEntity - Basic Functionality
  // ===========================================================================

  describe('syncParaEntity', () => {
    it('should call sync_para_entity Tauri command with correct params for project', async () => {
      const { syncParaEntity } = await import('@/lib/ipc/para')

      await syncParaEntity({
        entityType: 'project',
        filePath: TEST_PROJECT_PATH,
        fileMtime: TEST_FILE_MTIME,
      })

      expect(mockInvoke).toHaveBeenCalledWith('sync_para_entity', {
        entityType: 'project',
        filePath: TEST_PROJECT_PATH,
        fileMtime: TEST_FILE_MTIME,
      })
    })

    it('should call sync_para_entity Tauri command with correct params for area', async () => {
      const { syncParaEntity } = await import('@/lib/ipc/para')

      await syncParaEntity({
        entityType: 'area',
        filePath: TEST_AREA_PATH,
        fileMtime: TEST_FILE_MTIME,
      })

      expect(mockInvoke).toHaveBeenCalledWith('sync_para_entity', {
        entityType: 'area',
        filePath: TEST_AREA_PATH,
        fileMtime: TEST_FILE_MTIME,
      })
    })

    it('should call sync_para_entity Tauri command with correct params for resource', async () => {
      const { syncParaEntity } = await import('@/lib/ipc/para')

      await syncParaEntity({
        entityType: 'resource',
        filePath: TEST_RESOURCE_PATH,
        fileMtime: TEST_FILE_MTIME,
      })

      expect(mockInvoke).toHaveBeenCalledWith('sync_para_entity', {
        entityType: 'resource',
        filePath: TEST_RESOURCE_PATH,
        fileMtime: TEST_FILE_MTIME,
      })
    })

    it('should call sync_para_entity Tauri command with correct params for inbox', async () => {
      const { syncParaEntity } = await import('@/lib/ipc/para')

      await syncParaEntity({
        entityType: 'inbox',
        filePath: TEST_INBOX_PATH,
        fileMtime: TEST_FILE_MTIME,
      })

      expect(mockInvoke).toHaveBeenCalledWith('sync_para_entity', {
        entityType: 'inbox',
        filePath: TEST_INBOX_PATH,
        fileMtime: TEST_FILE_MTIME,
      })
    })

    // =========================================================================
    // 3.5.2 Success Response
    // =========================================================================

    it('should return success result when Rust command succeeds', async () => {
      const { syncParaEntity } = await import('@/lib/ipc/para')
      mockInvoke.mockResolvedValue({ ok: true })

      const result = await syncParaEntity({
        entityType: 'project',
        filePath: TEST_PROJECT_PATH,
        fileMtime: TEST_FILE_MTIME,
      })

      expect(result.ok).toBe(true)
      expect(result.error).toBeUndefined()
    })

    // =========================================================================
    // 3.5.3 Error Handling - Invalid YAML
    // =========================================================================

    it('should handle invalid YAML gracefully', async () => {
      const { syncParaEntity } = await import('@/lib/ipc/para')
      mockInvoke.mockResolvedValue({
        ok: false,
        error: {
          type: 'YAML_PARSE_ERROR',
          message: 'Invalid YAML syntax at line 5',
          filePath: TEST_PROJECT_PATH,
        },
      })

      const result = await syncParaEntity({
        entityType: 'project',
        filePath: TEST_PROJECT_PATH,
        fileMtime: TEST_FILE_MTIME,
      })

      expect(result.ok).toBe(false)
      expect(result.error?.type).toBe('YAML_PARSE_ERROR')
      expect(result.error?.message).toContain('Invalid YAML')
    })

    // =========================================================================
    // 3.5.4 Error Handling - Missing File
    // =========================================================================

    it('should handle missing file gracefully', async () => {
      const { syncParaEntity } = await import('@/lib/ipc/para')
      const missingPath = '/Users/test/Orion/projects/deleted/_meta.yaml'
      mockInvoke.mockResolvedValue({
        ok: false,
        error: {
          type: 'FILE_NOT_FOUND',
          message: 'File does not exist',
          filePath: missingPath,
        },
      })

      const result = await syncParaEntity({
        entityType: 'project',
        filePath: missingPath,
        fileMtime: TEST_FILE_MTIME,
      })

      expect(result.ok).toBe(false)
      expect(result.error?.type).toBe('FILE_NOT_FOUND')
    })

    // =========================================================================
    // 3.5.5 File mtime from Event
    // =========================================================================

    it('should use file_mtime from event, not current time', async () => {
      const { syncParaEntity } = await import('@/lib/ipc/para')
      const specificMtime = 1735689600000 // 2025-01-01T00:00:00Z

      await syncParaEntity({
        entityType: 'project',
        filePath: TEST_PROJECT_PATH,
        fileMtime: specificMtime,
      })

      // Verify the exact mtime from the event is passed through
      expect(mockInvoke).toHaveBeenCalledWith('sync_para_entity', {
        entityType: 'project',
        filePath: TEST_PROJECT_PATH,
        fileMtime: specificMtime,
      })

      // Ensure we're NOT using Date.now() or any other time source
      const callArgs = mockInvoke.mock.calls[0][1]
      expect(callArgs.fileMtime).toBe(specificMtime)
      expect(callArgs.fileMtime).not.toBeCloseTo(Date.now(), -4) // Not within 10 seconds of now
    })

    // =========================================================================
    // 3.5.6 IPC Error Propagation
    // =========================================================================

    it('should propagate Tauri IPC errors', async () => {
      const { syncParaEntity } = await import('@/lib/ipc/para')
      mockInvoke.mockRejectedValue(new Error('IPC channel closed'))

      await expect(
        syncParaEntity({
          entityType: 'project',
          filePath: TEST_PROJECT_PATH,
          fileMtime: TEST_FILE_MTIME,
        })
      ).rejects.toThrow('IPC channel closed')
    })

    // =========================================================================
    // 3.5.7 Database Errors
    // =========================================================================

    it('should handle database errors gracefully', async () => {
      const { syncParaEntity } = await import('@/lib/ipc/para')
      mockInvoke.mockResolvedValue({
        ok: false,
        error: {
          type: 'DATABASE_ERROR',
          message: 'UNIQUE constraint failed',
          filePath: TEST_PROJECT_PATH,
        },
      })

      const result = await syncParaEntity({
        entityType: 'project',
        filePath: TEST_PROJECT_PATH,
        fileMtime: TEST_FILE_MTIME,
      })

      expect(result.ok).toBe(false)
      expect(result.error?.type).toBe('DATABASE_ERROR')
    })
  })

  // ===========================================================================
  // Type Definitions Test
  // ===========================================================================

  describe('ParaSyncParams type', () => {
    it('should export ParaSyncParams interface', async () => {
      // This test verifies the type is exported and usable
      const paraModule = await import('@/lib/ipc/para')

      // Type guard - if this compiles, the type exists
      const params: typeof paraModule extends {
        syncParaEntity: (p: infer P) => unknown
      }
        ? P
        : never = {
        entityType: 'project',
        filePath: TEST_PROJECT_PATH,
        fileMtime: TEST_FILE_MTIME,
      }

      expect(params.entityType).toBe('project')
    })
  })

  describe('ParaSyncError type', () => {
    it('should have correct error type union', async () => {
      const { syncParaEntity } = await import('@/lib/ipc/para')

      // Test all error types are valid
      const errorTypes = [
        'YAML_PARSE_ERROR',
        'FILE_NOT_FOUND',
        'DATABASE_ERROR',
        'PERMISSION_DENIED',
      ]

      for (const errorType of errorTypes) {
        mockInvoke.mockResolvedValueOnce({
          ok: false,
          error: {
            type: errorType,
            message: `Test ${errorType}`,
            filePath: TEST_PROJECT_PATH,
          },
        })

        const result = await syncParaEntity({
          entityType: 'project',
          filePath: TEST_PROJECT_PATH,
          fileMtime: TEST_FILE_MTIME,
        })

        expect(result.ok).toBe(false)
        expect(result.error?.type).toBe(errorType)
      }
    })
  })
})
