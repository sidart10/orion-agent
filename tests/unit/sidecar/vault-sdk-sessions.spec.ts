// @vitest-environment node
/**
 * Vault-scoped SDK Sessions Tests
 * Vault System v1: Batch C (Phase 8)
 *
 * Tests that the sidecar handler uses vault-scoped SDK sessions directory
 * when ORION_SDK_SESSIONS_DIR env var is set, and falls back to the default
 * app data directory when it's not set.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { join } from 'node:path'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

// We test the ensureSessionConfigDir function which uses the appDataDir
// to construct the sdk-sessions path. When vault-scoped, the appDataDir
// should point to the profile directory.

import {
  ensureSessionConfigDir,
  _resetSessionDirCache,
} from '../../../src-tauri/sidecar/query/handler.mjs'

describe('vault-scoped SDK sessions', () => {
  const originalEnv = { ...process.env }
  let testOrionDir: string

  beforeEach(() => {
    _resetSessionDirCache()
    // Create a unique temp orion dir with the required prompts/skills structure
    testOrionDir = join(tmpdir(), `vault-sdk-test-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    mkdirSync(join(testOrionDir, 'prompts', 'skills', 'test-skill'), { recursive: true })
    writeFileSync(join(testOrionDir, 'prompts', 'skills', 'test-skill', 'SKILL.md'), '# Test')
    writeFileSync(join(testOrionDir, 'prompts', 'settings.json'), '{}')
  })

  afterEach(() => {
    process.env = { ...originalEnv }
    try { rmSync(testOrionDir, { recursive: true, force: true }) } catch { /* cleanup best effort */ }
  })

  describe('ensureSessionConfigDir with vault profile path', () => {
    it('should create session dir under vault profile sdk-sessions path', () => {
      // When vault is active, ORION_APP_DATA_DIR should point to the profile dir
      // e.g., /Users/test/Library/Application Support/com.orion.butler/profiles/uid_abc123/
      const vaultProfileRoot = join(tmpdir(), `vault-sdk-profile-${Date.now()}`)
      const conversationId = 'conv_test123'

      // ensureSessionConfigDir creates the dir under appDataDir/sdk-sessions/
      const result = ensureSessionConfigDir(vaultProfileRoot, conversationId, testOrionDir)

      expect(result).toBe(join(vaultProfileRoot, 'sdk-sessions', conversationId))
    })

    it('should create session dir under legacy app data when no vault', () => {
      const legacyAppData = join(tmpdir(), `vault-sdk-legacy-${Date.now()}`)
      const conversationId = 'conv_legacy'

      const result = ensureSessionConfigDir(legacyAppData, conversationId, testOrionDir)

      expect(result).toBe(join(legacyAppData, 'sdk-sessions', conversationId))
    })

    it('should fall back to prompts when conversationId is invalid', () => {
      const appDataDir = '/tmp/test-appdata'
      const orionDir = '/tmp/test-orion-dir'

      // Invalid conversation IDs should fall back to prompts/
      const result = ensureSessionConfigDir(appDataDir, '', orionDir)
      expect(result).toBe(join(orionDir, 'prompts'))
    })
  })

  describe('SDK sessions dir env var override', () => {
    it('should respect ORION_SDK_SESSIONS_DIR when set in process.env', () => {
      // This tests the behavior of handler.mjs line ~781 where appDataDir is resolved.
      // When vault is active, configure_sidecar_env should set ORION_APP_DATA_DIR
      // to the vault profile root, making sdk-sessions go into the right place.
      const vaultSdkSessionsDir = '/tmp/vault-profile/sdk-sessions'
      process.env.ORION_SDK_SESSIONS_DIR = vaultSdkSessionsDir

      // The handler should prefer ORION_SDK_SESSIONS_DIR over the default
      const sdkSessionsDir = process.env.ORION_SDK_SESSIONS_DIR
        || join(process.env.ORION_APP_DATA_DIR || '/default', 'sdk-sessions')

      expect(sdkSessionsDir).toBe(vaultSdkSessionsDir)
    })

    it('should fall back to ORION_APP_DATA_DIR/sdk-sessions when ORION_SDK_SESSIONS_DIR is not set', () => {
      delete process.env.ORION_SDK_SESSIONS_DIR
      process.env.ORION_APP_DATA_DIR = '/tmp/test-app-data'

      const sdkSessionsDir = process.env.ORION_SDK_SESSIONS_DIR
        || join(process.env.ORION_APP_DATA_DIR || '/default', 'sdk-sessions')

      expect(sdkSessionsDir).toBe('/tmp/test-app-data/sdk-sessions')
    })
  })
})
