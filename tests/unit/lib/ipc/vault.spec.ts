/**
 * Vault IPC Wrapper Tests
 * Vault System v1: Phase 2
 *
 * Tests the TypeScript IPC wrappers for vault commands.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mock @tauri-apps/api/core
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}))

import { invoke } from '@tauri-apps/api/core'
import {
  resolveActiveVault,
  setActiveVault,
  getActiveVault,
  clearActiveVault,
  ensureVaultDirs,
} from '@/lib/ipc/vault'
import type { VaultPaths } from '@/lib/ipc/vault'

const mockInvoke = vi.mocked(invoke)

const MOCK_VAULT_PATHS: VaultPaths = {
  vaultRoot: '/Users/test/Orion/vaults/uid_abc123',
  profileRoot: '/Users/test/Library/Application Support/com.orion.butler/profiles/uid_abc123',
  dbPath: '/Users/test/Library/Application Support/com.orion.butler/profiles/uid_abc123/orion.db',
  sdkSessionsDir: '/Users/test/Library/Application Support/com.orion.butler/profiles/uid_abc123/sdk-sessions',
  contextDir: '/Users/test/Library/Application Support/com.orion.butler/profiles/uid_abc123/context',
}

describe('vault IPC wrappers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('resolveActiveVault', () => {
    it('calls invoke with correct command and uid', async () => {
      mockInvoke.mockResolvedValue(MOCK_VAULT_PATHS)
      const result = await resolveActiveVault('uid_abc123')

      expect(mockInvoke).toHaveBeenCalledWith('resolve_active_vault', { uid: 'uid_abc123' })
      expect(result).toEqual(MOCK_VAULT_PATHS)
    })

    it('propagates errors from invoke', async () => {
      mockInvoke.mockRejectedValue(new Error('IPC failed'))
      await expect(resolveActiveVault('bad_uid')).rejects.toThrow('IPC failed')
    })
  })

  describe('setActiveVault', () => {
    it('calls invoke with correct command and uid', async () => {
      mockInvoke.mockResolvedValue(MOCK_VAULT_PATHS)
      const result = await setActiveVault('uid_abc123')

      expect(mockInvoke).toHaveBeenCalledWith('set_active_vault', { uid: 'uid_abc123' })
      expect(result).toEqual(MOCK_VAULT_PATHS)
    })
  })

  describe('getActiveVault', () => {
    it('returns VaultPaths when vault is active', async () => {
      mockInvoke.mockResolvedValue(MOCK_VAULT_PATHS)
      const result = await getActiveVault()

      expect(mockInvoke).toHaveBeenCalledWith('get_active_vault')
      expect(result).toEqual(MOCK_VAULT_PATHS)
    })

    it('returns null when no vault is active', async () => {
      mockInvoke.mockResolvedValue(null)
      const result = await getActiveVault()

      expect(result).toBeNull()
    })
  })

  describe('clearActiveVault', () => {
    it('calls invoke with correct command', async () => {
      mockInvoke.mockResolvedValue(undefined)
      await clearActiveVault()

      expect(mockInvoke).toHaveBeenCalledWith('clear_active_vault')
    })
  })

  describe('ensureVaultDirs', () => {
    it('calls invoke with correct command and uid', async () => {
      mockInvoke.mockResolvedValue(MOCK_VAULT_PATHS)
      const result = await ensureVaultDirs('uid_abc123')

      expect(mockInvoke).toHaveBeenCalledWith('ensure_vault_dirs', { uid: 'uid_abc123' })
      expect(result).toEqual(MOCK_VAULT_PATHS)
    })
  })
})
