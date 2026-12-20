/**
 * Vault Path Centralization -- Sidecar Tests
 * Vault System v1: Phase 6
 *
 * Verifies that getOrionHome() reads ORION_VAULT_ROOT env var
 * and that all sidecar modules use it instead of hardcoded homedir() paths.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { join } from 'path'

// We test the module by manipulating process.env before each dynamic import.
// No mocking of 'os' needed -- we just check env var behavior.

describe('getOrionHome -- vault-aware resolution', () => {
  const originalVaultRoot = process.env.ORION_VAULT_ROOT

  afterEach(() => {
    if (originalVaultRoot !== undefined) {
      process.env.ORION_VAULT_ROOT = originalVaultRoot
    } else {
      delete process.env.ORION_VAULT_ROOT
    }
    vi.resetModules()
  })

  it('returns ORION_VAULT_ROOT when env var is set', async () => {
    process.env.ORION_VAULT_ROOT = '/Users/testuser/Orion/vaults/uid123'
    const mod = await import('../../../src-tauri/sidecar/lib/paths.mjs')
    expect(mod.getOrionHome()).toBe('/Users/testuser/Orion/vaults/uid123')
  })

  it('falls back to ~/Orion when ORION_VAULT_ROOT is not set', async () => {
    delete process.env.ORION_VAULT_ROOT
    const mod = await import('../../../src-tauri/sidecar/lib/paths.mjs')
    const result = mod.getOrionHome()
    // Should end with /Orion (join(homedir(), 'Orion'))
    expect(result).toMatch(/\/Orion$/)
  })

  it('falls back to ~/Orion when ORION_VAULT_ROOT is empty string', async () => {
    process.env.ORION_VAULT_ROOT = ''
    const mod = await import('../../../src-tauri/sidecar/lib/paths.mjs')
    const result = mod.getOrionHome()
    // Empty string is falsy, should fallback
    expect(result).toMatch(/\/Orion$/)
  })

  it('isWithinOrion checks against vault root when set', async () => {
    process.env.ORION_VAULT_ROOT = '/Users/testuser/Orion/vaults/uid123'
    const mod = await import('../../../src-tauri/sidecar/lib/paths.mjs')
    expect(mod.isWithinOrion('/Users/testuser/Orion/vaults/uid123/Projects/test')).toBe(true)
    expect(mod.isWithinOrion('/Users/testuser/elsewhere/file.txt')).toBe(false)
  })

  it('requireVaultRoot returns ORION_VAULT_ROOT when env var is set', async () => {
    process.env.ORION_VAULT_ROOT = '/Users/testuser/Orion/vaults/uid123'
    const mod = await import('../../../src-tauri/sidecar/lib/paths.mjs')
    expect(mod.requireVaultRoot()).toBe('/Users/testuser/Orion/vaults/uid123')
  })

  it('requireVaultRoot returns null when ORION_VAULT_ROOT is not set', async () => {
    delete process.env.ORION_VAULT_ROOT
    const mod = await import('../../../src-tauri/sidecar/lib/paths.mjs')
    expect(mod.requireVaultRoot()).toBeNull()
  })

  it('requireVaultRoot returns null when ORION_VAULT_ROOT is empty string', async () => {
    process.env.ORION_VAULT_ROOT = ''
    const mod = await import('../../../src-tauri/sidecar/lib/paths.mjs')
    expect(mod.requireVaultRoot()).toBeNull()
  })

  it('isWithinOrion checks against ~/Orion when no vault root', async () => {
    delete process.env.ORION_VAULT_ROOT
    const mod = await import('../../../src-tauri/sidecar/lib/paths.mjs')
    const { homedir } = await import('os')
    const expected = join(homedir(), 'Orion')
    expect(mod.isWithinOrion(join(expected, 'Projects', 'test'))).toBe(true)
    expect(mod.isWithinOrion('/elsewhere/file.txt')).toBe(false)
  })
})
