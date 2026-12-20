/**
 * Tests for session query commands (Phases 3+4)
 *
 * Phase 3: getSessionsByProject - Filter sessions by project ID
 * Phase 4: getProjectSessionCounts - Get session counts per project
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Mock Tauri APIs
const mockInvoke = vi.fn()

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

// Import after mocking
import {
  getSessionsByProject,
  getProjectSessionCounts,
  type ProjectSessionCount,
} from '@/lib/ipc/session'
import type { SessionMetadata } from '@/stores/sessionStore'

describe('getSessionsByProject', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.resetAllMocks()
  })

  it('calls invoke with correct command and parameters', async () => {
    mockInvoke.mockResolvedValueOnce([])

    await getSessionsByProject('project-123', 10)

    expect(mockInvoke).toHaveBeenCalledWith('get_sessions_by_project', {
      projectId: 'project-123',
      limit: 10,
      offset: 0,
    })
  })

  it('uses default limit of 10 when not specified', async () => {
    mockInvoke.mockResolvedValueOnce([])

    await getSessionsByProject('project-123')

    expect(mockInvoke).toHaveBeenCalledWith('get_sessions_by_project', {
      projectId: 'project-123',
      limit: 10,
      offset: 0,
    })
  })

  it('returns sessions with matching projectId', async () => {
    const mockSessions: SessionMetadata[] = [
      {
        id: 'session-1',
        conversationId: 'conv-1',
        displayName: 'Project Session 1',
        title: 'Working on feature X',
        type: 'project',
        lastActive: '2026-02-06T10:00:00Z',
        messageCount: 5,
        projectId: 'project-123',
      },
      {
        id: 'session-2',
        conversationId: 'conv-2',
        displayName: 'Project Session 2',
        type: 'project',
        lastActive: '2026-02-06T09:00:00Z',
        messageCount: 3,
        projectId: 'project-123',
      },
    ]
    mockInvoke.mockResolvedValueOnce(mockSessions)

    const result = await getSessionsByProject('project-123', 10)

    expect(result).toHaveLength(2)
    expect(result[0].projectId).toBe('project-123')
    expect(result[1].projectId).toBe('project-123')
  })

  it('returns empty array when no sessions match', async () => {
    mockInvoke.mockResolvedValueOnce([])

    const result = await getSessionsByProject('nonexistent-project')

    expect(result).toEqual([])
  })

  it('throws error when invoke fails', async () => {
    mockInvoke.mockRejectedValueOnce(new Error('Database error'))

    await expect(getSessionsByProject('project-123')).rejects.toThrow(
      'Failed to get sessions by project: Error: Database error'
    )
  })
})

describe('getProjectSessionCounts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.resetAllMocks()
  })

  it('calls invoke with correct command', async () => {
    mockInvoke.mockResolvedValueOnce([])

    await getProjectSessionCounts()

    expect(mockInvoke).toHaveBeenCalledWith('get_project_session_counts')
  })

  it('returns counts grouped by projectId', async () => {
    const mockCounts: ProjectSessionCount[] = [
      { projectId: 'project-123', sessionCount: 5 },
      { projectId: 'project-456', sessionCount: 3 },
      { projectId: 'project-789', sessionCount: 1 },
    ]
    mockInvoke.mockResolvedValueOnce(mockCounts)

    const result = await getProjectSessionCounts()

    expect(result).toHaveLength(3)
    expect(result[0]).toEqual({ projectId: 'project-123', sessionCount: 5 })
    expect(result[1]).toEqual({ projectId: 'project-456', sessionCount: 3 })
  })

  it('returns empty array when no projects have sessions', async () => {
    mockInvoke.mockResolvedValueOnce([])

    const result = await getProjectSessionCounts()

    expect(result).toEqual([])
  })

  it('throws error when invoke fails', async () => {
    mockInvoke.mockRejectedValueOnce(new Error('Query failed'))

    await expect(getProjectSessionCounts()).rejects.toThrow(
      'Failed to get project session counts: Error: Query failed'
    )
  })
})
