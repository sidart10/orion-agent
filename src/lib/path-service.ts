/**
 * Centralized Path Service
 *
 * Resolves homeDir() once at app startup and provides sync accessors
 * for absolute Orion paths. Eliminates scattered homeDir() calls.
 */

import { homeDir } from '@tauri-apps/api/path'
import {
  ORION_ROOT,
  PROJECTS_DIR,
  AREAS_DIR,
  RESOURCES_DIR,
  ARCHIVE_DIR,
  INBOX_DIR,
  ORION_SYSTEM_DIR,
  buildOrionPath,
} from '@/lib/para/paths'

// ── Well-Known File Names ──────────────────────────────────────────

/** Metadata file in every PARA entity directory */
export const META_YAML = '_meta.yaml'

/** Claude context file in PARA entity directories */
export const CLAUDE_MD = 'CLAUDE.md'

/** Orion system config file */
export const CONFIG_YAML = 'config.yaml'

// Re-export directory constants for one-stop import
export {
  ORION_ROOT,
  PROJECTS_DIR,
  AREAS_DIR,
  RESOURCES_DIR,
  ARCHIVE_DIR,
  INBOX_DIR,
  ORION_SYSTEM_DIR,
  buildOrionPath,
}

// ── Path Service State ─────────────────────────────────────────────

let _homeDir: string | null = null
let _initPromise: Promise<void> | null = null
let _vaultRoot: string | null = null

/**
 * Initialize the path service. Call once at app startup.
 * Safe to call multiple times — subsequent calls are no-ops.
 */
export async function initPathService(): Promise<void> {
  if (_homeDir !== null) return
  if (_initPromise) return _initPromise

  _initPromise = homeDir().then((home) => {
    // Normalize: strip trailing slash
    _homeDir = home.endsWith('/') ? home.slice(0, -1) : home
  })

  return _initPromise
}

/**
 * Whether the path service has been initialized.
 */
export function isPathServiceReady(): boolean {
  return _homeDir !== null
}

// ── Sync Accessors (call only after init) ──────────────────────────

function assertReady(): string {
  if (_homeDir === null) {
    throw new Error(
      '[PathService] Not initialized. Call initPathService() at app startup before using sync accessors.'
    )
  }
  return _homeDir
}

/** Cached home directory (e.g., `/Users/example`) */
export function getHomeDir(): string {
  return assertReady()
}

/**
 * Absolute Orion root -- vault-aware.
 * Returns vault root if set (e.g., `/Users/example/Orion/vaults/uid123`),
 * otherwise falls back to legacy `~/Orion`.
 */
export function getOrionRoot(): string {
  if (_vaultRoot) return _vaultRoot
  if (process.env.NODE_ENV === 'development') {
    console.warn('[PathService] getOrionRoot() called without vault root set — falling back to legacy ~/Orion')
  }
  return `${assertReady()}/${ORION_ROOT}`
}

/** Absolute path to Projects directory */
export function getProjectsDir(): string {
  return `${getOrionRoot()}/${PROJECTS_DIR}`
}

/** Absolute path to Areas directory */
export function getAreasDir(): string {
  return `${getOrionRoot()}/${AREAS_DIR}`
}

/** Absolute path to Resources directory */
export function getResourcesDir(): string {
  return `${getOrionRoot()}/${RESOURCES_DIR}`
}

/** Absolute path to Archive directory */
export function getArchiveDir(): string {
  return `${getOrionRoot()}/${ARCHIVE_DIR}`
}

/** Absolute path to Inbox directory */
export function getInboxDir(): string {
  return `${getOrionRoot()}/${INBOX_DIR}`
}

/**
 * Resolve a relative Orion path to an absolute path.
 *
 * @param segments - Path segments under the active Orion root
 * @returns Absolute path (e.g., resolve('Projects', 'my-proj') => '/Users/example/Orion/Projects/my-proj')
 */
export function resolve(...segments: string[]): string {
  return `${getOrionRoot()}/${segments.join('/')}`
}

// ── Vault Root Override ────────────────────────────────────────────

/**
 * Set the vault root for the current user.
 * Called by VaultProvider after vault resolution.
 * All path accessors (getOrionRoot, getProjectsDir, etc.) will use this.
 */
export function setVaultRoot(vaultRoot: string): void {
  _vaultRoot = vaultRoot.endsWith('/') ? vaultRoot.slice(0, -1) : vaultRoot
}

/**
 * Check whether a vault root has been set (user is signed in).
 * Use for write-path guards — prevents writing to bare ~/Orion/.
 */
export function isVaultActive(): boolean {
  return _vaultRoot !== null
}

/**
 * Clear the vault root (sign-out).
 * Reverts all path accessors to legacy ~/Orion behavior.
 */
export function clearVaultRoot(): void {
  _vaultRoot = null
}

/**
 * Resolve a tilde path (~/...) to absolute. Passthrough for already-absolute paths.
 */
export function resolveTilde(path: string): string {
  if (path.startsWith('~/')) {
    return `${assertReady()}/${path.slice(2)}`
  }
  return path
}

/**
 * Check whether a filesystem path is absolute.
 * Handles Unix (`/...`) and Windows (`C:\...` or `C:/...`) absolute paths.
 */
export function isAbsolutePath(path: string): boolean {
  if (!path) return false
  if (path.startsWith('/')) return true
  // Windows drive letter (C:\ or C:/)
  return /^[A-Za-z]:[\\/]/.test(path)
}

/**
 * Resolve a path against the active vault root if it is relative.
 * Absolute paths (Unix or Windows) pass through unchanged.
 *
 * Use this before any Tauri invoke that requires an absolute path
 * (e.g. `stat`, `read_text_file`, `convertFileSrc`) — Tauri's fs scope
 * permissions are declared against absolute paths, so a bare relative
 * path produces a "forbidden path" error even when the file exists.
 */
export function resolveVaultPath(path: string): string {
  if (isAbsolutePath(path)) return path
  return `${getOrionRoot()}/${path}`
}

/**
 * Reset the path service (for testing only).
 * @internal
 */
export function _resetPathService(): void {
  _homeDir = null
  _initPromise = null
  _vaultRoot = null
}

/**
 * Set home dir directly (for testing only).
 * @internal
 */
export function _setHomeDir(home: string): void {
  _homeDir = home.endsWith('/') ? home.slice(0, -1) : home
}
