/**
 * Vault Path Service — Frontend Tests
 * Vault System v1: Phase 7
 *
 * Verifies that path-service.ts supports vault root override
 * and that getOrionRoot() returns vault root when set.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

// Unmock path-service so we test the REAL module
vi.unmock('@/lib/path-service')

// Mock Tauri's homeDir before importing path-service
vi.mock('@tauri-apps/api/path', () => ({
  homeDir: vi.fn().mockResolvedValue('/Users/test/'),
}))

import {
  getOrionRoot,
  getProjectsDir,
  getAreasDir,
  resolve,
  _resetPathService,
  _setHomeDir,
  setVaultRoot,
  clearVaultRoot,
} from '@/lib/path-service'

describe('path-service vault integration', () => {
  beforeEach(() => {
    _resetPathService()
    _setHomeDir('/Users/test')
    clearVaultRoot()
  })

  describe('setVaultRoot / clearVaultRoot', () => {
    it('getOrionRoot returns vault root when set', () => {
      setVaultRoot('/Users/test/Orion/vaults/uid123')
      expect(getOrionRoot()).toBe('/Users/test/Orion/vaults/uid123')
    })

    it('getOrionRoot returns legacy ~/Orion when vault root not set', () => {
      expect(getOrionRoot()).toBe('/Users/test/Orion')
    })

    it('clearVaultRoot reverts to legacy path', () => {
      setVaultRoot('/Users/test/Orion/vaults/uid123')
      expect(getOrionRoot()).toBe('/Users/test/Orion/vaults/uid123')
      clearVaultRoot()
      expect(getOrionRoot()).toBe('/Users/test/Orion')
    })

    it('strips trailing slash from vault root', () => {
      setVaultRoot('/Users/test/Orion/vaults/uid123/')
      expect(getOrionRoot()).toBe('/Users/test/Orion/vaults/uid123')
    })
  })

  describe('PARA directory accessors with vault root', () => {
    beforeEach(() => {
      setVaultRoot('/Users/test/Orion/vaults/uid123')
    })

    it('getProjectsDir returns vault-scoped Projects path', () => {
      expect(getProjectsDir()).toBe('/Users/test/Orion/vaults/uid123/Projects')
    })

    it('getAreasDir returns vault-scoped Areas path', () => {
      expect(getAreasDir()).toBe('/Users/test/Orion/vaults/uid123/Areas')
    })

    it('resolve returns vault-scoped path', () => {
      expect(resolve('Projects', 'my-proj')).toBe(
        '/Users/test/Orion/vaults/uid123/Projects/my-proj'
      )
    })
  })
})
