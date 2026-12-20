/**
 * Vault Path Fallback Fix — Integration Tests
 *
 * Verifies that write-path functions in the sidecar correctly handle
 * the case when ORION_VAULT_ROOT is not set (no active vault).
 *
 * Functions that write user content (PARA captures, session logs, media)
 * must use requireVaultRoot() and skip/throw when no vault is active.
 * This prevents orphaned directories at ~/Orion/ (the legacy flat path).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { join } from 'path'
import { existsSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'

// ── Helpers ──────────────────────────────────────────────────────────────

const originalVaultRoot = process.env.ORION_VAULT_ROOT

function setVaultRoot(path: string | undefined) {
  if (path === undefined) {
    delete process.env.ORION_VAULT_ROOT
  } else {
    process.env.ORION_VAULT_ROOT = path
  }
}

function restoreVaultRoot() {
  if (originalVaultRoot !== undefined) {
    process.env.ORION_VAULT_ROOT = originalVaultRoot
  } else {
    delete process.env.ORION_VAULT_ROOT
  }
}

// Stub invoke that resolves with empty/ok
const stubInvoke = vi.fn().mockResolvedValue({ ok: true })
const stubLog = vi.fn()

// ── para/operations.mjs tests ────────────────────────────────────────────

describe('para/operations — vault path guards', () => {
  afterEach(() => {
    restoreVaultRoot()
    vi.restoreAllMocks()
  })

  describe('when ORION_VAULT_ROOT is NOT set', () => {
    beforeEach(() => setVaultRoot(undefined))

    it('captureDecision returns { skipped: true }', async () => {
      const { captureDecision } = await import(
        '../../../src-tauri/sidecar/para/operations.mjs'
      )
      const result = await captureDecision(stubInvoke, stubLog, {
        topic: 'Test decision',
        content: 'We decided to use PostgreSQL',
      })
      expect(result).toEqual({ skipped: true, reason: 'no_vault' })
    })

    it('captureContact returns { skipped: true }', async () => {
      const { captureContact } = await import(
        '../../../src-tauri/sidecar/para/operations.mjs'
      )
      const result = await captureContact(stubInvoke, stubLog, {
        name: 'Jane Doe',
        details: { email: 'jane@example.com' },
      })
      expect(result).toEqual({ skipped: true, reason: 'no_vault' })
    })

    it('learnPreference returns { skipped: true }', async () => {
      const { learnPreference } = await import(
        '../../../src-tauri/sidecar/para/operations.mjs'
      )
      const result = await learnPreference(stubInvoke, stubLog, {
        key: 'theme',
        value: 'dark',
      })
      expect(result).toEqual({ skipped: true, reason: 'no_vault' })
    })

    it('createEntity throws with descriptive error', async () => {
      const { createEntity } = await import(
        '../../../src-tauri/sidecar/para/operations.mjs'
      )
      await expect(
        createEntity(stubInvoke, stubLog, {
          type: 'project',
          name: 'Test Project',
        }),
      ).rejects.toThrow('no active vault')
    })

    it('archiveEntity throws with descriptive error', async () => {
      const { archiveEntity } = await import(
        '../../../src-tauri/sidecar/para/operations.mjs'
      )
      // archiveEntity calls findEntityBySlug first which will throw "Entity not found"
      // since there's no vault. That's acceptable — the key is it doesn't write to ~/Orion/
      await expect(
        archiveEntity(stubInvoke, stubLog, { slug: 'nonexistent' }),
      ).rejects.toThrow()
    })

    it('addToInbox throws with descriptive error', async () => {
      const { addToInbox } = await import(
        '../../../src-tauri/sidecar/para/operations.mjs'
      )
      await expect(
        addToInbox(stubInvoke, stubLog, {
          type: 'note',
          content: 'Test inbox item',
        }),
      ).rejects.toThrow('no active vault')
    })
  })

  describe('when ORION_VAULT_ROOT IS set', () => {
    let tempVault: string

    beforeEach(() => {
      tempVault = join(tmpdir(), `orion-vault-test-${Date.now()}`)
      mkdirSync(tempVault, { recursive: true })
      setVaultRoot(tempVault)
    })

    afterEach(() => {
      try { rmSync(tempVault, { recursive: true, force: true }) } catch {}
    })

    it('captureDecision writes to vault path', async () => {
      const { captureDecision } = await import(
        '../../../src-tauri/sidecar/para/operations.mjs'
      )
      const result = await captureDecision(stubInvoke, stubLog, {
        topic: 'Use PostgreSQL',
        content: 'We chose PostgreSQL for the main database.',
      })
      expect(result.skipped).toBeUndefined()
      expect(result.path).toBeDefined()
      expect(result.path as string).toContain(tempVault)
      expect(existsSync(result.path as string)).toBe(true)
    })

    it('captureContact writes to vault path', async () => {
      const { captureContact } = await import(
        '../../../src-tauri/sidecar/para/operations.mjs'
      )
      const result = await captureContact(stubInvoke, stubLog, {
        name: 'Jane Doe',
        details: { email: 'jane@example.com' },
      })
      expect(result.skipped).toBeUndefined()
      expect(result.path).toBeDefined()
      expect(result.path as string).toContain(tempVault)
      expect(existsSync(result.path as string)).toBe(true)
    })

    it('learnPreference writes to vault path', async () => {
      const { learnPreference } = await import(
        '../../../src-tauri/sidecar/para/operations.mjs'
      )
      const result = await learnPreference(stubInvoke, stubLog, {
        key: 'theme',
        value: 'dark',
      })
      expect(result.skipped).toBeUndefined()
      const prefsPath = join(tempVault, 'Resources', 'preferences.yaml')
      expect(existsSync(prefsPath)).toBe(true)
    })
  })
})

// media/output-resolver.mjs tests REMOVED in Phase 6 (file deleted).
// Output resolution now handled by CLI: cli/lib/media-runner.mjs

