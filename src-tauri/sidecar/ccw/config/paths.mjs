/**
 * CCW Storage Path Resolution
 *
 * Vault-aware path resolver for CCW (Claude Code Workflows) data storage.
 * Read paths fall back to ~/Orion/ for backward compat; write paths return null
 * when no vault is active so callers can skip the operation gracefully.
 *
 * ensure_ccw_assets (src-tauri/src/commands/vault.rs) creates .orion/ccw/ on
 * vault init when the bundled CCW assets are found; the data subfolders this
 * module resolves are not scaffolded. Use ensureCcwDir() before any write.
 */

import { join, resolve } from 'path';
import { mkdirSync } from 'fs';
import { createHash } from 'crypto';
import { getOrionHome, requireVaultRoot } from '../../lib/paths.mjs';

// ── Path resolution ─────────────────────────────────────────────────────

/**
 * CCW root for WRITE operations (vault-required).
 * Returns null when no vault is active — callers must handle gracefully.
 */
export function getCcwRoot() {
  const vaultRoot = requireVaultRoot();
  if (!vaultRoot) return null;
  return join(vaultRoot, '.orion', 'ccw');
}

/**
 * CCW root for READ operations (fallback to ~/Orion/).
 * Always returns a path — may not exist yet.
 */
export function getCcwRootForRead() {
  return join(getOrionHome(), '.orion', 'ccw');
}

/**
 * Ensure a CCW directory exists before writing.
 * The data subfolders under .orion/ccw/ are not scaffolded — create on demand.
 */
export function ensureCcwDir(dirPath) {
  mkdirSync(dirPath, { recursive: true });
}

/**
 * Convert an absolute project path to a safe folder name.
 * Handles drive letters (Windows), WSL paths, and long paths (SHA256 suffix).
 *
 * Examples:
 *   /Users/example/projects/foo → Users-example-projects-foo
 *   C:\Users\sid\foo       → C-Users-example-foo
 */
export function pathToFolderName(absolutePath) {
  const resolved = resolve(absolutePath);
  let normalized = resolved;

  // Windows drive letter: C:\... → C-...
  if (/^[A-Z]:\\/i.test(normalized)) {
    normalized = normalized[0] + normalized.slice(2);
  }
  // WSL paths: /mnt/c/... → c-...
  if (normalized.startsWith('/mnt/')) {
    normalized = normalized.slice(5);
  }

  // Replace all separators and special chars with dashes
  let folderName = normalized
    .replace(/[/\\]/g, '-')
    .replace(/^-+/, '')        // trim leading dashes
    .replace(/-+$/g, '')       // trim trailing dashes
    .replace(/-{2,}/g, '-');   // collapse consecutive dashes

  // Length limit with SHA256 suffix for uniqueness
  const MAX_LEN = 100;
  if (folderName.length > MAX_LEN) {
    const hash = createHash('sha256').update(resolved).digest('hex').slice(0, 8);
    folderName = folderName.slice(0, MAX_LEN - 9) + '-' + hash;
  }

  return folderName;
}

/**
 * Get project-specific CCW paths for WRITE operations.
 * Returns null when no vault is active.
 *
 * @param {string} projectPath - Absolute path to the user's project
 * @returns {object|null} Paths object or null if no vault
 */
export function getCcwProjectPaths(projectPath) {
  const ccwRoot = getCcwRoot();
  if (!ccwRoot) return null;
  const projectId = pathToFolderName(projectPath);
  const root = join(ccwRoot, 'projects', projectId);
  return {
    root,
    sessions: join(root, 'sessions'),
    activeDir: join(root, 'sessions', 'active'),
    archiveDir: join(root, 'sessions', 'archives'),
    checkpoints: join(root, 'checkpoints'),
    loops: join(root, 'loops'),
    flows: join(root, 'flows'),
    sessionState: join(root, 'session-state'),
  };
}

/**
 * Get project-specific CCW paths for READ operations (with fallback).
 * Always returns a paths object — directories may not exist.
 *
 * @param {string} projectPath - Absolute path to the user's project
 * @returns {object} Paths object
 */
export function getCcwProjectPathsForRead(projectPath) {
  const ccwRoot = getCcwRootForRead();
  const projectId = pathToFolderName(projectPath);
  const root = join(ccwRoot, 'projects', projectId);
  return {
    root,
    sessions: join(root, 'sessions'),
    activeDir: join(root, 'sessions', 'active'),
    archiveDir: join(root, 'sessions', 'archives'),
    checkpoints: join(root, 'checkpoints'),
    loops: join(root, 'loops'),
    flows: join(root, 'flows'),
    sessionState: join(root, 'session-state'),
  };
}

// ── Session Root Resolution ─────────────────────────────────────────────

/**
 * Get the active session root directory.
 *
 * IMPORTANT: projectPath MUST be passed explicitly by the caller.
 * process.env.ORION_ACTIVE_PROJECT_DIR is not set (see the NOTE in
 * query/handler.mjs handleQueryInternal). Callers: CCW hooks receive
 * projectPath via deps/options from handler.mjs, which gets it from
 * buildQueryContext (query/build-query-context.mjs) as `userProjectDir` /
 * `effectiveCwd`.
 *
 * @param {string|null} projectPath - The active PARA project path, or null for ad-hoc
 * @returns {{ root: string, activeDir: string, archiveDir: string, isProjectScoped: boolean } | null}
 */
export function getSessionRoot(projectPath) {
  if (projectPath) {
    const root = join(projectPath, '.workflow');
    return {
      root,
      activeDir: join(root, 'active'),
      archiveDir: join(root, 'archives'),
      isProjectScoped: true,
    };
  }

  // Fallback: vault-global (no project active = ad-hoc session)
  const vaultRoot = requireVaultRoot();
  if (!vaultRoot) return null;

  const root = join(vaultRoot, '.orion', 'ccw', 'sessions');
  return {
    root,
    activeDir: join(root, 'active'),
    archiveDir: join(root, 'archives'),
    isProjectScoped: false,
  };
}

/**
 * Read-path variant: always returns a path (falls back to ~/Orion/).
 * Same parameter contract as getSessionRoot — projectPath is explicit, not from env.
 *
 * @param {string|null} projectPath - The active PARA project path, or null for ad-hoc
 * @returns {{ root: string, activeDir: string, archiveDir: string, isProjectScoped: boolean }}
 */
export function getSessionRootForRead(projectPath) {
  if (projectPath) {
    const root = join(projectPath, '.workflow');
    return {
      root,
      activeDir: join(root, 'active'),
      archiveDir: join(root, 'archives'),
      isProjectScoped: true,
    };
  }

  const root = join(getOrionHome(), '.orion', 'ccw', 'sessions');
  return {
    root,
    activeDir: join(root, 'active'),
    archiveDir: join(root, 'archives'),
    isProjectScoped: false,
  };
}
