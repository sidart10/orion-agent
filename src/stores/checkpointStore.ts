/**
 * Checkpoint Store
 * File Checkpointing: Gap 5 - Zustand Store
 *
 * Zustand store for managing file checkpoints per conversation.
 */

import { create } from 'zustand'

// =============================================================================
// Types
// =============================================================================

export interface Checkpoint {
  userMessageId: string
  timestamp: number
}

export interface RewindResult {
  canRewind: boolean
  filesChanged?: string[]
  dryRun?: boolean
  error?: string
}

interface CheckpointState {
  checkpoints: Map<string, Checkpoint[]>
  isRewinding: boolean
  rewindError: string | null
  lastRewindResult: RewindResult | null
}

interface CheckpointActions {
  addCheckpoint: (conversationId: string, checkpoint: Checkpoint) => void
  getCheckpoints: (conversationId: string) => Checkpoint[]
  clearCheckpoints: (conversationId: string) => void
  setRewinding: (isRewinding: boolean) => void
  setRewindError: (error: string | null) => void
  setLastRewindResult: (result: RewindResult | null) => void

  /** Reset to initial state (Phase 9: sign-out data isolation) */
  reset: () => void
}

type CheckpointStore = CheckpointState & CheckpointActions

// =============================================================================
// Store
// =============================================================================

const initialCheckpointState = {
  checkpoints: new Map<string, Checkpoint[]>(),
  isRewinding: false,
  rewindError: null as string | null,
  lastRewindResult: null as RewindResult | null,
}

export const useCheckpointStore = create<CheckpointStore>((set, get) => ({
  ...initialCheckpointState,

  // Actions
  addCheckpoint: (conversationId: string, checkpoint: Checkpoint) => {
    // Reject empty userMessageId
    if (!checkpoint.userMessageId) {
      return
    }

    set((state) => {
      const newMap = new Map(state.checkpoints)
      const existing = newMap.get(conversationId) ?? []
      newMap.set(conversationId, [...existing, checkpoint])
      return { checkpoints: newMap }
    })
  },

  getCheckpoints: (conversationId: string) => {
    const checkpoints = get().checkpoints.get(conversationId)
    // Return defensive copy
    return checkpoints ? [...checkpoints] : []
  },

  clearCheckpoints: (conversationId: string) => {
    set((state) => {
      const newMap = new Map(state.checkpoints)
      newMap.delete(conversationId)
      return { checkpoints: newMap }
    })
  },

  setRewinding: (isRewinding: boolean) => {
    set((state) => ({
      isRewinding,
      // Clear error when starting rewind
      rewindError: isRewinding ? null : state.rewindError,
    }))
  },

  setRewindError: (error: string | null) => {
    set({ rewindError: error })
  },

  setLastRewindResult: (result: RewindResult | null) => {
    set({ lastRewindResult: result })
  },

  // Phase 9: Reset to initial state on sign-out
  reset: () => set({
    checkpoints: new Map(),
    isRewinding: false,
    rewindError: null,
    lastRewindResult: null,
  }),
}))
