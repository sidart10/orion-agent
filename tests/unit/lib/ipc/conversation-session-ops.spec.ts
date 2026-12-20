/**
 * IPC Wrappers for Session Operations
 * Phase 5+6: renameSession, deleteSession
 *
 * Tests that the IPC functions call invoke with the correct
 * command names and parameter shapes.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mock Tauri invoke
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}))

// Override global mock from setup.tsx to use actual implementation
vi.mock('@/lib/ipc/conversation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ipc/conversation')>()
  return { ...actual }
})

import { invoke } from '@tauri-apps/api/core'
import {
  renameSession,
  deleteSession,
} from '@/lib/ipc/conversation'

describe('session operation IPC wrappers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  // =========================================================================
  // renameSession
  // =========================================================================

  describe('renameSession', () => {
    it('calls invoke with rename_session command and correct params', async () => {
      vi.mocked(invoke).mockResolvedValueOnce(undefined)

      await renameSession('conv_123', 'New Session Title')

      expect(invoke).toHaveBeenCalledWith('rename_session', {
        conversationId: 'conv_123',
        newTitle: 'New Session Title',
      })
    })

    it('resolves on success', async () => {
      vi.mocked(invoke).mockResolvedValueOnce(undefined)
      await expect(renameSession('conv_1', 'Title')).resolves.toBeUndefined()
    })

    it('rejects when invoke fails', async () => {
      vi.mocked(invoke).mockRejectedValueOnce(new Error('DB error'))
      await expect(renameSession('conv_1', 'Title')).rejects.toThrow()
    })
  })

  // =========================================================================
  // deleteSession
  // =========================================================================

  describe('deleteSession', () => {
    it('calls invoke with delete_conversation command', async () => {
      vi.mocked(invoke).mockResolvedValueOnce(undefined)

      await deleteSession('conv_789')

      expect(invoke).toHaveBeenCalledWith('delete_conversation', {
        conversationId: 'conv_789',
      })
    })

    it('resolves on success', async () => {
      vi.mocked(invoke).mockResolvedValueOnce(undefined)
      await expect(deleteSession('conv_1')).resolves.toBeUndefined()
    })

    it('rejects when invoke fails', async () => {
      vi.mocked(invoke).mockRejectedValueOnce(new Error('FK violation'))
      await expect(deleteSession('conv_1')).rejects.toThrow()
    })
  })
})
