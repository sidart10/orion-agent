/**
 * Canvas Artifact Persistence Tests
 * Phase 6a: Artifacts Backend + MCP Tools
 *
 * Tests CRUD operations for canvas_artifacts table.
 * Uses a mock IDatabase that tracks SQL calls (matching the raw SQL pattern
 * used throughout Orion — Drizzle is schema-only, queries are raw SQL via
 * tauri-plugin-sql's IDatabase interface).
 */

import { describe, test, expect, vi, beforeEach } from 'vitest'

// We'll mock the db module and the generateId function
vi.mock('@/db/client', () => {
  const mockDb = {
    execute: vi.fn().mockResolvedValue(undefined),
    select: vi.fn().mockResolvedValue([]),
    init: vi.fn().mockResolvedValue(undefined),
    getState: vi.fn().mockReturnValue('connected'),
    getConfig: vi.fn().mockReturnValue(null),
    healthCheck: vi.fn().mockResolvedValue({}),
    close: vi.fn().mockResolvedValue(undefined),
  }
  return { db: mockDb }
})

vi.mock('@/db/schema/id-generator', () => ({
  generateId: vi.fn().mockReturnValue('art_test12345678'),
  ID_PREFIXES: {
    conversation: 'conv',
    message: 'msg',
    session: 'sess',
    project: 'proj',
    area: 'area',
    contact: 'cont',
    template: 'tmpl',
    note: 'note',
    procedure: 'proc',
    preference: 'pref',
    inboxItem: 'inbox',
    task: 'task',
    resource: 'res',
    cronJob: 'cjob',
    cronRun: 'crun',
    artifact: 'art',
  },
  validateId: vi.fn(),
  getIdPrefix: vi.fn(),
}))

// Import after mocks
import { db } from '@/db/client'
import { generateId } from '@/db/schema/id-generator'
import {
  saveArtifact,
  listArtifacts,
  getArtifact,
  searchArtifacts,
  updateArtifact,
  archiveArtifact,
  deleteArtifact,
} from '@/lib/canvas/artifact-persistence'

const mockDb = db as unknown as {
  execute: ReturnType<typeof vi.fn>
  select: ReturnType<typeof vi.fn>
}

describe('artifact-persistence', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('saveArtifact', () => {
    test('6a-UNIT-001: inserts row with correct fields', async () => {
      const id = await saveArtifact({
        name: 'Sales Dashboard',
        description: 'Q1 2026 sales overview',
        spec: '{"root":"col-1","elements":{}}',
        thumbnail: 'data:image/png;base64,abc',
        tags: 'sales,dashboard',
        projectId: 'proj_abc123',
        sourceConversationId: 'conv_xyz789',
      })

      expect(id).toBe('art_test12345678')
      expect(generateId).toHaveBeenCalledWith('artifact')
      expect(mockDb.execute).toHaveBeenCalledTimes(1)

      const [sql, params] = mockDb.execute.mock.calls[0]
      expect(sql).toContain('INSERT INTO canvas_artifacts')
      expect(params).toHaveLength(10) // 10 columns (is_archived is hardcoded 0)
      expect(params[0]).toBe('art_test12345678') // id
      expect(params[1]).toBe('Sales Dashboard') // name
      expect(params[2]).toBe('Q1 2026 sales overview') // description
      expect(params[3]).toBe('{"root":"col-1","elements":{}}') // spec
      expect(params[4]).toBe('data:image/png;base64,abc') // thumbnail
      expect(params[5]).toBe('sales,dashboard') // tags
      expect(params[6]).toBe('proj_abc123') // project_id
      expect(params[7]).toBe('conv_xyz789') // source_conversation_id
      // params[8] and params[9] are timestamps (created_at, updated_at)
      expect(typeof params[8]).toBe('string') // created_at
      expect(typeof params[9]).toBe('string') // updated_at
    })

    test('6a-UNIT-002: save with projectId makes it project-scoped', async () => {
      await saveArtifact({
        name: 'Project Widget',
        spec: '{}',
        projectId: 'proj_abc123',
      })

      const [, params] = mockDb.execute.mock.calls[0]
      expect(params[6]).toBe('proj_abc123')
    })

    test('6a-UNIT-003: save without projectId makes it global (null)', async () => {
      await saveArtifact({
        name: 'Global Widget',
        spec: '{}',
      })

      const [, params] = mockDb.execute.mock.calls[0]
      expect(params[6]).toBeNull() // project_id
    })

    test('6a-UNIT-004: optional fields default to null', async () => {
      await saveArtifact({
        name: 'Minimal',
        spec: '{}',
      })

      const [, params] = mockDb.execute.mock.calls[0]
      expect(params[2]).toBeNull() // description
      expect(params[4]).toBeNull() // thumbnail
      expect(params[5]).toBeNull() // tags
      expect(params[6]).toBeNull() // project_id
      expect(params[7]).toBeNull() // source_conversation_id
    })
  })

  describe('listArtifacts', () => {
    test('6a-UNIT-005: returns non-archived artifacts only', async () => {
      const mockRows = [
        { id: 'art_001', name: 'Widget A', is_archived: 0 },
        { id: 'art_002', name: 'Widget B', is_archived: 0 },
      ]
      mockDb.select.mockResolvedValueOnce(mockRows)

      const result = await listArtifacts()

      expect(result).toEqual(mockRows)
      expect(mockDb.select).toHaveBeenCalledTimes(1)
      const [sql] = mockDb.select.mock.calls[0]
      expect(sql).toContain('is_archived = 0')
      expect(sql).toContain('ORDER BY created_at DESC')
    })

    test('6a-UNIT-006: listArtifacts with projectId filters by project', async () => {
      const mockRows = [{ id: 'art_003', name: 'Project Widget', project_id: 'proj_abc' }]
      mockDb.select.mockResolvedValueOnce(mockRows)

      const result = await listArtifacts('proj_abc')

      expect(result).toEqual(mockRows)
      const [sql, params] = mockDb.select.mock.calls[0]
      expect(sql).toContain('project_id = ?')
      expect(params).toContain('proj_abc')
    })
  })

  describe('getArtifact', () => {
    test('6a-UNIT-007: retrieves artifact by ID', async () => {
      const mockRow = { id: 'art_001', name: 'Widget A', spec: '{}' }
      mockDb.select.mockResolvedValueOnce([mockRow])

      const result = await getArtifact('art_001')

      expect(result).toEqual(mockRow)
      const [sql, params] = mockDb.select.mock.calls[0]
      expect(sql).toContain('WHERE id = ?')
      expect(params).toEqual(['art_001'])
    })

    test('6a-UNIT-008: returns null when artifact not found', async () => {
      mockDb.select.mockResolvedValueOnce([])

      const result = await getArtifact('art_nonexistent')

      expect(result).toBeNull()
    })
  })

  describe('searchArtifacts', () => {
    test('6a-UNIT-009: matches name, tags, and description with LIKE', async () => {
      const mockRows = [{ id: 'art_001', name: 'Sales Dashboard' }]
      mockDb.select.mockResolvedValueOnce(mockRows)

      const result = await searchArtifacts('sales')

      expect(result).toEqual(mockRows)
      const [sql, params] = mockDb.select.mock.calls[0]
      expect(sql).toContain('name LIKE ?')
      expect(sql).toContain('tags LIKE ?')
      expect(sql).toContain('description LIKE ?')
      // All three LIKE params should contain the search term wrapped in %
      expect(params[0]).toBe('%sales%')
      expect(params[1]).toBe('%sales%')
      expect(params[2]).toBe('%sales%')
    })
  })

  describe('updateArtifact', () => {
    test('6a-UNIT-010: updates name, description, tags and bumps updated_at', async () => {
      await updateArtifact('art_001', {
        name: 'Updated Name',
        description: 'New description',
        tags: 'new,tags',
      })

      expect(mockDb.execute).toHaveBeenCalledTimes(1)
      const [sql, params] = mockDb.execute.mock.calls[0]
      expect(sql).toContain('UPDATE canvas_artifacts')
      expect(sql).toContain('name = ?')
      expect(sql).toContain('description = ?')
      expect(sql).toContain('tags = ?')
      expect(sql).toContain('updated_at = ?')
      expect(params[0]).toBe('Updated Name')
      expect(params[1]).toBe('New description')
      expect(params[2]).toBe('new,tags')
      // params[3] = updated_at (ISO timestamp)
      expect(typeof params[3]).toBe('string')
      // params[4] = id
      expect(params[4]).toBe('art_001')
    })

    test('6a-UNIT-010b: partial update (only name) does not include description or tags in SET', async () => {
      await updateArtifact('art_001', { name: 'New Name' })

      expect(mockDb.execute).toHaveBeenCalledTimes(1)
      const [sql, params] = mockDb.execute.mock.calls[0]
      expect(sql).toContain('name = ?')
      expect(sql).not.toContain('description = ?')
      expect(sql).not.toContain('tags = ?')
      // params: name, updated_at, id
      expect(params[0]).toBe('New Name')
      expect(typeof params[1]).toBe('string') // updated_at
      expect(params[2]).toBe('art_001')       // id
    })

    test('6a-UNIT-010c: no-op when no fields provided', async () => {
      await updateArtifact('art_001', {})

      expect(mockDb.execute).not.toHaveBeenCalled()
    })
  })

  describe('archiveArtifact', () => {
    test('6a-UNIT-011: sets is_archived=1 and updates updated_at', async () => {
      await archiveArtifact('art_001')

      expect(mockDb.execute).toHaveBeenCalledTimes(1)
      const [sql, params] = mockDb.execute.mock.calls[0]
      expect(sql).toContain('is_archived = 1')
      expect(params).toHaveLength(2)
      // params[0] = updated_at, params[1] = id
      expect(typeof params[0]).toBe('string')
      expect(params[1]).toBe('art_001')
    })
  })

  describe('deleteArtifact', () => {
    test('6a-UNIT-012: deletes artifact by ID', async () => {
      await deleteArtifact('art_001')

      expect(mockDb.execute).toHaveBeenCalledTimes(1)
      const [sql, params] = mockDb.execute.mock.calls[0]
      expect(sql).toContain('DELETE FROM canvas_artifacts')
      expect(params).toEqual(['art_001'])
    })
  })
})
