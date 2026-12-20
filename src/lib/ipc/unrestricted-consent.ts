/**
 * Unrestricted-mode consent IPC (#587 Phase B, D3).
 *
 * Rust is the authority (`src-tauri/src/unrestricted_consent.rs`): the
 * receipt is bound to the signed-in identity and the active profile database.
 * The renderer reads state, shows the dialog, and records an acknowledgement;
 * it never decides on its own that consent exists.
 */

import { invoke } from '@tauri-apps/api/core'

export interface UnrestrictedConsentState {
  /** Contract version the runtime requires right now. */
  consentVersion: number
  /** False when no signed-in identity is available — consent cannot be recorded. */
  identityAvailable: boolean
  /** True when a receipt for the current version, identity, and profile exists. */
  acknowledged: boolean
  acknowledgedAt: string | null
  userIdentity: string | null
}

export function getUnrestrictedConsentState(): Promise<UnrestrictedConsentState> {
  return invoke<UnrestrictedConsentState>('get_unrestricted_consent_state')
}

export function acknowledgeUnrestrictedConsent(copyDigest: string): Promise<UnrestrictedConsentState> {
  return invoke<UnrestrictedConsentState>('acknowledge_unrestricted_consent', { copyDigest })
}
