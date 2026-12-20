import { invoke } from '@tauri-apps/api/core'

/**
 * Open a local filesystem path with the OS file manager.
 *
 * Tauri's shell plugin is scoped to URL-like targets in Orion; local file and
 * folder paths must go through the Rust command.
 */
export async function revealInFinder(path: string): Promise<void> {
  await invoke('reveal_in_finder', { path })
}
