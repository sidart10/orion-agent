'use client'

/**
 * Vault Store
 * Vault System v1: Phase 2
 *
 * Manages the active vault state on the frontend.
 * Set on sign-in (after vault dirs are ensured), cleared on sign-out.
 */
import { create } from 'zustand'
import type { VaultPaths } from '@/lib/ipc/vault'

interface VaultState {
  /** Resolved vault paths for the active user, or null if signed out */
  paths: VaultPaths | null
  /** Whether vault resolution is in progress */
  loading: boolean
  /** Firebase UID of the active user, or null if signed out */
  activeUid: string | null
}

interface VaultActions {
  /** Set the active vault after successful resolution */
  setVault: (uid: string, paths: VaultPaths) => void
  /** Clear the vault on sign-out */
  clearVault: () => void
  /** Toggle loading state */
  setLoading: (loading: boolean) => void
  /** Reset to initial state */
  reset: () => void
}

const initialState: VaultState = {
  paths: null,
  loading: true,
  activeUid: null,
}

export const useVaultStore = create<VaultState & VaultActions>((set) => ({
  ...initialState,

  setVault: (uid, paths) => set({ paths, activeUid: uid, loading: false }),
  clearVault: () => set({ paths: null, activeUid: null, loading: false }),
  setLoading: (loading) => set({ loading }),
  reset: () => set(initialState),
}))
