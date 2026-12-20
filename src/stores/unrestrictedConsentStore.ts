/**
 * Renderer CACHE of the Unrestricted-mode consent receipt (#587 Phase B, D3).
 *
 * Not persisted on purpose: the authority is the Rust/SQLite receipt bound to
 * the signed-in identity and the active profile database. A cached value is
 * only ever what Rust last reported, and `reset()` (called from
 * `resetAllStores()` on sign-out / account switch) drops it so another
 * identity can never inherit it.
 */

import { create } from 'zustand'
import {
  acknowledgeUnrestrictedConsent,
  getUnrestrictedConsentState,
  type UnrestrictedConsentState,
} from '@/lib/ipc/unrestricted-consent'
import { unrestrictedConsentCopyDigest } from '@/lib/unrestricted-consent'

interface UnrestrictedConsentStore {
  /** Last state Rust reported; null until the first refresh resolves. */
  state: UnrestrictedConsentState | null
  loading: boolean
  error: string | null
  refresh: () => Promise<UnrestrictedConsentState | null>
  acknowledge: () => Promise<UnrestrictedConsentState>
  reset: () => void
}

const INITIAL = { state: null, loading: false, error: null } as const

export const useUnrestrictedConsentStore = create<UnrestrictedConsentStore>()((set) => ({
  ...INITIAL,

  refresh: async () => {
    set({ loading: true })
    try {
      const state = await getUnrestrictedConsentState()
      set({ state, loading: false, error: null })
      return state
    } catch (err) {
      // The enforcement process stays authoritative. An unavailable status
      // must never make the renderer invent an acknowledgement.
      set({ loading: false, error: err instanceof Error ? err.message : String(err) })
      return null
    }
  },

  acknowledge: async () => {
    set({ loading: true })
    try {
      const state = await acknowledgeUnrestrictedConsent(unrestrictedConsentCopyDigest())
      set({ state, loading: false, error: null })
      return state
    } catch (err) {
      set({ loading: false, error: err instanceof Error ? err.message : String(err) })
      throw err
    }
  },

  reset: () => set({ ...INITIAL }),
}))

/** True only when Rust has reported a current receipt for this identity. */
export function selectConsentAcknowledged(store: UnrestrictedConsentStore): boolean {
  return store.state?.acknowledged === true
}
