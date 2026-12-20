/**
 * Cross-platform path utilities for Orion Agent.
 * Centralizes ~/Orion/ path construction to avoid string concatenation
 * with forward slashes (breaks on Windows).
 */
import { join } from 'path';
import { homedir } from 'os';

/**
 * Orion PARA workspace root.
 * Vault-aware: reads ORION_VAULT_ROOT env var if set (forwarded by config.rs),
 * falls back to ~/Orion/ for legacy/unsigned-in mode.
 *
 * ORION_VAULT_ROOT = ~/Orion/vaults/{firebase_uid}/ when user is signed in.
 * Unset or empty = backward-compatible ~/Orion/ flat mode.
 */
export function getOrionHome() {
  const vaultRoot = process.env.ORION_VAULT_ROOT;
  if (vaultRoot && vaultRoot.length > 0) {
    return vaultRoot;
  }
  return join(homedir(), 'Orion');
}

/**
 * Canonical user-created skills directory for a given vault root.
 *
 * SINGLE SOURCE OF TRUTH for the user-skills subpath. The path is
 * `{vaultRoot}/.orion/skills/` — matching the Claude session-config default
 * (query/session-config.mjs), the Studio CRUD/enumeration path (Rust
 * commands/skill.rs + capability.rs), and where every real vault on disk stores
 * its skills. The Pi engine (run-pi-engine.mjs) previously used the bare
 * `{vaultRoot}/skills/` subpath — which is always empty — so user skills never
 * loaded on Pi. Both engines now derive the subpath here so it can never drift.
 *
 * Callers pass their OWN authoritative vault root: session-config uses
 * getOrionHome(); the Pi path uses ctx.orionHome (constraint C2 — must NOT use
 * getOrionHome() there, which can fall back to bare ~/Orion).
 *
 * @param {string} vaultRoot - The vault root (getOrionHome() or ctx.orionHome).
 * @returns {string} `{vaultRoot}/.orion/skills`
 */
export function userSkillsDirFor(vaultRoot) {
  return join(vaultRoot, '.orion', 'skills');
}

/**
 * Base skill discovery roots shared by runtime paths that load bundled skills
 * plus the active vault's user-created skills.
 *
 * Plugin skill roots are intentionally appended by the caller because each
 * runtime applies its own plugin filtering and symlink guards.
 *
 * @param {string} orionDir - Orion app/repo root containing prompts/.
 * @param {string|null|undefined} vaultRoot - Active vault root, if available.
 * @returns {string[]} `[prompts/skills, vault/.orion/skills?]`
 */
export function skillDiscoveryRootsFor(orionDir, vaultRoot) {
  const paths = [join(orionDir, 'prompts', 'skills')];
  if (vaultRoot) paths.push(userSkillsDirFor(vaultRoot));
  return paths;
}

/**
 * Resolve the bundled `prompts/` root that ships with Orion.
 * Mirrors resolveBuiltinAgentsDir() in sdk-runner.mjs:
 * ORION_DIR (only when already in the environment; Rust does not set it)
 * → CLAUDE_PROJECT_DIR → process.cwd().
 * @returns {string} `{appRoot}/prompts`
 */
export function bundledPromptsDir() {
  const root =
    process.env.ORION_DIR ||
    process.env.CLAUDE_PROJECT_DIR ||
    process.cwd();
  return join(root, 'prompts');
}

/**
 * Canonical BUNDLED design-systems directory (ships with the app).
 * `{appRoot}/prompts/design-systems` — read-only at runtime.
 * @returns {string}
 */
export function bundledDesignSystemsDir() {
  return join(bundledPromptsDir(), 'design-systems');
}

/**
 * Canonical USER design-systems directory for a given vault root.
 *
 * `{vaultRoot}/.orion/design-systems/` — the writable layer, mirroring
 * userSkillsDirFor(). User entries OVERRIDE bundled ones of the same slug
 * (vault-over-bundle), exactly like the skills/agents resolution. Travels
 * with vault backup/sync.
 *
 * @param {string} vaultRoot - The vault root (getOrionHome() or ctx.orionHome).
 * @returns {string} `{vaultRoot}/.orion/design-systems`
 */
export function userDesignSystemsDirFor(vaultRoot) {
  return join(vaultRoot, '.orion', 'design-systems');
}

/**
 * `{vaultRoot}/.orion/design-systems/.pending/` — the staging layer for the
 * D.4 review-gated authoring seam. An imported brand lands here as a candidate;
 * the user promotes it to the live `userDesignSystemsDirFor()` layer (accept)
 * or discards it (reject). The dot-prefix means the design-system loader
 * (loader.mjs scanLayer skips names starting with `.`/`_`) NEVER surfaces a
 * pending candidate in the picker or prompt injection until it is accepted.
 *
 * @param {string} vaultRoot - The vault root (getOrionHome() or ctx.orionHome).
 * @returns {string} `{vaultRoot}/.orion/design-systems/.pending`
 */
export function pendingDesignSystemsDirFor(vaultRoot) {
  return join(userDesignSystemsDirFor(vaultRoot), '.pending');
}

/**
 * Returns the vault root path, or null if ORION_VAULT_ROOT is not set.
 * Use this for WRITE operations that must target the active vault.
 * Returns null (not fallback) when no vault is active — callers should
 * skip the operation gracefully.
 *
 * For READ operations and path comparisons, use getOrionHome() which
 * falls back to ~/Orion/ for backward compatibility.
 */
export function requireVaultRoot() {
  const vaultRoot = process.env.ORION_VAULT_ROOT;
  if (vaultRoot && vaultRoot.length > 0) {
    return vaultRoot;
  }
  return null;
}

/** Normalize a path for cross-platform comparison (all forward slashes) */
export function normalizePath(p) {
  return p.replace(/\\/g, '/');
}

/** Check if a path is within the active Orion root (separator-safe) */
export function isWithinOrion(filePath) {
  const normalizedFile = normalizePath(filePath);
  const normalizedBase = normalizePath(getOrionHome());
  if (normalizedFile.startsWith(normalizedBase + '/')) return true;

  // Also accept paths under the top-level ~/Orion/ (covers vault paths
  // when getOrionHome() returns the vault root under it).
  const topLevel = normalizePath(join(homedir(), 'Orion'));
  return normalizedFile.startsWith(topLevel + '/');
}

/**
 * Replace ~/Orion/ references with the active vault root display path.
 * No-op when vault mode is not active (getOrionHome() === ~/Orion/).
 * Used to rewrite system prompts, agent instructions, and reminders.
 */
export function replaceVaultPaths(text) {
  if (!text) return text;
  const currentRoot = getOrionHome();
  const legacyRoot = join(homedir(), 'Orion');
  if (currentRoot === legacyRoot) return text;  // Not in vault mode
  const vaultDisplay = currentRoot.replace(homedir(), '~');
  return text.replaceAll('~/Orion/', vaultDisplay + '/');
}
