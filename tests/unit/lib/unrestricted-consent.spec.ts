import { describe, expect, it } from 'vitest'
import {
  UNRESTRICTED_CONSENT_CONSEQUENCES,
  UNRESTRICTED_CONSENT_KEPT,
  UNRESTRICTED_CONSENT_VERSION,
  unrestrictedConsentCopyDigest,
} from '@/lib/unrestricted-consent'

describe('unrestricted consent contract (#587 Phase B)', () => {
  it('names the outward-facing stakes: local file deletion, email, Slack, calendar', () => {
    const copy = UNRESTRICTED_CONSENT_CONSEQUENCES.join(' ')
    expect(copy).toMatch(/delete files/i)
    expect(copy).toMatch(/email/i)
    expect(copy).toMatch(/slack/i)
    expect(copy).toMatch(/calendar/i)
  })

  it('states what is kept: explicit blocks and the secret floor', () => {
    const kept = UNRESTRICTED_CONSENT_KEPT.join(' ')
    expect(kept).toMatch(/block rules/i)
    expect(kept).toMatch(/\.env/i)
    expect(kept).toMatch(/private keys/i)
  })

  it('has a stable, versioned copy digest', () => {
    expect(UNRESTRICTED_CONSENT_VERSION).toBe(1)
    const digest = unrestrictedConsentCopyDigest()
    expect(digest).toMatch(/^fnv1a32-[0-9a-f]{8}$/)
    expect(unrestrictedConsentCopyDigest()).toBe(digest)
  })
})
