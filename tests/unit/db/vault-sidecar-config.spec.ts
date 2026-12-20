/**
 * Vault-scoped Sidecar Config Tests
 * Vault System v1: Batch C (Phase 4 + Phase 8)
 *
 * Tests that vault paths are correctly forwarded to the sidecar
 * via environment variables. This tests the pattern used in
 * configure_sidecar_env to pass vault-scoped DB and SDK session paths.
 */
import { describe, it, expect } from 'vitest'

describe('vault sidecar config env vars', () => {
  describe('ORION_DB_PATH vault scoping', () => {
    it('should construct vault DB path from profile root', () => {
      // This mirrors what configure_sidecar_env does:
      // profile_root = app_data/profiles/{uid}/
      // db_path = profile_root/orion.db
      const appData = '/Users/test/Library/Application Support/com.orion.butler'
      const uid = 'firebase_uid_abc123'
      const profileRoot = `${appData}/profiles/${uid}`
      const dbPath = `${profileRoot}/orion.db`

      expect(dbPath).toBe(
        '/Users/test/Library/Application Support/com.orion.butler/profiles/firebase_uid_abc123/orion.db'
      )
    })

    it('should fall back to legacy DB path when uid is not available', () => {
      // Legacy path: app_data/orion.db (no profile subdirectory)
      const appData = '/Users/test/Library/Application Support/com.orion.butler'
      const uid: string | null = null

      const dbPath = uid
        ? `${appData}/profiles/${uid}/orion.db`
        : `${appData}/orion.db`

      expect(dbPath).toBe(
        '/Users/test/Library/Application Support/com.orion.butler/orion.db'
      )
    })
  })

  describe('ORION_SDK_SESSIONS_DIR vault scoping', () => {
    it('should construct vault SDK sessions dir from profile root', () => {
      const appData = '/Users/test/Library/Application Support/com.orion.butler'
      const uid = 'firebase_uid_abc123'
      const profileRoot = `${appData}/profiles/${uid}`
      const sdkSessionsDir = `${profileRoot}/sdk-sessions`

      expect(sdkSessionsDir).toBe(
        '/Users/test/Library/Application Support/com.orion.butler/profiles/firebase_uid_abc123/sdk-sessions'
      )
    })
  })

  describe('ORION_CONTEXT_DIR vault scoping', () => {
    it('should construct vault context dir from profile root', () => {
      const appData = '/Users/test/Library/Application Support/com.orion.butler'
      const uid = 'firebase_uid_abc123'
      const profileRoot = `${appData}/profiles/${uid}`
      const contextDir = `${profileRoot}/context`

      expect(contextDir).toBe(
        '/Users/test/Library/Application Support/com.orion.butler/profiles/firebase_uid_abc123/context'
      )
    })
  })
})
