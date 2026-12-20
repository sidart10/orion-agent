/**
 * CLI Tools IPC Wrappers
 *
 * TypeScript wrappers for Tauri commands that manage CLI tool
 * discovery, installation, and updates.
 *
 * @module lib/ipc/cli-tools
 * @see src/stores/cliToolStore.ts — Zustand store consumer
 */

import { invoke } from '@tauri-apps/api/core'

// =============================================================================
// Types
// =============================================================================

export type ToolCategory = 'apple' | 'web' | 'utility' | 'delegation'
export type ToolPlatform = 'macosOnly' | 'crossPlatform'
export type InstalledSource = 'managed' | 'systemPath'

export type InstallMethod =
  | 'githubRelease'
  | 'userBinary'
  | { pythonPackage: { packageName: string | null } }
  /** npm package — Orion installs the pinned version into a managed prefix. */
  | { npmPackage: { packageName: string | null } }
  /** Delegation CLIs — installed and managed outside Orion (docs link only). */
  | { external: { docsUrl: string } }

/** Snapshot-contract tool kind: External install method → 'delegation'; everything else (incl. custom) → 'native'. */
export type ToolKind = 'native' | 'delegation'

export function isExternalInstallMethod(
  m: InstallMethod,
): m is { external: { docsUrl: string } } {
  return typeof m === 'object' && m !== null && 'external' in m
}

export function toolKindOf(m: InstallMethod): ToolKind {
  return isExternalInstallMethod(m) ? 'delegation' : 'native'
}

export function docsUrlOf(m: InstallMethod): string | null {
  return isExternalInstallMethod(m) ? m.external.docsUrl : null
}

export interface CliToolDefinition {
  slug: string
  binaryName: string
  displayName: string
  description: string
  githubRepo: string
  category: ToolCategory
  platform: ToolPlatform
  installMethod: InstallMethod
  versionFlag: string
  iconifyIcon: string
  fallbackIcon: string
  capabilities: { label: string }[]
  macosPermissions: MacosPermission[]
  identityKeyword: string
  /** True for user-registered custom tools (Phase B). Optional so existing fixtures stay valid. */
  custom?: boolean
}

export interface MacosPermission {
  name: string
  instruction: string
}

export interface DiscoveredTool {
  slug: string
  installed: boolean
  version: string | null
  source: InstalledSource | null
  binaryPath: string | null
  latestVersion: string | null
  updateAvailable: boolean
}

export interface InstalledTool {
  slug: string
  version: string
  installedAt: string
  binaryPath: string
  source: InstalledSource
  sha256: string | null
}

export interface ToolUpdateInfo {
  slug: string
  installedVersion: string
  latestVersion: string
  updateAvailable: boolean
}

// =============================================================================
// IPC Functions
// =============================================================================

/**
 * Fetch the static tool catalog from the Rust backend.
 * Returns all known CLI tool definitions regardless of install state.
 */
export async function getToolCatalog(): Promise<CliToolDefinition[]> {
  return invoke<CliToolDefinition[]>('get_tool_catalog')
}

/**
 * Discover which tools are installed on this system.
 * Checks both managed installs and system PATH.
 */
export async function discoverTools(): Promise<DiscoveredTool[]> {
  return invoke<DiscoveredTool[]>('discover_tools')
}

/**
 * Install a CLI tool by slug.
 * Downloads the binary and places it in the managed tools directory.
 * Progress events are emitted via 'cli-tool-install-progress' Tauri event.
 */
export async function installTool(slug: string): Promise<InstalledTool> {
  return invoke<InstalledTool>('install_tool', { slug })
}

/**
 * Uninstall a managed CLI tool by slug.
 * Removes the binary from the managed tools directory.
 */
export async function uninstallTool(slug: string): Promise<void> {
  return invoke<void>('uninstall_tool', { slug })
}

/**
 * Check for available updates for all installed tools.
 * Returns update info only for tools that have newer versions available.
 */
export async function checkToolUpdates(): Promise<ToolUpdateInfo[]> {
  return invoke<ToolUpdateInfo[]>('check_tool_updates')
}

/**
 * Hide a system-discovered CLI tool so it no longer appears in the UI.
 * Does not uninstall the tool — only marks it as hidden in the registry.
 */
export async function hideTool(slug: string): Promise<void> {
  return invoke<void>('hide_tool', { slug })
}

/**
 * Unhide a previously hidden CLI tool, making it visible in the UI again.
 */
export async function unhideTool(slug: string): Promise<void> {
  return invoke<void>('unhide_tool', { slug })
}

/**
 * Get the list of tool slugs that have been hidden by the user.
 */
export async function getHiddenTools(): Promise<string[]> {
  return invoke<string[]>('get_hidden_tools')
}

/**
 * Disable a CLI tool -- it remains installed but Orion will not use it.
 * The sandbox will block it from running until re-enabled.
 */
export async function disableTool(slug: string): Promise<void> {
  return invoke<void>('disable_tool', { slug })
}

/**
 * Re-enable a previously disabled CLI tool.
 */
export async function enableTool(slug: string): Promise<void> {
  return invoke<void>('enable_tool', { slug })
}

/**
 * Get the list of tool slugs that have been disabled by the user.
 */
export async function getDisabledTools(): Promise<string[]> {
  return invoke<string[]>('get_disabled_tools')
}

// =============================================================================
// Custom CLI tools (Phase B — user-registered binaries)
// =============================================================================

export interface AddCustomCliToolArgs {
  displayName: string
  binaryName: string
  /** Explicit binary location; omit to resolve via PATH. */
  binaryPath?: string
  description?: string
  capabilities?: string[]
}

/**
 * Register a user-provided CLI binary as a custom tool. The Rust side
 * validates the binary exists (explicit path or PATH lookup) and persists
 * it to app-data tools/custom-tools.json. Returns the merged catalog entry.
 */
export async function addCustomCliTool(
  args: AddCustomCliToolArgs,
): Promise<CliToolDefinition> {
  return invoke<CliToolDefinition>('add_custom_cli_tool', { args })
}

/**
 * Remove a user-registered custom tool (registration only — never deletes
 * the binary). Rejects built-in slugs.
 */
export async function removeCustomCliTool(slug: string): Promise<void> {
  return invoke<void>('remove_custom_cli_tool', { slug })
}

/**
 * Check whether a bare command name resolves on the user's PATH (via
 * which/where). Used by the Add MCP server dialog's stdio pre-check to warn,
 * before submit, that a local server's launch command (e.g. `npx`, `uvx`) is
 * missing — Orion can't spawn a command that isn't installed. Non-blocking:
 * callers surface a warning, not a hard error. Rejects path separators /
 * whitespace (pass a command, not a path).
 */
export async function checkBinaryOnPath(binary: string): Promise<boolean> {
  return invoke<boolean>('check_binary_on_path', { binary })
}
