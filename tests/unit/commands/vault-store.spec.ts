/**
 * Vault Store Tests
 * Vault System v1: Phase 2
 *
 * Tests the Zustand vault store for state management.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { useVaultStore } from '@/stores/vaultStore'
import type { VaultPaths } from '@/lib/ipc/vault'

const MOCK_PATHS: VaultPaths = {
  vaultRoot: '/Users/test/Orion/vaults/uid_test',
  profileRoot: '/Users/test/AppData/profiles/uid_test',
  dbPath: '/Users/test/AppData/profiles/uid_test/orion.db',
  sdkSessionsDir: '/Users/test/AppData/profiles/uid_test/sdk-sessions',
  contextDir: '/Users/test/AppData/profiles/uid_test/context',
}

describe('vaultStore', () => {
  beforeEach(() => {
    // Reset store to initial state
    useVaultStore.getState().reset()
  })

  describe('initial state', () => {
    it('starts with null paths and loading true', () => {
      const state = useVaultStore.getState()
      expect(state.paths).toBeNull()
      expect(state.activeUid).toBeNull()
      expect(state.loading).toBe(true)
    })
  })

  describe('setVault', () => {
    it('sets paths, uid, and loading to false', () => {
      useVaultStore.getState().setVault('uid_test', MOCK_PATHS)

      const state = useVaultStore.getState()
      expect(state.paths).toEqual(MOCK_PATHS)
      expect(state.activeUid).toBe('uid_test')
      expect(state.loading).toBe(false)
    })
  })

  describe('clearVault', () => {
    it('clears paths and uid, sets loading false', () => {
      // First set a vault
      useVaultStore.getState().setVault('uid_test', MOCK_PATHS)
      // Then clear it
      useVaultStore.getState().clearVault()

      const state = useVaultStore.getState()
      expect(state.paths).toBeNull()
      expect(state.activeUid).toBeNull()
      expect(state.loading).toBe(false)
    })
  })

  describe('setLoading', () => {
    it('toggles loading state', () => {
      useVaultStore.getState().setLoading(false)
      expect(useVaultStore.getState().loading).toBe(false)

      useVaultStore.getState().setLoading(true)
      expect(useVaultStore.getState().loading).toBe(true)
    })
  })

  describe('reset', () => {
    it('returns to initial state', () => {
      // Modify state
      useVaultStore.getState().setVault('uid_test', MOCK_PATHS)
      // Reset
      useVaultStore.getState().reset()

      const state = useVaultStore.getState()
      expect(state.paths).toBeNull()
      expect(state.activeUid).toBeNull()
      expect(state.loading).toBe(true)
    })
  })
})
