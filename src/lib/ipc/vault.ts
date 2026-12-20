/**
 * Vault IPC Wrappers
 * Vault System v1: Phase 2
 *
 * TypeScript wrappers for Rust vault commands.
 * These map 1:1 with the #[tauri::command] functions in commands/vault.rs.
 */
import { invoke } from '@tauri-apps/api/core';

/**
 * Per-user vault paths resolved from a Firebase UID.
 * Matches Rust VaultPaths struct (camelCase via serde).
 */
export interface VaultPaths {
  /** PARA content root: ~/Orion/vaults/{uid}/ */
  vaultRoot: string;
  /** Profile data root: app_data/profiles/{uid}/ */
  profileRoot: string;
  /** SQLite database: profile_root/orion.db */
  dbPath: string;
  /** SDK session persistence: profile_root/sdk-sessions/ */
  sdkSessionsDir: string;
  /** Context files: profile_root/context/ */
  contextDir: string;
}

/**
 * Resolve vault paths for a Firebase UID without creating directories.
 * Uses vault-registry.json override if one exists.
 */
export async function resolveActiveVault(uid: string): Promise<VaultPaths> {
  return invoke<VaultPaths>('resolve_active_vault', { uid });
}

/**
 * Set the active vault in Tauri managed state.
 * Resolves paths and stores them as the "current user" for the app lifetime.
 */
export async function setActiveVault(uid: string): Promise<VaultPaths> {
  return invoke<VaultPaths>('set_active_vault', { uid });
}

/**
 * Get the currently active vault paths, or null if no user is signed in.
 */
export async function getActiveVault(): Promise<VaultPaths | null> {
  return invoke<VaultPaths | null>('get_active_vault');
}

/**
 * Clear the active vault (on sign-out).
 */
export async function clearActiveVault(): Promise<void> {
  return invoke('clear_active_vault');
}

/**
 * Create all vault directories for a UID and register in vault-registry.json.
 * Creates PARA dirs (Projects, Areas, Resources, Archive, Inbox, .orion)
 * and profile dirs (sdk-sessions, context).
 */
export async function ensureVaultDirs(uid: string): Promise<VaultPaths> {
  return invoke<VaultPaths>('ensure_vault_dirs', { uid });
}

/** One top-level vault bucket's share of the vault (Settings → Data). */
export interface VaultBucketStats {
  /** Bucket dir name: Projects / Areas / Resources / Archive / Inbox / .orion */
  name: string;
  bytes: number;
  files: number;
}

/** Whole-vault composition — pure FS metadata from `get_vault_stats`. */
export interface VaultStats {
  vaultRoot: string;
  totalBytes: number;
  totalFiles: number;
  buckets: VaultBucketStats[];
}

/**
 * Vault composition for the Settings → Data page. Read-only FS walk
 * (metadata only, symlinks skipped). Null when no user is signed in.
 */
export async function getVaultStats(): Promise<VaultStats | null> {
  return invoke<VaultStats | null>('get_vault_stats');
}
