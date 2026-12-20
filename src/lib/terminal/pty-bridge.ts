/**
 * PTY Bridge
 * Thin wrapper around Tauri invoke() and listen() for PTY IPC.
 *
 * Maps to Rust commands in src-tauri/src/commands/pty.rs:
 *   pty_spawn, pty_write, pty_resize, pty_kill
 * Events: pty:data, pty:exit
 */

import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'

export async function spawnPty(
  shell: string,
  args: string[],
  cwd: string,
  cols: number,
  rows: number
): Promise<number> {
  return invoke<number>('pty_spawn', { shell, args, cwd, cols, rows })
}

export async function writePty(id: number, data: string): Promise<void> {
  return invoke('pty_write', { id, data })
}

export async function resizePty(id: number, cols: number, rows: number): Promise<void> {
  return invoke('pty_resize', { id, cols, rows })
}

export async function killPty(id: number): Promise<void> {
  return invoke('pty_kill', { id })
}

export function onPtyData(
  callback: (payload: { id: number; data: string }) => void
): Promise<UnlistenFn> {
  return listen<{ id: number; data: string }>('pty:data', (event) =>
    callback(event.payload)
  )
}

export function onPtyExit(
  callback: (payload: { id: number; exitCode: number }) => void
): Promise<UnlistenFn> {
  return listen<{ id: number; exitCode: number }>('pty:exit', (event) =>
    callback(event.payload)
  )
}
