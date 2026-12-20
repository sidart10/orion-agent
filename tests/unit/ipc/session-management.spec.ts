/**
 * Session Management IPC Functions Tests
 * Phase 4-7: renameSession, deleteSession
 *
 * Note: @/lib/ipc/conversation is globally mocked in tests/setup.tsx.
 * These tests verify the real implementation by unmocking and re-importing.
 *
 * Test ID Convention: SM-IPC-{SEQ}
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { invoke } from '@tauri-apps/api/core'

// The global setup.tsx mocks @/lib/ipc/conversation.
// We need the REAL implementation for these tests.
// Use vi.importActual to get the real exports.
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  listen: vi.fn().mockResolvedValue(() => {}),
}))

// Unmock the conversation module so we get the real implementation
vi.unmock('@/lib/ipc/conversation')

// Now import the real functions (they'll use our mocked invoke)
const { renameSession, deleteSession } = await import('@/lib/ipc/conversation')

beforeEach(() => {
  vi.clearAllMocks()
})

describe('renameSession', () => {
  // SM-IPC-001: Calls invoke with correct command and args
  it('SM-IPC-001: calls invoke with rename_session command', async () => {
    vi.mocked(invoke).mockResolvedValueOnce(undefined)
    await renameSession('conv_123', 'New Title')
    expect(invoke).toHaveBeenCalledWith('rename_session', {
      conversationId: 'conv_123',
      newTitle: 'New Title',
    })
  })

  // SM-IPC-002: Throws on failure
  it('SM-IPC-002: throws on failure', async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error('DB error'))
    await expect(renameSession('conv_123', 'Title')).rejects.toThrow('Failed to rename session')
  })
})

describe('deleteSession', () => {
  // SM-IPC-005: Calls invoke with correct command
  it('SM-IPC-005: calls invoke with delete_conversation command', async () => {
    vi.mocked(invoke).mockResolvedValueOnce(undefined)
    await deleteSession('conv_123')
    expect(invoke).toHaveBeenCalledWith('delete_conversation', {
      conversationId: 'conv_123',
    })
  })

  // SM-IPC-006: Throws on failure
  it('SM-IPC-006: throws on failure', async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error('DB error'))
    await expect(deleteSession('conv_123')).rejects.toThrow('Failed to delete session')
  })
})
