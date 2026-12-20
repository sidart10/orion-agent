/**
 * @module canvas/constants
 * @description Centralized extension constants for the canvas system.
 * All media/file extension Sets live here as the single source of truth.
 *
 * NOTE: The sidecar has its own media extension routing table in
 * `src-tauri/sidecar/canvas/canvas-tools.mjs`. Keep that table in sync when
 * adding or removing media artifact types.
 */

// Re-export media extension Sets from their original module
export { IMAGE_EXTENSIONS, VIDEO_EXTENSIONS, AUDIO_EXTENSIONS } from './media-extensions'

/**
 * Binary document formats that should open in the system default app
 * instead of the canvas fallback preview. getCanvasModeOrFallback()
 * returns null for these so FileTree can call shell.open().
 */
export const DIRECT_OPEN_EXTENSIONS = new Set([
  // Microsoft Office + legacy binary spreadsheets (open in system app)
  'docx', 'doc', 'ppt', 'xls', 'ods',
  // Note: Audio extensions removed — now handled as artifact tabs.
  // Archives
  'zip', 'tar', 'gz', 'rar', '7z',
  // Executables / disk images
  'dmg', 'app', 'exe',
  // Note: Image and video extensions removed — now handled as artifact tabs.
])
