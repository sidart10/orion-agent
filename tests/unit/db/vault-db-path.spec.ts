/**
 * Vault-scoped Database Path Tests
 * Vault System v1: Batch C (Phase 4)
 *
 * Tests that the database connection module can accept a vault-scoped DB path
 * and that the OrionDatabase client supports initWithVaultPath.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mock @tauri-apps/api/core
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}))

// Mock @tauri-apps/plugin-sql
const mockLoad = vi.fn()
vi.mock('@tauri-apps/plugin-sql', () => ({
  default: {
    load: mockLoad,
  },
}))

// Mock init module to avoid full DB init chain (PRAGMAs, tables, migrations)
vi.mock('@/db/init', () => ({
  initializeDatabaseWithConnection: vi.fn().mockResolvedValue({
    walEnabled: true,
    foreignKeysEnabled: true,
    journalMode: 'wal',
    tablesCreated: ['conversations', 'messages', 'session_index'],
  }),
  verifyConfig: vi.fn().mockReturnValue({ valid: true, errors: [] }),
}))

import { invoke } from '@tauri-apps/api/core'
import { resetDatabase, getVaultDatabase } from '@/db/connection'
import { OrionDatabase } from '@/db/client'

const mockInvoke = vi.mocked(invoke)

describe('vault-scoped DB path', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetDatabase()

    // Default mock DB instance
    mockLoad.mockResolvedValue({
      execute: vi.fn(),
      select: vi.fn().mockResolvedValue([]),
      close: vi.fn(),
    })

    // Simulate Tauri environment
    Object.defineProperty(globalThis, 'window', {
      value: { __TAURI__: true },
      writable: true,
      configurable: true,
    })
  })

  describe('getVaultDatabase', () => {
    it('should load database with vault-scoped absolute path', async () => {
      const vaultDbPath = '/Users/test/Library/Application Support/com.orion.butler/profiles/uid_abc123/orion.db'

      await getVaultDatabase(vaultDbPath)

      expect(mockLoad).toHaveBeenCalledWith(`sqlite:${vaultDbPath}`)
    })

    it('should return cached instance on second call', async () => {
      const vaultDbPath = '/Users/test/Library/Application Support/com.orion.butler/profiles/uid_abc123/orion.db'

      const db1 = await getVaultDatabase(vaultDbPath)
      const db2 = await getVaultDatabase(vaultDbPath)

      expect(db1).toBe(db2)
      // Database.load should only be called once (cached)
      expect(mockLoad).toHaveBeenCalledTimes(1)
    })
  })

  describe('OrionDatabase.initWithVaultPath', () => {
    it('should load database with vault-scoped path', async () => {
      const db = new OrionDatabase()
      const vaultDbPath = '/Users/test/Library/Application Support/com.orion.butler/profiles/uid_abc123/orion.db'

      mockInvoke.mockResolvedValue('/some/path') // db_ensure_dir response

      await db.initWithVaultPath(vaultDbPath)

      expect(mockLoad).toHaveBeenCalledWith(`sqlite:${vaultDbPath}`)
      expect(db.getState()).toBe('connected')
    })

    it('should use legacy path when init() is called without vault path', async () => {
      const db = new OrionDatabase()
      mockInvoke.mockResolvedValue('/some/path') // db_ensure_dir response

      await db.init()

      expect(mockLoad).toHaveBeenCalledWith('sqlite:orion.db')
      expect(db.getState()).toBe('connected')
    })

    it('should not reinitialize if already connected', async () => {
      const db = new OrionDatabase()
      mockInvoke.mockResolvedValue('/some/path')

      await db.initWithVaultPath('/path/to/vault.db')
      await db.initWithVaultPath('/path/to/vault.db')

      // Should only load once
      expect(mockLoad).toHaveBeenCalledTimes(1)
    })
  })
})
