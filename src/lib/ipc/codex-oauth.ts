/**
 * Codex OAuth IPC Wrappers (VAL-003)
 *
 * Thin Tauri command + event wrappers for the Codex ("Sign in with ChatGPT")
 * OAuth flow. Mirrors `lib/ipc/mcp.ts`'s OAuth surface.
 *
 * Flow: `codexOAuthLogin()` is fire-and-forget — the sidecar drives the entire
 * UI through the `orion://codexOAuth/*` events surfaced by
 * `subscribeCodexOAuthEvents`. The browser is opened by the Rust routing
 * handler; the auth URL never crosses the window IPC boundary.
 *
 * @module lib/ipc/codex-oauth
 */

import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'

/**
 * On-disk Codex OAuth status. NEVER carries the access/refresh token.
 */
export interface CodexStatus {
  connected: boolean
  /** Access-token expiry as an epoch-milliseconds timestamp, when known. */
  expires?: number
  /**
   * ChatGPT entitlement plan decoded from the access-token JWT
   * (`chatgpt_plan_type`, lowercased — e.g. `"plus"`, `"prolite"`). The
   * visibility that distinguishes the unthrottled Plus wallet from the
   * throttled prolite tier. Absent when undecodable or unknown.
   */
  planType?: string
  /**
   * Which wallet backs the active token: `"codex-cli"` when the official Codex
   * CLI credential file exists on disk, else `"in-app"` (Orion's own login).
   * Absent when not connected.
   */
  source?: 'codex-cli' | 'in-app'
}

/**
 * Start the interactive Codex ("Sign in with ChatGPT") OAuth login.
 *
 * Fire-and-forget: the sidecar runs the (up-to-5-min) PKCE flow in the
 * background and drives the UI through the `orion://codexOAuth/*` events. The
 * browser is opened by the Rust routing handler on `codexOAuthLaunchBrowser`.
 * Resolves once the command is delivered to the sidecar (NOT on flow
 * completion — subscribe to events for that).
 */
export async function codexOAuthLogin(): Promise<void> {
  return invoke<void>('codex_oauth_login')
}

/**
 * Cancel an in-flight Codex OAuth login. Fire-and-forget.
 */
export async function codexOAuthCancel(): Promise<void> {
  return invoke<void>('codex_oauth_cancel')
}

/**
 * Disconnect Codex. The sidecar deletes the token file AND resets its cached
 * Pi model registry, then broadcasts `orion://codexOAuth/disconnected`.
 * Fire-and-forget — react to the broadcast event.
 */
export async function codexOAuthDisconnect(): Promise<void> {
  return invoke<void>('codex_oauth_disconnect')
}

/**
 * Read the Codex OAuth status (computed in Rust from the on-disk credential —
 * no sidecar round-trip). Returns `{ connected, expires?, planType?, source? }`
 * — never the token.
 */
export async function codexOAuthStatus(): Promise<CodexStatus> {
  return invoke<CodexStatus>('codex_oauth_status')
}

/** Codex OAuth lifecycle event payload (discriminated). */
export type CodexOAuthEvent =
  | { kind: 'progress'; message: string }
  | { kind: 'complete'; success: boolean }
  | { kind: 'error'; message: string; id?: string | null }
  | { kind: 'disconnected'; id?: string | null; removed: boolean }

/**
 * Subscribe to Codex OAuth lifecycle events from the sidecar.
 *
 * Wires four Tauri event channels — `orion://codexOAuth/progress`,
 * `orion://codexOAuth/complete`, `orion://codexOAuth/error`,
 * `orion://codexOAuth/disconnected` — to discriminated callbacks. Returns an
 * unsubscribe function that detaches every listener.
 *
 * (The `orion://codexOAuth/launchBrowser` channel does NOT exist — the browser
 * is opened in Rust and the auth URL never crosses the IPC boundary.)
 */
export async function subscribeCodexOAuthEvents(handlers: {
  onProgress?: (e: { message: string }) => void
  onComplete?: (e: { success: boolean }) => void
  onError?: (e: { message: string; id?: string | null }) => void
  onDisconnected?: (e: { id?: string | null; removed: boolean }) => void
}): Promise<UnlistenFn> {
  const unlisteners: UnlistenFn[] = []
  if (handlers.onProgress) {
    unlisteners.push(
      await listen<{ message: string }>(
        'orion://codexOAuth/progress',
        (e) => handlers.onProgress!(e.payload)
      )
    )
  }
  if (handlers.onComplete) {
    unlisteners.push(
      await listen<{ success: boolean }>(
        'orion://codexOAuth/complete',
        (e) => handlers.onComplete!(e.payload)
      )
    )
  }
  if (handlers.onError) {
    unlisteners.push(
      await listen<{ message: string; id?: string | null }>(
        'orion://codexOAuth/error',
        (e) => handlers.onError!(e.payload)
      )
    )
  }
  if (handlers.onDisconnected) {
    unlisteners.push(
      await listen<{ id?: string | null; removed: boolean }>(
        'orion://codexOAuth/disconnected',
        (e) => handlers.onDisconnected!(e.payload)
      )
    )
  }
  return () => {
    for (const un of unlisteners) un()
  }
}
