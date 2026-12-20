/**
 * Token Store
 *
 * Reads bot platform tokens from the vault's .orion directory.
 * Rust owns every durable mutation and atomically publishes this file before
 * a replacement bot host is activated.
 * Tokens are stored in a JSON file at {vaultRoot}/.orion/bot-tokens.json.
 *
 * Shape: { telegram?: { token: string, enabled: boolean }, discord?: { token: string, enabled: boolean } }
 */

import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { requireVaultRoot } from '../lib/paths.mjs';

/**
 * @typedef {Object} PlatformConfig
 * @property {string} token - Bot token
 * @property {boolean} enabled - Whether this platform is active
 */

/**
 * @typedef {Object} BotTokens
 * @property {PlatformConfig} [telegram]
 * @property {PlatformConfig} [discord]
 */

export class TokenStore {
  constructor() {
    this._cachePath = null;
  }

  /**
   * Get the path to the bot tokens file, or null if no vault is active.
   * @returns {string|null}
   */
  _getPath() {
    const vaultRoot = requireVaultRoot();
    if (!vaultRoot) return null;
    return join(vaultRoot, '.orion', 'bot-tokens.json');
  }

  /**
   * Read all bot tokens from disk.
   * @returns {BotTokens}
   */
  read() {
    const filePath = this._getPath();
    if (!filePath || !existsSync(filePath)) return {};

    try {
      const raw = readFileSync(filePath, 'utf-8');
      return JSON.parse(raw);
    } catch {
      return {};
    }
  }

  /**
   * Check if a platform has a configured token.
   * @param {string} platform
   * @returns {boolean}
   */
  hasToken(platform) {
    const data = this.read();
    return !!(data[platform]?.token);
  }
}
