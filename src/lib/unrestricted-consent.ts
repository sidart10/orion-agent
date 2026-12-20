/**
 * Unrestricted-mode consent contract (#587 Phase B, D3).
 *
 * The copy shown in the one-time consent dialog, its contract version, and a
 * deterministic digest of that copy. Rust owns the AUTHORITATIVE receipt
 * (`src-tauri/src/unrestricted_consent.rs`): it stores the version, the
 * signed-in identity, the profile database identity, this digest, and the
 * acknowledgement time. The renderer only ever caches what Rust reports.
 *
 * Bump `UNRESTRICTED_CONSENT_VERSION` when the consequences change
 * materially — every user is then treated as consent-pending and runs
 * Sandboxed until they acknowledge again. Keep it in sync with
 * `UNRESTRICTED_CONSENT_VERSION` in the Rust module.
 */

export const UNRESTRICTED_CONSENT_VERSION = 1 as const

/** What changes when Unrestricted is on. Names the outward-facing stakes. */
export const UNRESTRICTED_CONSENT_CONSEQUENCES = [
  'Read, change, and delete files anywhere your account can access, without asking first.',
  'Send email, post to Slack, and change calendar events through connected services, without asking first.',
  'Run shell commands and connector tools without a permission prompt.',
] as const

/** What does NOT change. */
export const UNRESTRICTED_CONSENT_KEPT = [
  'Your explicit block rules still apply.',
  'The secret floor stays untouchable: .env files, private keys, and cloud credentials.',
] as const

/**
 * FNV-1a 32-bit over the versioned copy. This is an audit tag recorded with
 * the receipt (so a stored receipt can be matched to the exact wording the
 * user saw), not a security primitive — Rust binds the receipt to identity.
 */
export function unrestrictedConsentCopyDigest(): string {
  const text = [
    `v${UNRESTRICTED_CONSENT_VERSION}`,
    ...UNRESTRICTED_CONSENT_CONSEQUENCES,
    ...UNRESTRICTED_CONSENT_KEPT,
  ].join('\n')
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return `fnv1a32-${hash.toString(16).padStart(8, '0')}`
}
