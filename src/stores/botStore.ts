'use client'

/**
 * Bot Store — Zustand state for messaging bot integrations.
 *
 * Tracks per-platform connection status, paired users, and exposes
 * actions for token management, enable/disable, and pairing workflows.
 * Status updates arrive via Tauri events from the Rust bot service.
 */

import { create } from 'zustand'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import {
  botGetStatus,
  botGetConfig,
  botConfigurePlatform,
  botConfirmPairing,
  botRevokePairing,
  botGetPairings,
  type BotPairing,
} from '@/lib/ipc/bot'

// ─── Types ────────────────────────────────────────────────────────

export type PlatformStatus = 'disconnected' | 'connecting' | 'connected' | 'error' | 'conflict'

export interface PlatformState {
  status: PlatformStatus
  error: string | null
  hasToken: boolean
}

interface BotState {
  telegram: PlatformState
  discord: PlatformState
  pairings: BotPairing[]
  initialized: boolean
  serviceRunning: boolean

  // Actions
  init: () => Promise<void>
  destroy: () => void
  setToken: (platform: string, token: string) => Promise<void>
  setEnabled: (platform: string, enabled: boolean) => Promise<void>
  confirmPairing: (platform: string, code: string) => Promise<void>
  revokePairing: (platform: string, pairingId: string) => Promise<void>
  refreshPairings: () => Promise<void>
}

// ─── Event Payload ────────────────────────────────────────────────

interface BotUpdateEvent {
  type: string
  platform?: string
  status?: string
  error?: string
  hasToken?: boolean
  pairings?: BotPairing[]
}

// ─── Default State ────────────────────────────────────────────────

const DEFAULT_PLATFORM: PlatformState = {
  status: 'disconnected',
  error: null,
  hasToken: false,
}

// ─── Store ────────────────────────────────────────────────────────

let unlistenFn: UnlistenFn | null = null

export const useBotStore = create<BotState>((set, get) => ({
  telegram: { ...DEFAULT_PLATFORM },
  discord: { ...DEFAULT_PLATFORM },
  pairings: [],
  initialized: false,
  serviceRunning: false,

  init: async () => {
    if (get().initialized) return

    // CRITICAL: Subscribe to events FIRST, before triggering any commands
    // that emit events. Otherwise botStatus:connected and pairings events
    // arrive before the listener is registered and are lost.
    unlistenFn = await listen<BotUpdateEvent>('orion://bot/update', (event) => {
      const data = event.payload

      if (data.type === 'botStatus' && data.platform) {
        const platform = data.platform as 'telegram' | 'discord'
        if (platform === 'telegram' || platform === 'discord') {
          // Preserve hasToken from config — botStatus events don't include it
          const current = get()[platform]
          set({
            [platform]: {
              status: (data.status ?? 'disconnected') as PlatformStatus,
              error: data.error ?? null,
              hasToken: data.hasToken ?? current.hasToken,
            },
          })
        }
      }

      if (data.type === 'pairings' && data.pairings) {
        set({ pairings: data.pairings })
      }

      if (data.type === 'pairingConfirmed') {
        get().refreshPairings()
      }
    })

    // Now that the listener is active, load persisted config and trigger events
    try {
      const config = await botGetConfig()
      set({
        telegram: {
          status: config.telegram.hasToken && config.telegram.enabled ? 'connecting' : 'disconnected',
          error: null,
          hasToken: config.telegram.hasToken,
        },
        discord: {
          status: config.discord.hasToken && config.discord.enabled ? 'connecting' : 'disconnected',
          error: null,
          hasToken: config.discord.hasToken,
        },
      })
    } catch {
      // Config not available — defaults are fine
    }

    try {
      const status = await botGetStatus()
      set({ serviceRunning: status.running })
    } catch {
      set({ serviceRunning: false })
    }

    // Trigger pairings + status refresh — events will arrive via the listener above
    try { await botGetPairings() } catch { /* pairings arrive via events */ }

    set({ initialized: true })
  },

  destroy: () => {
    unlistenFn?.()
    unlistenFn = null
    set({ initialized: false, serviceRunning: false })
  },

  setToken: async (platform, token) => {
    const key = platform as 'telegram' | 'discord'
    set({ [key]: { ...get()[key], status: 'connecting' as PlatformStatus, error: null } })
    try {
      await botConfigurePlatform(platform, token, true)
    } catch (err) {
      set({
        [key]: {
          ...get()[key],
          status: 'error' as PlatformStatus,
          error: err instanceof Error ? err.message : 'Failed to set token',
        },
      })
    }
  },

  setEnabled: async (platform, enabled) => {
    const key = platform as 'telegram' | 'discord'
    if (enabled) {
      set({ [key]: { ...get()[key], status: 'connecting' as PlatformStatus, error: null } })
    }
    try {
      await botConfigurePlatform(platform, null, enabled)
      if (!enabled) {
        set({ [key]: { ...get()[key], status: 'disconnected' as PlatformStatus, error: null } })
      }
    } catch (err) {
      set({
        [key]: {
          ...get()[key],
          status: 'error' as PlatformStatus,
          error: err instanceof Error ? err.message : 'Failed to update',
        },
      })
    }
  },

  confirmPairing: async (platform, code) => {
    await botConfirmPairing(platform, code)
  },

  revokePairing: async (platform, pairingId) => {
    await botRevokePairing(platform, pairingId)
    // Optimistic removal
    set((state) => ({
      pairings: state.pairings.filter((p) => p.id !== pairingId),
    }))
  },

  refreshPairings: async () => {
    try {
      await botGetPairings()
      // Results arrive via event listener
    } catch {
      // Silent
    }
  },
}))
