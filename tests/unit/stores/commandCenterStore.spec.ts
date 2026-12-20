/**
 * commandCenterStore — unit tests
 *
 * Tests for the Zustand store that surfaces AskUser questions from
 * background sessions to the Command Center dashboard.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'

// ---------------------------------------------------------------------------
// Mocks (zustand internals need no mock — we test the real store)
// ---------------------------------------------------------------------------

// Reset modules between tests so the store is fresh each time
beforeEach(() => {
  vi.resetModules()
})

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makePendingAskUser(overrides: Record<string, unknown> = {}) {
  return {
    conversationId: 'conv_abc',
    requestId: 'req_001',
    question: 'Should I proceed?',
    options: [],
    sessionTitle: 'Test Session',
    timestamp: Date.now(),
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('commandCenterStore', () => {
  // ─── Initial State ──────────────────────────────────────────────────────

  describe('initial state', () => {
    it('should start with an empty pendingAskUsers array', async () => {
      const { useCommandCenterStore } = await import(
        '@/stores/commandCenterStore'
      )
      const state = useCommandCenterStore.getState()
      expect(state.pendingAskUsers).toEqual([])
    })

    it('should expose addAskUser, removeAskUser, and clearAskUsersForSession actions', async () => {
      const { useCommandCenterStore } = await import(
        '@/stores/commandCenterStore'
      )
      const state = useCommandCenterStore.getState()
      expect(typeof state.addAskUser).toBe('function')
      expect(typeof state.removeAskUser).toBe('function')
      expect(typeof state.clearAskUsersForSession).toBe('function')
    })
  })

  // ─── addAskUser ─────────────────────────────────────────────────────────

  describe('addAskUser', () => {
    it('should add an item to pendingAskUsers', async () => {
      const { useCommandCenterStore } = await import(
        '@/stores/commandCenterStore'
      )
      const item = makePendingAskUser()
      useCommandCenterStore.getState().addAskUser(item)

      const state = useCommandCenterStore.getState()
      expect(state.pendingAskUsers).toHaveLength(1)
      expect(state.pendingAskUsers[0].requestId).toBe('req_001')
    })

    it('should prepend new items (most recent first)', async () => {
      const { useCommandCenterStore } = await import(
        '@/stores/commandCenterStore'
      )
      const first = makePendingAskUser({ requestId: 'req_001' })
      const second = makePendingAskUser({ requestId: 'req_002' })

      useCommandCenterStore.getState().addAskUser(first)
      useCommandCenterStore.getState().addAskUser(second)

      const state = useCommandCenterStore.getState()
      expect(state.pendingAskUsers).toHaveLength(2)
      expect(state.pendingAskUsers[0].requestId).toBe('req_002')
      expect(state.pendingAskUsers[1].requestId).toBe('req_001')
    })

    it('should deduplicate by requestId — same requestId is not added twice', async () => {
      const { useCommandCenterStore } = await import(
        '@/stores/commandCenterStore'
      )
      const item = makePendingAskUser({ requestId: 'req_dup' })

      useCommandCenterStore.getState().addAskUser(item)
      useCommandCenterStore.getState().addAskUser(item)

      const state = useCommandCenterStore.getState()
      expect(state.pendingAskUsers).toHaveLength(1)
    })

    it('should allow items with different requestIds but same conversationId', async () => {
      const { useCommandCenterStore } = await import(
        '@/stores/commandCenterStore'
      )
      const a = makePendingAskUser({ requestId: 'req_A', conversationId: 'conv_same' })
      const b = makePendingAskUser({ requestId: 'req_B', conversationId: 'conv_same' })

      useCommandCenterStore.getState().addAskUser(a)
      useCommandCenterStore.getState().addAskUser(b)

      expect(useCommandCenterStore.getState().pendingAskUsers).toHaveLength(2)
    })

    it('should preserve existing items when adding a new one', async () => {
      const { useCommandCenterStore } = await import(
        '@/stores/commandCenterStore'
      )
      const existing = makePendingAskUser({ requestId: 'req_existing' })
      const fresh = makePendingAskUser({ requestId: 'req_fresh' })

      useCommandCenterStore.getState().addAskUser(existing)
      useCommandCenterStore.getState().addAskUser(fresh)

      const ids = useCommandCenterStore.getState().pendingAskUsers.map((p) => p.requestId)
      expect(ids).toContain('req_existing')
      expect(ids).toContain('req_fresh')
    })
  })

  // ─── removeAskUser ──────────────────────────────────────────────────────

  describe('removeAskUser', () => {
    it('should remove an item by requestId', async () => {
      const { useCommandCenterStore } = await import(
        '@/stores/commandCenterStore'
      )
      const item = makePendingAskUser({ requestId: 'req_remove' })
      useCommandCenterStore.getState().addAskUser(item)
      expect(useCommandCenterStore.getState().pendingAskUsers).toHaveLength(1)

      useCommandCenterStore.getState().removeAskUser('req_remove')
      expect(useCommandCenterStore.getState().pendingAskUsers).toHaveLength(0)
    })

    it('should leave other items untouched', async () => {
      const { useCommandCenterStore } = await import(
        '@/stores/commandCenterStore'
      )
      const a = makePendingAskUser({ requestId: 'req_keep' })
      const b = makePendingAskUser({ requestId: 'req_delete' })

      useCommandCenterStore.getState().addAskUser(a)
      useCommandCenterStore.getState().addAskUser(b)
      useCommandCenterStore.getState().removeAskUser('req_delete')

      const state = useCommandCenterStore.getState()
      expect(state.pendingAskUsers).toHaveLength(1)
      expect(state.pendingAskUsers[0].requestId).toBe('req_keep')
    })

    it('should be a no-op when requestId is not found', async () => {
      const { useCommandCenterStore } = await import(
        '@/stores/commandCenterStore'
      )
      const item = makePendingAskUser({ requestId: 'req_exists' })
      useCommandCenterStore.getState().addAskUser(item)

      useCommandCenterStore.getState().removeAskUser('req_nonexistent')
      expect(useCommandCenterStore.getState().pendingAskUsers).toHaveLength(1)
    })
  })

  // ─── clearAskUsersForSession ────────────────────────────────────────────

  describe('clearAskUsersForSession', () => {
    it('should remove all items for a given conversationId', async () => {
      const { useCommandCenterStore } = await import(
        '@/stores/commandCenterStore'
      )
      const a = makePendingAskUser({ requestId: 'req_1', conversationId: 'conv_target' })
      const b = makePendingAskUser({ requestId: 'req_2', conversationId: 'conv_target' })
      const c = makePendingAskUser({ requestId: 'req_3', conversationId: 'conv_other' })

      useCommandCenterStore.getState().addAskUser(a)
      useCommandCenterStore.getState().addAskUser(b)
      useCommandCenterStore.getState().addAskUser(c)
      expect(useCommandCenterStore.getState().pendingAskUsers).toHaveLength(3)

      useCommandCenterStore.getState().clearAskUsersForSession('conv_target')

      const remaining = useCommandCenterStore.getState().pendingAskUsers
      expect(remaining).toHaveLength(1)
      expect(remaining[0].conversationId).toBe('conv_other')
    })

    it('should be a no-op when no items match', async () => {
      const { useCommandCenterStore } = await import(
        '@/stores/commandCenterStore'
      )
      const item = makePendingAskUser({ conversationId: 'conv_a' })
      useCommandCenterStore.getState().addAskUser(item)

      useCommandCenterStore.getState().clearAskUsersForSession('conv_nonexistent')
      expect(useCommandCenterStore.getState().pendingAskUsers).toHaveLength(1)
    })

    it('should not affect items from other conversations', async () => {
      const { useCommandCenterStore } = await import(
        '@/stores/commandCenterStore'
      )
      const a = makePendingAskUser({ requestId: 'req_a', conversationId: 'conv_1' })
      const b = makePendingAskUser({ requestId: 'req_b', conversationId: 'conv_2' })
      const c = makePendingAskUser({ requestId: 'req_c', conversationId: 'conv_3' })

      useCommandCenterStore.getState().addAskUser(a)
      useCommandCenterStore.getState().addAskUser(b)
      useCommandCenterStore.getState().addAskUser(c)

      useCommandCenterStore.getState().clearAskUsersForSession('conv_2')

      const ids = useCommandCenterStore.getState().pendingAskUsers.map((p) => p.conversationId)
      expect(ids).toEqual(expect.arrayContaining(['conv_1', 'conv_3']))
      expect(ids).not.toContain('conv_2')
    })
  })

  // ─── Multiple sessions ──────────────────────────────────────────────────

  describe('multiple items from different sessions', () => {
    it('should track items from multiple conversations independently', async () => {
      const { useCommandCenterStore } = await import(
        '@/stores/commandCenterStore'
      )
      const items = [
        makePendingAskUser({ requestId: 'r1', conversationId: 'sess_A', question: 'Q1' }),
        makePendingAskUser({ requestId: 'r2', conversationId: 'sess_A', question: 'Q2' }),
        makePendingAskUser({ requestId: 'r3', conversationId: 'sess_B', question: 'Q3' }),
        makePendingAskUser({ requestId: 'r4', conversationId: 'sess_C', question: 'Q4' }),
      ]

      for (const item of items) {
        useCommandCenterStore.getState().addAskUser(item)
      }

      expect(useCommandCenterStore.getState().pendingAskUsers).toHaveLength(4)

      // Remove one from sess_A
      useCommandCenterStore.getState().removeAskUser('r1')
      expect(useCommandCenterStore.getState().pendingAskUsers).toHaveLength(3)

      // Clear all from sess_A (only r2 remains)
      useCommandCenterStore.getState().clearAskUsersForSession('sess_A')
      expect(useCommandCenterStore.getState().pendingAskUsers).toHaveLength(2)

      const remaining = useCommandCenterStore.getState().pendingAskUsers.map((p) => p.conversationId)
      expect(remaining).toEqual(expect.arrayContaining(['sess_B', 'sess_C']))
    })

    it('should support items with options (structured questions)', async () => {
      const { useCommandCenterStore } = await import(
        '@/stores/commandCenterStore'
      )
      const item = makePendingAskUser({
        requestId: 'req_opt',
        question: 'Choose an option:',
        options: [
          { label: 'Yes', value: 'yes' },
          { label: 'No', value: 'no', description: 'Skip this step' },
        ],
      })

      useCommandCenterStore.getState().addAskUser(item)

      const stored = useCommandCenterStore.getState().pendingAskUsers[0]
      expect(stored.options).toHaveLength(2)
      expect(stored.options[0].label).toBe('Yes')
      expect(stored.options[1].description).toBe('Skip this step')
    })
  })
})
