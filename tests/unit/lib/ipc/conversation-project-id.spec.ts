/**
 * Conversation Project ID Persistence Tests
 * Phase 4: Right Sidebar Project Context
 *
 * Tests for updateConversationProjectId - persists user's project selection
 * back to the conversation record.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Override global mock from setup.tsx to use actual implementation
// (setup.tsx mocks the entire module, but we need the real function to test invoke calls)
vi.mock('@/lib/ipc/conversation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ipc/conversation')>()
  return {
    ...actual,
  }
})

import { invoke } from '@tauri-apps/api/core'

describe('updateConversationProjectId', () => {
  // Lazy import pattern for TDD (function may not exist yet)
  let updateConversationProjectId: typeof import('@/lib/ipc/conversation').updateConversationProjectId

  beforeEach(async () => {
    vi.clearAllMocks()
    const module = await import('@/lib/ipc/conversation')
    updateConversationProjectId = module.updateConversationProjectId
  })

  // ===========================================================================
  // Test 1: Happy Path - Update with Valid Project ID
  // ===========================================================================

  it('calls invoke with update_conversation_project_id command and correct parameters', async () => {
    vi.mocked(invoke).mockResolvedValueOnce(undefined)

    await updateConversationProjectId('conv_123', 'proj_website-redesign')

    expect(invoke).toHaveBeenCalledWith('update_conversation_project_id', {
      conversationId: 'conv_123',
      projectId: 'proj_website-redesign',
    })
  })

  // ===========================================================================
  // Test 2: Clear Project Association (null projectId)
  // ===========================================================================

  it('handles null projectId to clear project association', async () => {
    vi.mocked(invoke).mockResolvedValueOnce(undefined)

    await updateConversationProjectId('conv_456', null)

    expect(invoke).toHaveBeenCalledWith('update_conversation_project_id', {
      conversationId: 'conv_456',
      projectId: null,
    })
  })

  // ===========================================================================
  // Test 3: Success Resolution
  // ===========================================================================

  it('resolves without throwing on success', async () => {
    vi.mocked(invoke).mockResolvedValueOnce(undefined)

    await expect(
      updateConversationProjectId('conv_789', 'proj_mobile-app')
    ).resolves.toBeUndefined()
  })

  // ===========================================================================
  // Test 4: Error Handling - Database Error
  // ===========================================================================

  it('throws on IPC error with descriptive message', async () => {
    vi.mocked(invoke).mockRejectedValueOnce(
      new Error('Database constraint violation')
    )

    await expect(
      updateConversationProjectId('conv_bad', 'proj_nonexistent')
    ).rejects.toThrow('Failed to update conversation project')
  })

  // ===========================================================================
  // Test 5: Error Handling - Non-Existent Conversation
  // ===========================================================================

  it('throws when conversation does not exist', async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error('No rows updated'))

    await expect(
      updateConversationProjectId('conv_nonexistent', 'proj_valid')
    ).rejects.toThrow()
  })

  // ===========================================================================
  // Test 6: Logging - Success
  // ===========================================================================

  it('logs success message with project ID', async () => {
    const consoleSpy = vi.spyOn(console, 'log')
    vi.mocked(invoke).mockResolvedValueOnce(undefined)

    await updateConversationProjectId('conv_123', 'proj_my-project')

    expect(consoleSpy).toHaveBeenCalledWith(
      expect.stringContaining('[conversation]'),
      expect.stringContaining('proj_my-project')
    )
    consoleSpy.mockRestore()
  })

  // ===========================================================================
  // Test 7: Logging - Error
  // ===========================================================================

  it('logs error when invoke fails', async () => {
    const consoleSpy = vi.spyOn(console, 'error')
    vi.mocked(invoke).mockRejectedValueOnce(new Error('DB error'))

    try {
      await updateConversationProjectId('conv_123', 'proj_failing')
    } catch {
      // Expected to throw
    }

    expect(consoleSpy).toHaveBeenCalledWith(
      expect.stringContaining('[conversation]'),
      expect.anything()
    )
    consoleSpy.mockRestore()
  })

  // ===========================================================================
  // Test 8: Edge Case - Empty String Project ID
  // ===========================================================================

  it('treats empty string projectId as clearing association', async () => {
    vi.mocked(invoke).mockResolvedValueOnce(undefined)

    await updateConversationProjectId('conv_123', '')

    // Empty string should be normalized to null
    expect(invoke).toHaveBeenCalledWith('update_conversation_project_id', {
      conversationId: 'conv_123',
      projectId: null,
    })
  })

  // ===========================================================================
  // Test 9: Edge Case - Conversation ID Format Variations
  // ===========================================================================

  describe('works with various conversation ID formats', () => {
    beforeEach(() => {
      vi.mocked(invoke).mockResolvedValue(undefined)
    })

    afterEach(() => {
      vi.clearAllMocks()
    })

    it('handles adhoc conversation IDs', async () => {
      await updateConversationProjectId('conv_adhoc-uuid', 'proj_test')

      expect(invoke).toHaveBeenCalledWith('update_conversation_project_id', {
        conversationId: 'conv_adhoc-uuid',
        projectId: 'proj_test',
      })
    })

    it('handles daily conversation IDs', async () => {
      await updateConversationProjectId('conv_daily_2026-02-04', 'proj_test')

      expect(invoke).toHaveBeenCalledWith('update_conversation_project_id', {
        conversationId: 'conv_daily_2026-02-04',
        projectId: 'proj_test',
      })
    })

    it('handles project conversation IDs', async () => {
      await updateConversationProjectId('conv_project-my-project', 'proj_other')

      expect(invoke).toHaveBeenCalledWith('update_conversation_project_id', {
        conversationId: 'conv_project-my-project',
        projectId: 'proj_other',
      })
    })
  })
})
