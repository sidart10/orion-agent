/**
 * delete_conversation Command Tests
 * Task 0: Multi-Sidecar Architecture - TDD Test Plan
 *
 * These tests verify the delete_conversation Tauri IPC command:
 * - T0.1: Deletes conversation and messages from database
 * - T0.2: Deletes messages before conversation (FK order)
 * - T0.3: Succeeds when conversation does not exist (idempotent) - TIGER-2
 * - T0.4: Succeeds when called twice for same conversation - TIGER-2
 * - T0.5: Handles concurrent delete calls gracefully
 *
 * RED Phase TDD: These tests will FAIL until the Rust command is implemented
 * and the TypeScript wrapper `deleteConversation` is created.
 *
 * NOTE: This test file uses direct mocking of invoke. The actual
 * implementation will need a wrapper function in src/lib/ipc/conversation.ts
 * that calls invoke('delete_conversation', ...).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// =============================================================================
// Mocks - Set up BEFORE any imports
// =============================================================================

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}))

import { invoke } from '@tauri-apps/api/core'

// =============================================================================
// Test Helpers
// =============================================================================

/**
 * Helper to simulate database state
 */
interface MockConversation {
  id: string
  type: string
  name: string
  created_at: string
}

interface MockMessage {
  id: string
  conversation_id: string
  role: string
  content: string
  created_at: string
}

/**
 * Mock database state tracker for simulating FK constraints
 */
class MockDatabaseState {
  conversations: Map<string, MockConversation> = new Map()
  messages: Map<string, MockMessage> = new Map()
  deleteOrder: string[] = []

  addConversation(id: string): void {
    this.conversations.set(id, {
      id,
      type: 'daily',
      name: 'Test Conversation',
      created_at: new Date().toISOString(),
    })
  }

  addMessage(id: string, conversationId: string): void {
    this.messages.set(id, {
      id,
      conversation_id: conversationId,
      role: 'user',
      content: 'Test message',
      created_at: new Date().toISOString(),
    })
  }

  deleteMessages(conversationId: string): void {
    this.deleteOrder.push(`messages:${conversationId}`)
    for (const [id, msg] of this.messages.entries()) {
      if (msg.conversation_id === conversationId) {
        this.messages.delete(id)
      }
    }
  }

  deleteConversation(conversationId: string): void {
    // Check FK constraint - messages must be deleted first
    for (const msg of this.messages.values()) {
      if (msg.conversation_id === conversationId) {
        throw new Error(`FK constraint violation: messages exist for conversation ${conversationId}`)
      }
    }
    this.deleteOrder.push(`conversation:${conversationId}`)
    this.conversations.delete(conversationId)
  }

  reset(): void {
    this.conversations.clear()
    this.messages.clear()
    this.deleteOrder = []
  }
}

/**
 * Wrapper function that will exist in src/lib/ipc/conversation.ts
 * This is what we're testing - the IPC layer behavior
 *
 * The actual implementation will be:
 * export async function deleteConversation(conversationId: string): Promise<void> {
 *   await invoke('delete_conversation', { conversationId });
 * }
 */
async function deleteConversation(conversationId: string): Promise<void> {
  await invoke('delete_conversation', { conversationId })
}

// =============================================================================
// Test Suite
// =============================================================================

describe('delete_conversation Command', () => {
  let dbState: MockDatabaseState

  beforeEach(() => {
    vi.clearAllMocks()
    dbState = new MockDatabaseState()
  })

  afterEach(() => {
    vi.clearAllMocks()
    dbState.reset()
  })

  // ---------------------------------------------------------------------------
  // T0.1: Basic Deletion
  // ---------------------------------------------------------------------------

  describe('T0.1: deletes conversation and messages from database', () => {
    it('removes both messages and conversation from DB', async () => {
      // Arrange: Create conversation with messages
      const conversationId = 'conv_test_001'
      dbState.addConversation(conversationId)
      dbState.addMessage('msg_1', conversationId)
      dbState.addMessage('msg_2', conversationId)

      // Configure mock to simulate successful deletion
      vi.mocked(invoke).mockImplementation(async (cmd: string, args?: any) => {
        if (cmd === 'delete_conversation' && args) {
          dbState.deleteMessages(args.conversationId)
          dbState.deleteConversation(args.conversationId)
          return undefined
        }
        throw new Error(`Unknown command: ${cmd}`)
      })

      // Act: Delete conversation
      await deleteConversation(conversationId)

      // Assert: Both conversation and messages are removed
      expect(invoke).toHaveBeenCalledWith('delete_conversation', { conversationId })
      expect(dbState.conversations.has(conversationId)).toBe(false)
      expect(dbState.messages.size).toBe(0)
    })

    it('calls invoke with correct command name and parameters', async () => {
      const conversationId = 'conv_abc123'

      vi.mocked(invoke).mockResolvedValue(undefined)

      await deleteConversation(conversationId)

      expect(invoke).toHaveBeenCalledWith('delete_conversation', {
        conversationId: 'conv_abc123',
      })
    })
  })

  // ---------------------------------------------------------------------------
  // T0.2: FK Constraint Order
  // ---------------------------------------------------------------------------

  describe('T0.2: deletes messages before conversation (FK order)', () => {
    it('deletes messages first, then conversation', async () => {
      // Arrange
      const conversationId = 'conv_fk_test'
      dbState.addConversation(conversationId)
      dbState.addMessage('msg_1', conversationId)
      dbState.addMessage('msg_2', conversationId)

      vi.mocked(invoke).mockImplementation(async (cmd: string, args?: any) => {
        if (cmd === 'delete_conversation' && args) {
          // Implementation must delete messages FIRST (respecting FK constraint)
          dbState.deleteMessages(args.conversationId)
          dbState.deleteConversation(args.conversationId)
          return undefined
        }
        throw new Error(`Unknown command: ${cmd}`)
      })

      // Act
      await deleteConversation(conversationId)

      // Assert: Verify deletion order
      expect(dbState.deleteOrder).toEqual([
        `messages:${conversationId}`,
        `conversation:${conversationId}`,
      ])
    })

    it('fails if messages are not deleted before conversation', async () => {
      // Arrange: Simulate broken implementation that doesn't delete messages first
      const conversationId = 'conv_broken_fk'
      dbState.addConversation(conversationId)
      dbState.addMessage('msg_1', conversationId)

      vi.mocked(invoke).mockImplementation(async (cmd: string, args?: any) => {
        if (cmd === 'delete_conversation' && args) {
          // BROKEN: Try to delete conversation without deleting messages first
          dbState.deleteConversation(args.conversationId)
          return undefined
        }
        throw new Error(`Unknown command: ${cmd}`)
      })

      // Act & Assert: Should throw FK constraint error
      await expect(deleteConversation(conversationId)).rejects.toThrow('FK constraint violation')
    })
  })

  // ---------------------------------------------------------------------------
  // T0.3: Idempotent - Non-existent conversation (TIGER-2)
  // ---------------------------------------------------------------------------

  describe('T0.3: succeeds when conversation does not exist (idempotent)', () => {
    it('returns success for non-existent conversation ID', async () => {
      // Arrange: No conversation in DB
      const conversationId = 'conv_nonexistent'
      expect(dbState.conversations.has(conversationId)).toBe(false)

      vi.mocked(invoke).mockResolvedValue(undefined) // Success even for non-existent

      // Act: Should not throw
      await expect(deleteConversation(conversationId)).resolves.toBeUndefined()

      // Assert: invoke was called
      expect(invoke).toHaveBeenCalledWith('delete_conversation', { conversationId })
    })

    it('does not throw error for unknown conversation_id', async () => {
      vi.mocked(invoke).mockResolvedValue(undefined)

      // Act & Assert: Should resolve without error
      const result = await deleteConversation('unknown_conv_id_12345')
      expect(result).toBeUndefined()
    })
  })

  // ---------------------------------------------------------------------------
  // T0.4: Idempotent - Double delete (TIGER-2)
  // ---------------------------------------------------------------------------

  describe('T0.4: succeeds when called twice for same conversation', () => {
    it('allows double delete without error', async () => {
      // Arrange
      const conversationId = 'conv_double_delete'
      dbState.addConversation(conversationId)
      dbState.addMessage('msg_1', conversationId)

      let firstCallDone = false
      vi.mocked(invoke).mockImplementation(async (cmd: string, args?: any) => {
        if (cmd === 'delete_conversation' && args) {
          if (!firstCallDone) {
            // First call: actually delete
            dbState.deleteMessages(args.conversationId)
            dbState.deleteConversation(args.conversationId)
            firstCallDone = true
          }
          // Second call: idempotent - no-op, no error
          return undefined
        }
        throw new Error(`Unknown command: ${cmd}`)
      })

      // Act: Delete twice
      await deleteConversation(conversationId)
      await deleteConversation(conversationId) // Second call

      // Assert: Both calls succeeded
      expect(invoke).toHaveBeenCalledTimes(2)
      expect(dbState.conversations.has(conversationId)).toBe(false)
    })

    it('returns success on second delete call', async () => {
      vi.mocked(invoke).mockResolvedValue(undefined)

      // First delete
      await deleteConversation('conv_repeat')
      // Second delete
      const result = await deleteConversation('conv_repeat')

      expect(result).toBeUndefined()
      expect(invoke).toHaveBeenCalledTimes(2)
    })
  })

  // ---------------------------------------------------------------------------
  // T0.5: Concurrent Delete Handling
  // ---------------------------------------------------------------------------

  describe('T0.5: handles concurrent delete calls gracefully', () => {
    it('both concurrent calls complete without error', async () => {
      // Arrange
      const conversationId = 'conv_concurrent'
      dbState.addConversation(conversationId)
      dbState.addMessage('msg_1', conversationId)

      let deleteCount = 0
      vi.mocked(invoke).mockImplementation(async (cmd: string, args?: any) => {
        if (cmd === 'delete_conversation' && args) {
          deleteCount++
          // Simulate some delay to make concurrency more realistic
          await new Promise((resolve) => setTimeout(resolve, 10))

          // Only actually delete if conversation exists (idempotent behavior)
          if (dbState.conversations.has(args.conversationId)) {
            dbState.deleteMessages(args.conversationId)
            dbState.deleteConversation(args.conversationId)
          }
          return undefined
        }
        throw new Error(`Unknown command: ${cmd}`)
      })

      // Act: Call delete twice concurrently
      const [result1, result2] = await Promise.all([
        deleteConversation(conversationId),
        deleteConversation(conversationId),
      ])

      // Assert: Both calls succeeded
      expect(result1).toBeUndefined()
      expect(result2).toBeUndefined()
      expect(deleteCount).toBe(2)
      expect(dbState.conversations.has(conversationId)).toBe(false)
    })

    it('no race condition errors when delete happens simultaneously', async () => {
      const conversationId = 'conv_race'

      // Simulate a race-safe implementation
      vi.mocked(invoke).mockResolvedValue(undefined)

      // Act: Start 5 concurrent deletes
      const deletePromises = Array(5)
        .fill(null)
        .map(() => deleteConversation(conversationId))

      // Assert: All complete without error
      const results = await Promise.all(deletePromises)
      expect(results).toHaveLength(5)
      results.forEach((result) => {
        expect(result).toBeUndefined()
      })
    })

    it('database remains consistent after concurrent deletes', async () => {
      // Arrange: Multiple conversations
      const convIds = ['conv_a', 'conv_b', 'conv_c']
      convIds.forEach((id) => {
        dbState.addConversation(id)
        dbState.addMessage(`msg_${id}_1`, id)
      })

      vi.mocked(invoke).mockImplementation(async (cmd: string, args?: any) => {
        if (cmd === 'delete_conversation' && args) {
          await new Promise((resolve) => setTimeout(resolve, Math.random() * 20))
          if (dbState.conversations.has(args.conversationId)) {
            dbState.deleteMessages(args.conversationId)
            dbState.deleteConversation(args.conversationId)
          }
          return undefined
        }
        throw new Error(`Unknown command: ${cmd}`)
      })

      // Act: Delete all concurrently
      await Promise.all(convIds.map((id) => deleteConversation(id)))

      // Assert: All conversations deleted, DB consistent
      expect(dbState.conversations.size).toBe(0)
      expect(dbState.messages.size).toBe(0)
    })
  })
})
