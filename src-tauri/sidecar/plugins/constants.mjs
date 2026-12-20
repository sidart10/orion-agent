/**
 * Plugin System Constants
 *
 * Shared configuration values for the Orion plugin system.
 * Defines paths, file names, and reserved identifiers.
 */

import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { getOrionHome } from '../lib/paths.mjs';

/** Root directory for installed plugins: ~/Orion/.orion/plugins/ */
export const ORION_PLUGINS_DIR = join(getOrionHome(), '.orion', 'plugins');

/** Path to the installed plugins registry JSON file */
export const INSTALLED_PLUGINS_FILE = join(ORION_PLUGINS_DIR, 'installed_plugins.json');

/** Directory name inside a plugin that contains the manifest (e.g., .claude-plugin/) */
export const PLUGIN_MANIFEST_DIR = '.claude-plugin';

/** Manifest filename inside PLUGIN_MANIFEST_DIR */
export const PLUGIN_MANIFEST_FILE = 'plugin.json';

/** Connectors documentation file at plugin root */
export const PLUGIN_CONNECTORS_FILE = 'CONNECTORS.md';

/**
 * Reserved MCP server names that plugins cannot use.
 * Includes both Orion's built-in MCP servers AND externally-trusted servers.
 * A plugin using any of these names would either:
 * - Collide with a built-in server (functionality breakage)
 * - Shadow a trusted server (security bypass via BAKED_IN_TRUSTED_SERVERS)
 */
export const RESERVED_MCP_SERVERS = new Set([
  // Built-in MCP servers (created by trackingCreateServer in handler.mjs)
  'services',
  'canvas',
  'orion',
  // Legacy schedule/workbench servers REMOVED in Phase 6 (migrated to CLI).
  // Externally-trusted servers (from .mcp.json, auto-approved by BAKED_IN_TRUSTED_SERVERS)
  // A plugin shadowing these would get all its tools auto-approved.
  'shadcn',
  'docs',
  'claude-code-docs',
]);

/** Reserved slash command names that plugins cannot shadow */
export const RESERVED_COMMANDS = new Set([
  'help', 'clear', 'status', 'compact', 'cost', 'doctor', 'login', 'logout',
  'init', 'config', 'memory', 'review', 'bug', 'terminal-setup',
]);

/** Directory for cloned marketplace repos */
export const MARKETPLACES_DIR = join(getOrionHome(), '.orion', 'plugins', 'marketplaces');

/** Directory for versioned installed copies */
export const PLUGIN_CACHE_DIR = join(getOrionHome(), '.orion', 'plugins', 'cache');

/** Directory for per-plugin SHA256 integrity manifests */
export const INSTALL_MANIFESTS_DIR = join(getOrionHome(), '.orion', 'plugins', '.install-manifests');

/** Path to known marketplaces registry */
export const KNOWN_MARKETPLACES_FILE = join(
  dirname(fileURLToPath(import.meta.url)),
  'known_marketplaces.json'
);
