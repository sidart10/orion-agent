/**
 * Checkpoint Store Unit Tests
 * File Checkpointing: Gap 5 - Zustand Store
 *
 * TDD Phase: RED - Tests written FIRST, expected to FAIL until implementation.
 *
 * Tests for Zustand store managing file checkpoints:
 * - Initial state
 * - addCheckpoint action
 * - getCheckpoints selector
 * - clearCheckpoints action
 * - Rewind state management
 * - Edge cases
 *
 * Test ID Convention: CKPT-STORE-{SEQ}
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { useCheckpointStore } from '@/stores/checkpointStore'

// =============================================================================
// Types (expected interface)
// =============================================================================

interface Checkpoint {
  userMessageId: string
  timestamp: number
}

interface RewindResult {
  canRewind: boolean
  filesChanged?: string[]
  dryRun?: boolean
  error?: string
}

// =============================================================================
// Initial State Tests
// =============================================================================

describe('Checkpoint Store (Gap 5)', () => {
  // Reset store state before each test
  beforeEach(() => {
    // Reset to initial state
    useCheckpointStore.setState({
      checkpoints: new Map(),
      isRewinding: false,
      rewindError: null,
      lastRewindResult: null,
    })
  })

  describe('Initial State', () => {
    // CKPT-STORE-001: Store should initialize with empty checkpoints map
    it('CKPT-STORE-001: initializes with empty checkpoints Map', () => {
      const { checkpoints } = useCheckpointStore.getState()
      expect(checkpoints).toBeInstanceOf(Map)
      expect(checkpoints.size).toBe(0)
    })

    // CKPT-STORE-002: Store should initialize with no active rewind operation
    it('CKPT-STORE-002: initializes with isRewinding: false', () => {
      const { isRewinding } = useCheckpointStore.getState()
      expect(isRewinding).toBe(false)
    })

    // CKPT-STORE-003: Store should initialize with no rewind error
    it('CKPT-STORE-003: initializes with rewindError: null', () => {
      const { rewindError } = useCheckpointStore.getState()
      expect(rewindError).toBeNull()
    })
  })

  // =============================================================================
  // addCheckpoint Action Tests
  // =============================================================================

  describe('addCheckpoint', () => {
    // CKPT-STORE-010: Should add checkpoint to correct conversation
    it('CKPT-STORE-010: adds checkpoint to conversationId key', () => {
      const { addCheckpoint, checkpoints } = useCheckpointStore.getState()

      addCheckpoint('conv_123', {
        userMessageId: 'uuid-1',
        timestamp: 1234567890,
      })

      const updatedCheckpoints = useCheckpointStore.getState().checkpoints
      expect(updatedCheckpoints.has('conv_123')).toBe(true)
      expect(updatedCheckpoints.get('conv_123')).toHaveLength(1)
      expect(updatedCheckpoints.get('conv_123')![0].userMessageId).toBe('uuid-1')
    })

    // CKPT-STORE-011: Should append to existing checkpoints
    it('CKPT-STORE-011: appends to existing checkpoint array', () => {
      const { addCheckpoint } = useCheckpointStore.getState()

      // Add first checkpoint
      addCheckpoint('conv_123', {
        userMessageId: 'uuid-1',
        timestamp: 1234567890,
      })

      // Add second checkpoint
      addCheckpoint('conv_123', {
        userMessageId: 'uuid-2',
        timestamp: 1234567891,
      })

      const checkpoints = useCheckpointStore.getState().checkpoints
      expect(checkpoints.get('conv_123')).toHaveLength(2)
    })

    // CKPT-STORE-012: Should create new array for new conversation
    it('CKPT-STORE-012: creates new array for new conversationId', () => {
      const { addCheckpoint } = useCheckpointStore.getState()

      // Add checkpoint for conv_123
      addCheckpoint('conv_123', {
        userMessageId: 'uuid-1',
        timestamp: 1234567890,
      })

      // Add checkpoint for conv_456
      addCheckpoint('conv_456', {
        userMessageId: 'uuid-2',
        timestamp: 1234567891,
      })

      const checkpoints = useCheckpointStore.getState().checkpoints
      expect(checkpoints.has('conv_123')).toBe(true)
      expect(checkpoints.has('conv_456')).toBe(true)
      expect(checkpoints.get('conv_123')).toHaveLength(1)
      expect(checkpoints.get('conv_456')).toHaveLength(1)
    })

    // CKPT-STORE-013: Should store timestamp with checkpoint
    it('CKPT-STORE-013: stores timestamp from event', () => {
      const { addCheckpoint } = useCheckpointStore.getState()

      addCheckpoint('conv_123', {
        userMessageId: 'uuid-1',
        timestamp: 1707000000000,
      })

      const checkpoints = useCheckpointStore.getState().checkpoints
      expect(checkpoints.get('conv_123')![0].timestamp).toBe(1707000000000)
    })

    // CKPT-STORE-014: Should handle UUID format validation
    it('CKPT-STORE-014: accepts valid UUID format for userMessageId', () => {
      const { addCheckpoint } = useCheckpointStore.getState()

      addCheckpoint('conv_123', {
        userMessageId: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
        timestamp: 1234567890,
      })

      const checkpoints = useCheckpointStore.getState().checkpoints
      expect(checkpoints.get('conv_123')![0].userMessageId).toBe(
        'a1b2c3d4-e5f6-7890-abcd-ef1234567890'
      )
    })
  })

  // =============================================================================
  // getCheckpoints Selector Tests
  // =============================================================================

  describe('getCheckpoints', () => {
    // CKPT-STORE-020: Should return empty array for unknown conversation
    it('CKPT-STORE-020: returns [] for unknown conversationId', () => {
      const { getCheckpoints } = useCheckpointStore.getState()

      const result = getCheckpoints('unknown_conv')

      expect(result).toEqual([])
    })

    // CKPT-STORE-021: Should return checkpoints in insertion order
    it('CKPT-STORE-021: returns checkpoints in chronological order', () => {
      const { addCheckpoint, getCheckpoints } = useCheckpointStore.getState()

      addCheckpoint('conv_123', { userMessageId: 'uuid-1', timestamp: 1000 })
      addCheckpoint('conv_123', { userMessageId: 'uuid-2', timestamp: 2000 })
      addCheckpoint('conv_123', { userMessageId: 'uuid-3', timestamp: 3000 })

      const result = useCheckpointStore.getState().getCheckpoints('conv_123')

      expect(result).toHaveLength(3)
      expect(result[0].timestamp).toBe(1000)
      expect(result[1].timestamp).toBe(2000)
      expect(result[2].timestamp).toBe(3000)
    })

    // CKPT-STORE-022: Should return copy, not reference (immutability)
    it('CKPT-STORE-022: returns defensive copy of checkpoints array', () => {
      const { addCheckpoint } = useCheckpointStore.getState()

      addCheckpoint('conv_123', { userMessageId: 'uuid-1', timestamp: 1000 })

      const result1 = useCheckpointStore.getState().getCheckpoints('conv_123')
      const result2 = useCheckpointStore.getState().getCheckpoints('conv_123')

      // Mutate result1
      result1.push({ userMessageId: 'mutated', timestamp: 9999 })

      // result2 should not be affected
      expect(result2).toHaveLength(1)

      // Store should not be affected
      const storeCheckpoints = useCheckpointStore.getState().checkpoints.get('conv_123')
      expect(storeCheckpoints).toHaveLength(1)
    })
  })

  // =============================================================================
  // clearCheckpoints Action Tests
  // =============================================================================

  describe('clearCheckpoints', () => {
    // CKPT-STORE-030: Should remove all checkpoints for conversation
    it('CKPT-STORE-030: removes conversationId from map', () => {
      const { addCheckpoint, clearCheckpoints } = useCheckpointStore.getState()

      addCheckpoint('conv_123', { userMessageId: 'uuid-1', timestamp: 1000 })
      addCheckpoint('conv_123', { userMessageId: 'uuid-2', timestamp: 2000 })

      useCheckpointStore.getState().clearCheckpoints('conv_123')

      const checkpoints = useCheckpointStore.getState().checkpoints
      expect(checkpoints.has('conv_123')).toBe(false)
    })

    // CKPT-STORE-031: Should not affect other conversations
    it('CKPT-STORE-031: preserves other conversations', () => {
      const { addCheckpoint } = useCheckpointStore.getState()

      addCheckpoint('conv_123', { userMessageId: 'uuid-1', timestamp: 1000 })
      addCheckpoint('conv_456', { userMessageId: 'uuid-2', timestamp: 2000 })

      useCheckpointStore.getState().clearCheckpoints('conv_123')

      const checkpoints = useCheckpointStore.getState().checkpoints
      expect(checkpoints.has('conv_123')).toBe(false)
      expect(checkpoints.has('conv_456')).toBe(true)
      expect(checkpoints.get('conv_456')).toHaveLength(1)
    })

    // CKPT-STORE-032: Should be idempotent
    it('CKPT-STORE-032: no-op for unknown conversationId', () => {
      const { clearCheckpoints } = useCheckpointStore.getState()

      // Should not throw
      expect(() => {
        clearCheckpoints('unknown')
      }).not.toThrow()

      // Store should remain unchanged
      const checkpoints = useCheckpointStore.getState().checkpoints
      expect(checkpoints.size).toBe(0)
    })
  })

  // =============================================================================
  // Rewind State Tests
  // =============================================================================

  describe('Rewind State', () => {
    // CKPT-STORE-040: Should track rewind in progress
    it('CKPT-STORE-040: setRewinding(true) sets isRewinding', () => {
      const { setRewinding } = useCheckpointStore.getState()

      setRewinding(true)

      expect(useCheckpointStore.getState().isRewinding).toBe(true)
    })

    // CKPT-STORE-041: Should clear rewind state
    it('CKPT-STORE-041: setRewinding(false) clears isRewinding', () => {
      const { setRewinding } = useCheckpointStore.getState()

      setRewinding(true)
      setRewinding(false)

      expect(useCheckpointStore.getState().isRewinding).toBe(false)
    })

    // CKPT-STORE-042: Should track rewind error
    it('CKPT-STORE-042: setRewindError stores error message', () => {
      const { setRewindError } = useCheckpointStore.getState()

      setRewindError('Cannot rewind: no checkpoints')

      expect(useCheckpointStore.getState().rewindError).toBe(
        'Cannot rewind: no checkpoints'
      )
    })

    // CKPT-STORE-043: Should clear error on successful rewind start
    it('CKPT-STORE-043: setRewinding(true) clears rewindError', () => {
      const { setRewindError, setRewinding } = useCheckpointStore.getState()

      setRewindError('Previous error')
      setRewinding(true)

      expect(useCheckpointStore.getState().rewindError).toBeNull()
    })
  })

  // =============================================================================
  // Last Rewind Result Tests
  // =============================================================================

  describe('lastRewindResult', () => {
    // CKPT-STORE-050: Should store successful rewind result
    it('CKPT-STORE-050: setLastRewindResult stores RewindResult', () => {
      const { setLastRewindResult } = useCheckpointStore.getState()

      setLastRewindResult({
        canRewind: true,
        filesChanged: ['src/a.ts', 'src/b.ts'],
        dryRun: false,
      })

      const result = useCheckpointStore.getState().lastRewindResult
      expect(result).not.toBeNull()
      expect(result!.canRewind).toBe(true)
      expect(result!.filesChanged).toEqual(['src/a.ts', 'src/b.ts'])
      expect(result!.dryRun).toBe(false)
    })

    // CKPT-STORE-051: Should store dry-run result
    it('CKPT-STORE-051: stores dry-run preview result', () => {
      const { setLastRewindResult } = useCheckpointStore.getState()

      setLastRewindResult({
        canRewind: true,
        filesChanged: ['src/a.ts'],
        dryRun: true,
      })

      const result = useCheckpointStore.getState().lastRewindResult
      expect(result!.dryRun).toBe(true)
    })

    // CKPT-STORE-052: Should store failed rewind result
    it('CKPT-STORE-052: stores error result', () => {
      const { setLastRewindResult } = useCheckpointStore.getState()

      setLastRewindResult({
        canRewind: false,
        error: 'No checkpoint found',
      })

      const result = useCheckpointStore.getState().lastRewindResult
      expect(result!.canRewind).toBe(false)
      expect(result!.error).toBe('No checkpoint found')
    })
  })

  // =============================================================================
  // Edge Cases
  // =============================================================================

  describe('Edge Cases', () => {
    // CKPT-STORE-060: Should handle concurrent adds to same conversation
    it('CKPT-STORE-060: handles rapid sequential adds', () => {
      const { addCheckpoint } = useCheckpointStore.getState()

      // Add 100 checkpoints in quick succession
      for (let i = 0; i < 100; i++) {
        useCheckpointStore.getState().addCheckpoint('conv_rapid', {
          userMessageId: `uuid-${i}`,
          timestamp: 1000 + i,
        })
      }

      const checkpoints = useCheckpointStore.getState().checkpoints.get('conv_rapid')
      expect(checkpoints).toHaveLength(100)
    })

    // CKPT-STORE-061: Should create new Map on mutation (Zustand immutability)
    it('CKPT-STORE-061: addCheckpoint creates new Map reference', () => {
      const { addCheckpoint } = useCheckpointStore.getState()

      const initialMap = useCheckpointStore.getState().checkpoints

      addCheckpoint('conv_123', { userMessageId: 'uuid-1', timestamp: 1000 })

      const newMap = useCheckpointStore.getState().checkpoints

      // Map reference should be different for Zustand reactivity
      expect(newMap).not.toBe(initialMap)
    })

    // CKPT-STORE-062: Should handle empty userMessageId (defensive)
    it('CKPT-STORE-062: rejects empty userMessageId', () => {
      const { addCheckpoint } = useCheckpointStore.getState()

      // Should either throw or log warning and not store
      // We expect defensive behavior - not storing empty IDs
      addCheckpoint('conv_123', { userMessageId: '', timestamp: 1000 })

      const checkpoints = useCheckpointStore.getState().checkpoints.get('conv_123')
      // Expect either no checkpoints (rejected) or empty array
      expect(checkpoints?.length ?? 0).toBe(0)
    })

    // CKPT-STORE-063: Should handle very long checkpoint history
    it('CKPT-STORE-063: handles 1000+ checkpoints per conversation', () => {
      const { addCheckpoint, getCheckpoints } = useCheckpointStore.getState()

      // Add 1000 checkpoints
      for (let i = 0; i < 1000; i++) {
        useCheckpointStore.getState().addCheckpoint('conv_large', {
          userMessageId: `uuid-${i}`,
          timestamp: 1000 + i,
        })
      }

      const result = useCheckpointStore.getState().getCheckpoints('conv_large')
      expect(result).toHaveLength(1000)
      expect(result[0].userMessageId).toBe('uuid-0')
      expect(result[999].userMessageId).toBe('uuid-999')
    })
  })
})
