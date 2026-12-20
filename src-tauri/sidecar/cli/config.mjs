/**
 * CLI Config Reader
 *
 * Reads runtime configuration from a JSON file written by handler.mjs at query start.
 * The file path is passed via ORION_CLI_CONFIG env var (survives the env isolation hook).
 *
 * Config contains: dbPath, vaultRoot, firebaseUid, appDataDir, toolsDir, sidecarDir
 * Credentials (proxyUrl, deviceId) are intentionally excluded.
 */

import { readFileSync } from 'fs';

let _cached = null;

/**
 * Get the CLI runtime config. Caches after first read.
 * @returns {{ dbPath: string, vaultRoot: string, firebaseUid: string, appDataDir: string, toolsDir: string, sidecarDir: string }}
 */
export function getConfig() {
  if (_cached) return _cached;
  const configPath = process.env.ORION_CLI_CONFIG;
  if (!configPath) {
    throw new Error('ORION_CLI_CONFIG not set — the orion CLI must run inside an Orion session');
  }
  try {
    _cached = JSON.parse(readFileSync(configPath, 'utf-8'));
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new Error(`CLI config file not found: ${configPath}`);
    }
    throw new Error(`Failed to read CLI config: ${err.message}`);
  }
  return _cached;
}

/**
 * Reset cached config (for testing).
 */
export function resetConfig() {
  _cached = null;
}
