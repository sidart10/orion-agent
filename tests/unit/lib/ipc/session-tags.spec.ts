/**
 * Tests for session tags infrastructure (IPC wrappers)
 *
 * Task: Tag sessions with metadata labels
 * Task: Update context summary for PostCompact hook
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Mock Tauri APIs
const mockInvoke = vi.fn()

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

// Import after mocking
import {
  tagSession,
  updateContextSummary,
} from '@/lib/ipc/session'
import type { SessionMetadata } from '@/stores/sessionStore'

describe('tagSession', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.resetAllMocks()
  })

  it('calls invoke with correct command and joined tags', async () => {
    mockInvoke.mockResolvedValueOnce(undefined)

    await tagSession('conv-123', ['project:orion', 'type:daily'])

    expect(mockInvoke).toHaveBeenCalledWith('tag_session', {
      conversationId: 'conv-123',
      tags: 'project:orion,type:daily',
    })
  })

  it('sends empty string for empty tags array', async () => {
    mockInvoke.mockResolvedValueOnce(undefined)

    await tagSession('conv-123', [])

    expect(mockInvoke).toHaveBeenCalledWith('tag_session', {
      conversationId: 'conv-123',
      tags: '',
    })
  })

  it('handles single tag correctly', async () => {
    mockInvoke.mockResolvedValueOnce(undefined)

    await tagSession('conv-456', ['priority:high'])

    expect(mockInvoke).toHaveBeenCalledWith('tag_session', {
      conversationId: 'conv-456',
      tags: 'priority:high',
    })
  })

  it('throws error when invoke fails', async () => {
    mockInvoke.mockRejectedValueOnce(new Error('Database error'))

    await expect(tagSession('conv-123', ['tag:value'])).rejects.toThrow(
      'Failed to tag session: Error: Database error'
    )
  })
})

describe('updateContextSummary', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.resetAllMocks()
  })

  it('calls invoke with correct command and parameters', async () => {
    mockInvoke.mockResolvedValueOnce(undefined)

    await updateContextSummary('conv-123', 'User worked on auth module refactoring')

    expect(mockInvoke).toHaveBeenCalledWith('update_context_summary', {
      conversationId: 'conv-123',
      summary: 'User worked on auth module refactoring',
    })
  })

  it('handles empty summary', async () => {
    mockInvoke.mockResolvedValueOnce(undefined)

    await updateContextSummary('conv-456', '')

    expect(mockInvoke).toHaveBeenCalledWith('update_context_summary', {
      conversationId: 'conv-456',
      summary: '',
    })
  })

  it('throws error when invoke fails', async () => {
    mockInvoke.mockRejectedValueOnce(new Error('Query failed'))

    await expect(updateContextSummary('conv-123', 'summary')).rejects.toThrow(
      'Failed to update context summary: Error: Query failed'
    )
  })
})

describe('SessionMetadata tags field', () => {
  it('accepts tags as optional string in SessionMetadata', () => {
    // Verify the type accepts tags
    const session: SessionMetadata = {
      id: 'session-1',
      conversationId: 'conv-1',
      displayName: 'Test Session',
      type: 'adhoc',
      lastActive: '2026-03-29T10:00:00Z',
      messageCount: 5,
      tags: 'project:orion,type:daily',
    }

    expect(session.tags).toBe('project:orion,type:daily')
  })

  it('allows SessionMetadata without tags (backward compatible)', () => {
    const session: SessionMetadata = {
      id: 'session-2',
      conversationId: 'conv-2',
      displayName: 'Old Session',
      type: 'daily',
      lastActive: '2026-03-29T10:00:00Z',
      messageCount: 3,
    }

    expect(session.tags).toBeUndefined()
  })
})
