/**
 * Device IPC Wrappers
 * Epic A1 Story A1.2 - Device ID Generation & Storage
 *
 * @module lib/ipc/device
 */

import { invoke } from '@tauri-apps/api/core';

/**
 * Get the device ID from the Rust backend.
 * Returns existing ID from SQLite or generates a new UUID v4.
 *
 * @returns Promise resolving to device ID string
 * @throws Error if Tauri IPC fails
 */
export async function getDeviceId(): Promise<string> {
  return invoke<string>('get_device_id');
}

/**
 * Reset the device ID, generating a new UUID v4.
 * This clears rate limits and usage history on the proxy.
 *
 * @returns Promise resolving to new device ID string
 * @throws Error if Tauri IPC fails
 */
export async function resetDeviceId(): Promise<string> {
  return invoke<string>('reset_device_id');
}
