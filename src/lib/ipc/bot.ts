/**
 * Bot IPC Commands
 *
 * Tauri invoke wrappers for messaging bot (Telegram/Discord) operations.
 */

import { invoke } from '@tauri-apps/api/core'

// ─── Types ────────────────────────────────────────────────────────

/** Status of a single bot platform. */
export interface BotPlatformStatus {
  token: string | null
  enabled: boolean
  status: string
}

/** Overall bot service status. */
export interface BotStatus {
  running: boolean
}

/** A paired platform user. */
export interface BotPairing {
  id: string
  platform: string
  platformUserId: string
  platformUsername: string | null
  platformChatId: string
  confirmedAt: string
}

/** Persistent config for a single platform (no token values, just presence). */
export interface BotConfigPlatform {
  hasToken: boolean
  enabled: boolean
}

/** Full bot config response. */
export interface BotConfig {
  telegram: BotConfigPlatform
  discord: BotConfigPlatform
}

// ─── Commands ─────────────────────────────────────────────────────

/**
 * Get current bot service status (running or not).
 */
export async function botGetStatus(): Promise<BotStatus> {
  return invoke<BotStatus>('bot_get_status')
}

/**
 * Get persisted bot configuration (token presence + enabled state).
 * Reads from {vaultRoot}/.orion/bot-tokens.json — survives app restart.
 */
export async function botGetConfig(): Promise<BotConfig> {
  return invoke<BotConfig>('bot_get_config')
}

/**
 * Configure a bot platform (set token, enable/disable).
 * Rewrites the bot token file inside the credential restart transaction, which
 * restarts the manager, cron and bot hosts.
 */
export async function botConfigurePlatform(
  platform: string,
  token: string | null,
  enabled: boolean,
): Promise<void> {
  return invoke<void>('bot_configure_platform', { platform, token, enabled })
}

/**
 * Confirm a pairing code entered in the Settings UI.
 * The bot service validates the code and adds the user to the allowlist.
 */
export async function botConfirmPairing(
  platform: string,
  pairingCode: string,
): Promise<void> {
  return invoke<void>('bot_confirm_pairing', { platform, pairingCode })
}

/**
 * Revoke a paired user's access.
 */
export async function botRevokePairing(
  platform: string,
  pairingId: string,
): Promise<void> {
  return invoke<void>('bot_revoke_pairing', { platform, pairingId })
}

/**
 * Request the bot service to emit its current pairings list.
 * Fire-and-trigger: pairings arrive via "orion://bot/update" event, not as a return value.
 */
export async function botGetPairings(): Promise<void> {
  return invoke<void>('bot_get_pairings')
}
