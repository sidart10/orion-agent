/**
 * Anthropic OAuth IPC wrappers.
 *
 * Thin Tauri command + event wrappers for the Anthropic ("Claude Pro/Max")
 * OAuth flow. The sidecar runs Pi's built-in `anthropic` OAuth provider and
 * persists credentials in the shared Pi OAuth auth file; Rust opens the browser.
 *
 * @module lib/ipc/anthropic-oauth
 */

import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'

export interface AnthropicStatus {
  connected: boolean
  /** Access-token expiry as an epoch-milliseconds timestamp, when known. */
  expires?: number
}

export async function anthropicOAuthLogin(): Promise<void> {
  return invoke<void>('anthropic_oauth_login')
}

export async function anthropicOAuthCancel(): Promise<void> {
  return invoke<void>('anthropic_oauth_cancel')
}

export async function anthropicOAuthDisconnect(): Promise<void> {
  return invoke<void>('anthropic_oauth_disconnect')
}

export async function anthropicOAuthStatus(): Promise<AnthropicStatus> {
  return invoke<AnthropicStatus>('anthropic_oauth_status')
}

export type AnthropicOAuthEvent =
  | { kind: 'progress'; message: string }
  | { kind: 'complete'; success: boolean }
  | { kind: 'error'; message: string; id?: string | null }
  | { kind: 'disconnected'; id?: string | null; removed: boolean }

export async function subscribeAnthropicOAuthEvents(handlers: {
  onProgress?: (e: { message: string }) => void
  onComplete?: (e: { success: boolean }) => void
  onError?: (e: { message: string; id?: string | null }) => void
  onDisconnected?: (e: { id?: string | null; removed: boolean }) => void
}): Promise<UnlistenFn> {
  const unlisteners: UnlistenFn[] = []
  if (handlers.onProgress) {
    unlisteners.push(
      await listen<{ message: string }>(
        'orion://anthropicOAuth/progress',
        (e) => handlers.onProgress!(e.payload)
      )
    )
  }
  if (handlers.onComplete) {
    unlisteners.push(
      await listen<{ success: boolean }>(
        'orion://anthropicOAuth/complete',
        (e) => handlers.onComplete!(e.payload)
      )
    )
  }
  if (handlers.onError) {
    unlisteners.push(
      await listen<{ message: string; id?: string | null }>(
        'orion://anthropicOAuth/error',
        (e) => handlers.onError!(e.payload)
      )
    )
  }
  if (handlers.onDisconnected) {
    unlisteners.push(
      await listen<{ id?: string | null; removed: boolean }>(
        'orion://anthropicOAuth/disconnected',
        (e) => handlers.onDisconnected!(e.payload)
      )
    )
  }
  return () => {
    for (const un of unlisteners) un()
  }
}
