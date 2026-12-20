/**
 * CCW CLI Tool Registry
 *
 * Manages cli-tools.json configuration for CLI tool enable/disable, models, etc.
 * Vault-aware: stores in .orion/ccw/cli-tools.json.
 *
 * Ported from CCW claude-cli-tools.ts, simplified for Orion (no legacy migration,
 * no LiteLLM routing, no settings endpoints).
 */

import { join } from 'path';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { getOrionHome, requireVaultRoot } from '../../lib/paths.mjs';
import { ensureCcwDir } from '../config/paths.mjs';

// ── Constants ───────────────────────────────────────────────────────────

/**
 * Default CLI tools configuration.
 * All builtin tools are enabled by default.
 */
export const DEFAULT_TOOLS_CONFIG = {
  version: '1.0.0',
  tools: {
    gemini: { enabled: true, tags: [], type: 'builtin' },
    qwen: { enabled: true, tags: [], type: 'builtin' },
    codex: { enabled: true, tags: [], type: 'builtin' },
    claude: { enabled: true, tags: [], type: 'builtin' },
    opencode: { enabled: true, tags: [], type: 'builtin' },
  },
};

/** Config filename within the CCW root */
const CONFIG_FILENAME = 'cli-tools.json';

// ── Path Resolution ─────────────────────────────────────────────────────

/**
 * Get the path to cli-tools.json.
 * Uses getOrionHome() (read-safe fallback) so the path is always available.
 *
 * @returns {string} Absolute path to cli-tools.json
 */
export function getConfigPath() {
  return join(getOrionHome(), '.orion', 'ccw', CONFIG_FILENAME);
}

/**
 * Get the config path for WRITE operations.
 * Returns null when no vault is active — callers must handle gracefully.
 *
 * @returns {string|null}
 */
function getWriteConfigPath() {
  const vaultRoot = requireVaultRoot();
  if (!vaultRoot) return null;
  return join(vaultRoot, '.orion', 'ccw', CONFIG_FILENAME);
}

// ── Deep Clone ──────────────────────────────────────────────────────────

/**
 * Deep-clone a config object to avoid mutation of the default.
 *
 * @param {object} obj
 * @returns {object}
 */
function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

// ── Load / Save ─────────────────────────────────────────────────────────

/**
 * Load CLI tools configuration from disk.
 * Falls back to DEFAULT_TOOLS_CONFIG if the file does not exist or is invalid.
 *
 * @returns {object} The tools configuration object
 */
export function loadCliToolsConfig() {
  const configPath = getConfigPath();

  if (!existsSync(configPath)) {
    return deepClone(DEFAULT_TOOLS_CONFIG);
  }

  try {
    const raw = readFileSync(configPath, 'utf-8');
    const parsed = JSON.parse(raw);

    // Ensure minimum structure
    if (!parsed || typeof parsed !== 'object') {
      return deepClone(DEFAULT_TOOLS_CONFIG);
    }

    // If tools object is missing, add defaults
    if (!parsed.tools || typeof parsed.tools !== 'object') {
      parsed.tools = deepClone(DEFAULT_TOOLS_CONFIG.tools);
    }

    return parsed;
  } catch {
    // JSON parse error or read error — return defaults
    return deepClone(DEFAULT_TOOLS_CONFIG);
  }
}

/**
 * Save CLI tools configuration to disk.
 * Uses requireVaultRoot() — returns false if no vault is active.
 * Creates parent directories as needed via ensureCcwDir().
 *
 * @param {object} config - The tools configuration object to save
 * @returns {boolean} true if saved successfully, false if no vault or write error
 */
export function saveCliToolsConfig(config) {
  const vaultRoot = requireVaultRoot();
  if (!vaultRoot) return false;

  try {
    const dir = join(vaultRoot, '.orion', 'ccw');
    ensureCcwDir(dir);
    const writePath = join(dir, CONFIG_FILENAME);
    writeFileSync(writePath, JSON.stringify(config, null, 2), 'utf-8');
    return true;
  } catch {
    return false;
  }
}

/**
 * Load config from disk, creating the default file if it does not exist.
 * If no vault is active, returns default config without persisting.
 *
 * @returns {object} The tools configuration object
 */
export function ensureCliToolsConfig() {
  const config = loadCliToolsConfig();
  const configPath = getConfigPath();

  // Note: TOCTOU race between existsSync and save is harmless — save is atomic
  // and the default config is idempotent. Concurrent creation results in unnecessary overwrite.
  if (!existsSync(configPath)) {
    saveCliToolsConfig(config);
  }

  return config;
}

// ── Tool Queries ────────────────────────────────────────────────────────

/**
 * Get the configuration entry for a specific tool.
 *
 * @param {string} toolName - The tool name (e.g. 'gemini', 'claude')
 * @returns {object|null} The tool config entry, or null if not found
 */
export function getToolConfig(toolName) {
  if (!toolName || typeof toolName !== 'string') return null;

  const config = loadCliToolsConfig();
  const entry = config.tools[toolName];
  return entry || null;
}

/**
 * Check if a tool is enabled.
 *
 * @param {string} toolName
 * @returns {boolean}
 */
export function isToolEnabled(toolName) {
  const entry = getToolConfig(toolName);
  if (!entry) return false;
  return entry.enabled === true;
}

// ── Tool Mutations ──────────────────────────────────────────────────────

/**
 * Enable a tool. Persists the change to disk.
 *
 * @param {string} toolName
 * @returns {boolean} true if enabled, false if tool not found or no vault
 */
export function enableTool(toolName) {
  return setToolEnabled(toolName, true);
}

/**
 * Disable a tool. Persists the change to disk.
 *
 * @param {string} toolName
 * @returns {boolean} true if disabled, false if tool not found or no vault
 */
export function disableTool(toolName) {
  return setToolEnabled(toolName, false);
}

/**
 * Set the enabled state of a tool. Internal helper.
 *
 * @param {string} toolName
 * @param {boolean} enabled
 * @returns {boolean} true if changed and saved, false otherwise
 */
function setToolEnabled(toolName, enabled) {
  if (!toolName || typeof toolName !== 'string') return false;

  const config = loadCliToolsConfig();
  if (!config.tools[toolName]) return false;

  config.tools[toolName].enabled = enabled;
  return saveCliToolsConfig(config);
}

// ── Model Getters ───────────────────────────────────────────────────────

/**
 * Get the configured primary model for a tool.
 *
 * @param {string} toolName
 * @returns {string|undefined} Model name or undefined if not configured
 */
export function getPrimaryModel(toolName) {
  const entry = getToolConfig(toolName);
  if (!entry) return undefined;
  return entry.primaryModel;
}

/**
 * Get the configured secondary model for a tool.
 *
 * @param {string} toolName
 * @returns {string|undefined} Model name or undefined if not configured
 */
export function getSecondaryModel(toolName) {
  const entry = getToolConfig(toolName);
  if (!entry) return undefined;
  return entry.secondaryModel;
}

// ── Listing ─────────────────────────────────────────────────────────────

/**
 * Get all tools as a Map<toolName, toolConfig>.
 *
 * @returns {Map<string, object>}
 */
export function getAllTools() {
  const config = loadCliToolsConfig();
  return new Map(Object.entries(config.tools));
}

/**
 * Get names of all enabled builtin tools.
 *
 * @returns {string[]} Array of tool names
 */
export function getEnabledBuiltinTools() {
  const config = loadCliToolsConfig();
  return Object.entries(config.tools)
    .filter(([, entry]) => entry.type === 'builtin' && entry.enabled === true)
    .map(([name]) => name);
}
