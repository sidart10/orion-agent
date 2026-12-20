/**
 * Cross-platform default shell detection.
 *
 * Uses @tauri-apps/plugin-os for platform detection (works in Tauri webview
 * where process.platform is unavailable).
 */

import { platform } from '@tauri-apps/plugin-os'

export function getDefaultShell(): { shell: string; args: string[] } {
  const os = platform()

  if (os === 'windows') {
    return { shell: 'pwsh.exe', args: [] }
  }

  // macOS / Linux: respect SHELL env var when available
  const userShell =
    typeof process !== 'undefined' ? process.env.SHELL : undefined

  return { shell: userShell || '/bin/zsh', args: ['-l'] }
}
