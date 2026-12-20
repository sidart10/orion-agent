/**
 * Sync IPC Commands
 *
 * Tauri invoke wrappers for device sync / mobile pairing operations.
 */

import { invoke } from '@tauri-apps/api/core'

// ─── Types ────────────────────────────────────────────────────────

/** Returned by start_pairing — contains the QR URL for mobile scanning. */
export interface PairingData {
  qrUrl: string
}

/** Discriminated union for pairing poll status. */
export type PairingStatus =
  | { status: 'pending' }
  | { status: 'authorized' }
  | { status: 'complete'; sessionId: string }
  | { status: 'failed'; reason: string }

/** Overall sync state for UI display. */
export interface SyncStatus {
  state: string
  sessionId?: string
  reason?: string
  logCount: number
}

export interface SyncLogEntry {
  timestamp: string
  direction: 'in' | 'out'
  msgType: string
  uuid?: string
  sizeBytes: number
  result: 'ok' | 'error'
  detail?: string
}

// ─── Commands ─────────────────────────────────────────────────────

/**
 * Initiate device pairing. Generates a keypair and returns a QR URL.
 */
export async function syncStartPairing(): Promise<PairingData> {
  return invoke<PairingData>('sync_start_pairing')
}

/**
 * Poll pairing status. Call repeatedly until status !== 'pending'.
 */
export async function syncConfirmPairing(): Promise<PairingStatus> {
  return invoke<PairingStatus>('sync_confirm_pairing')
}

/**
 * Get current sync connection status.
 */
export async function syncGetStatus(): Promise<SyncStatus> {
  return invoke<SyncStatus>('sync_get_status')
}

/**
 * Disconnect from the current sync session.
 */
export async function syncDisconnect(): Promise<void> {
  await invoke('sync_disconnect')
}

/**
 * Retrieve debug log entries for troubleshooting.
 */
export async function syncGetDebugLog(): Promise<SyncLogEntry[]> {
  return invoke<SyncLogEntry[]>('sync_get_debug_log')
}
