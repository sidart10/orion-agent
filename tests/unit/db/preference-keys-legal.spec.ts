/**
 * PREFERENCE_KEYS Legal Entries Tests
 * Phase 3 of PLAN-legal-docs: Verify ToS consent keys exist in schema
 */

import { describe, it, expect } from 'vitest'
import { PREFERENCE_KEYS } from '@/db/schema/userPreferences'

describe('PREFERENCE_KEYS legal entries', () => {
  it('includes TOS_CONSENT_VERSION key', () => {
    expect(PREFERENCE_KEYS.TOS_CONSENT_VERSION).toBe('tos_consent_version')
  })

  it('includes TOS_CONSENT_TIMESTAMP key', () => {
    expect(PREFERENCE_KEYS.TOS_CONSENT_TIMESTAMP).toBe('tos_consent_timestamp')
  })

  it('preserves existing keys (no regressions)', () => {
    expect(PREFERENCE_KEYS.WEB_SEARCH_ENABLED).toBe('web_search_enabled')
    expect(PREFERENCE_KEYS.TOOL_PERMISSION_MODE).toBe('tool_permission_mode')
    expect(PREFERENCE_KEYS.TELEMETRY_OPT_OUT).toBe('telemetry_opt_out')
  })
})
