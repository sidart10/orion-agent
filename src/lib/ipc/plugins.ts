/**
 * Plugin Management IPC Wrappers
 *
 * Thin wrappers around Tauri commands for plugin lifecycle operations.
 * All mutations route through the sidecar (single-writer) to prevent
 * write contention on installed_plugins.json.
 *
 * Rust commands: src-tauri/src/commands/plugins.rs
 * Sidecar registry: src-tauri/sidecar/plugins/plugin-registry.mjs
 *
 * @module lib/ipc/plugins
 */

import { invoke } from '@tauri-apps/api/core';

/**
 * Result of a plugin install/update operation.
 * Mirrors the sidecar InstalledPlugin shape returned by plugin-registry.mjs.
 */
/** A CLI tool a plugin declares as a dependency (P2). */
export interface PluginCliDependency {
  source: 'catalog' | 'npm' | 'github' | 'pip';
  ref: string;
  versionPolicy?: 'exact' | 'majorFloat' | 'latest';
}

/** Outcome of installing one declared CLI dependency on plugin install (P2). */
export interface PluginCliDependencyResult {
  ref: string;
  source: string;
  status: 'installed' | 'failed' | 'deferred';
  version?: string;
  error?: string;
  reason?: string;
}

export interface InstalledPluginResult {
  name: string;
  version: string;
  installPath: string;
  source: {
    type: string;
    path?: string;
    repo?: string;
    ref?: string;
    marketplace?: string;
    dirName?: string;
  };
  enabled: boolean;
  /** Trust tier (P4): true = verified (marketplace/bundled), false = unverified (github/local). Provenance, not a security control. */
  verified?: boolean;
  /** Git commit SHA pinned at install (P4 — github/marketplace sources). */
  gitCommitSha?: string;
  /** P4-b: a github update found a moved branch HEAD but did NOT advance (no confirmAdvance). Re-call updatePlugin(name, true) to apply. */
  updateAvailable?: boolean;
  /** P4-b: the currently-pinned SHA (when updateAvailable). */
  fromSha?: string;
  /** P4-b: the resolved upstream HEAD SHA the advance would move to (when updateAvailable). */
  toSha?: string;
  /** CLI dependencies declared by the plugin manifest (P2). */
  cliDependencies?: PluginCliDependency[];
  /** Per-dependency install outcomes, attached by the Rust install command (P2). */
  cliDependencyResults?: PluginCliDependencyResult[];
}

/**
 * Result of a plugin integrity verification.
 * Lists files that have been modified, are missing, or were added
 * relative to the plugin manifest's file hashes.
 */
export interface IntegrityResult {
  valid: boolean;
  modified: string[];
  missing: string[];
  added: string[];
}

/**
 * Install a plugin from a local directory path.
 *
 * @param sourcePath - Absolute path to the plugin source directory
 * @param scope - Optional scope for scoped installs (e.g., project-level)
 * @returns The installed plugin metadata
 */
export async function installPluginLocal(
  sourcePath: string,
  scope?: string,
  /** P4-c: a local-path plugin is unverified provenance — must opt in explicitly. */
  allowUnverifiedSource = false,
): Promise<InstalledPluginResult> {
  return invoke<InstalledPluginResult>('plugin_install_local', {
    sourcePath,
    scope,
    allowUnverifiedSource,
  });
}

/**
 * Install a plugin from a GitHub repository.
 *
 * @param repo - GitHub repository in "owner/repo" format
 * @param gitRef - Optional git ref (branch, tag, or commit SHA)
 * @param scope - Optional scope for scoped installs
 * @returns The installed plugin metadata
 */
export async function installPluginGithub(
  repo: string,
  gitRef?: string,
  scope?: string,
  /** P4-c: an arbitrary github repo is unverified provenance — must opt in explicitly. */
  allowUnverifiedSource = false,
): Promise<InstalledPluginResult> {
  return invoke<InstalledPluginResult>('plugin_install_github', {
    repo,
    gitRef,
    scope,
    allowUnverifiedSource,
  });
}

/**
 * Install a plugin from a marketplace repository.
 * Syncs the marketplace repo (git pull) and copies the plugin to the versioned cache.
 *
 * @param marketplace - Marketplace name (e.g., 'orion-official')
 * @param pluginDirName - Directory name of the plugin in the marketplace repo
 * @returns The installed plugin metadata
 */
export async function installFromMarketplace(
  marketplace: string,
  pluginDirName: string,
): Promise<InstalledPluginResult> {
  return invoke<InstalledPluginResult>('plugin_install_marketplace', {
    marketplace,
    pluginDirName,
  });
}

/**
 * A plugin listed from a synced marketplace clone (manifest-index entry).
 * Shape is emitted by the sidecar `plugin_list_marketplace` handler.
 */
export interface MarketplacePluginListing {
  /** Manifest name — the install identity AND the isInstalled cross-ref key. */
  name: string;
  /** Directory name in the marketplace repo (install parameter). */
  dirName: string;
  description?: string;
  version?: string;
  author?: string;
  keywords?: string[];
  agentCount?: number;
  skillCount?: number;
  commandCount?: number;
  connectorCount?: number;
}

/** Result of listing a marketplace's plugins. */
export interface MarketplaceListResult {
  plugins: MarketplacePluginListing[];
  /** Set when the git sync degraded (offline / force-pushed remote) — the listing is served from the existing clone, possibly empty. */
  syncError?: string;
}

/**
 * List the plugins available in a marketplace.
 * Syncs the marketplace clone when its manifest index is stale (first call may
 * git clone); a failed sync degrades to the existing clone via `syncError`.
 *
 * @param marketplace - Marketplace name (default 'orion-official')
 */
export async function listMarketplacePlugins(
  marketplace = 'orion-official',
): Promise<MarketplaceListResult> {
  const raw = await invoke<{
    plugins?: MarketplacePluginListing[] | null;
    syncError?: string | null;
  }>('plugin_list_marketplace', { marketplace });
  return { plugins: raw.plugins ?? [], syncError: raw.syncError ?? undefined };
}

/**
 * Uninstall a plugin by name.
 * Removes the plugin directory and registry entry.
 *
 * @param name - The plugin name to uninstall
 */
export async function uninstallPlugin(name: string): Promise<void> {
  return invoke<void>('plugin_uninstall', { name });
}

/**
 * Update an installed plugin.
 *
 * P4-b: for a github source, the default (confirmAdvance=false) NEVER silently
 * pulls the branch HEAD — it returns `updateAvailable` with `fromSha`/`toSha` when
 * the upstream has moved. Re-call with `confirmAdvance=true` to materialize the
 * exact resolved commit. The curated marketplace + local sources update directly.
 *
 * @param name - The plugin name to update
 * @param confirmAdvance - Opt in to advancing an unverified github plugin's pin
 * @returns The updated plugin metadata, or an `updateAvailable` descriptor
 */
export async function updatePlugin(
  name: string,
  confirmAdvance = false,
): Promise<InstalledPluginResult> {
  return invoke<InstalledPluginResult>('plugin_update', { name, confirmAdvance });
}

/**
 * Verify the integrity of an installed plugin.
 * Checks file hashes against the manifest to detect tampering or corruption.
 *
 * @param name - The plugin name to verify
 * @returns Integrity check results with lists of modified/missing/added files
 */
export async function verifyPluginIntegrity(name: string): Promise<IntegrityResult> {
  return invoke<IntegrityResult>('plugin_verify_integrity', { name });
}

/**
 * Toggle a plugin's enabled/disabled state.
 * Routed through sidecar (single-writer) to prevent write contention
 * on the shared installed_plugins.json registry file.
 *
 * @param name - The plugin name to toggle
 * @param enabled - Whether to enable (true) or disable (false) the plugin
 */
export async function togglePlugin(name: string, enabled: boolean): Promise<void> {
  return invoke<void>('plugin_toggle', { name, enabled });
}
