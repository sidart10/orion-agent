/**
 * Pairing Manager
 *
 * Generates and validates 6-character pairing codes for linking
 * bot platform users to the Orion desktop app. Codes expire after 5 minutes.
 *
 * Flow: User sends /pair to bot → bot generates code → user enters code in Settings UI
 *       → Rust sends confirmPairing → PairingManager moves user to allowlist
 */

import { randomBytes } from 'crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { requireVaultRoot } from '../lib/paths.mjs';

// Unambiguous character set (no 0/O, 1/I/l)
const CHARSET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;
const CODE_EXPIRY_MS = 5 * 60 * 1000; // 5 minutes
const PAIRINGS_FILENAME = 'bot-pairings.json';

/**
 * @typedef {Object} PendingPairing
 * @property {string} code
 * @property {string} platform
 * @property {string} platformUserId
 * @property {string} platformUsername
 * @property {string} platformChatId
 * @property {number} expiresAt
 */

/**
 * @typedef {Object} ActivePairing
 * @property {string} id
 * @property {string} platform
 * @property {string} platformUserId
 * @property {string} platformUsername
 * @property {string} platformChatId
 * @property {number} confirmedAt
 * @property {'pi'} [runtimeEpoch] - Present only for pairings confirmed after
 *   the Pi-only bot runtime shipped. Missing means legacy history is possible.
 */

let _idCounter = 0;

export class PairingManager {
  constructor() {
    /** @type {Map<string, PendingPairing>} code -> pending pairing */
    this._pending = new Map();
    /** @type {Map<string, ActivePairing>} compositeKey -> active pairing */
    this._allowed = new Map();
    // Restore persisted pairings from disk
    this._loadFromDisk();
  }

  /**
   * Generate a 6-character pairing code for a platform user.
   * @param {string} platform
   * @param {string} platformUserId
   * @param {string} platformUsername
   * @param {string} platformChatId
   * @returns {string} The pairing code
   */
  generateCode(platform, platformUserId, platformUsername, platformChatId) {
    this._cleanExpired();

    const code = this._randomCode();
    this._pending.set(code, {
      code,
      platform,
      platformUserId,
      platformUsername: platformUsername || null,
      platformChatId,
      expiresAt: Date.now() + CODE_EXPIRY_MS,
    });

    return code;
  }

  /**
   * Confirm a pairing code. Moves the user to the allowlist.
   * @param {string} code - The 6-character code entered in Settings UI
   * @returns {ActivePairing|null} The pairing info, or null if invalid/expired
   */
  confirmCode(code) {
    this._cleanExpired();

    const upper = (code || '').toUpperCase().trim();
    const pending = this._pending.get(upper);
    if (!pending) return null;

    // Remove from pending
    this._pending.delete(upper);

    // Create active pairing
    const id = `bpair_${Date.now()}_${++_idCounter}`;
    const pairing = {
      id,
      platform: pending.platform,
      platformUserId: pending.platformUserId,
      platformUsername: pending.platformUsername,
      platformChatId: pending.platformChatId,
      confirmedAt: Date.now(),
      runtimeEpoch: 'pi',
    };

    const key = `${pending.platform}:${pending.platformUserId}`;
    this._allowed.set(key, pairing);
    this._saveToDisk();

    return pairing;
  }

  /**
   * Check if a platform user is in the allowlist.
   * @param {string} platform
   * @param {string} platformUserId
   * @returns {boolean}
   */
  isAllowed(platform, platformUserId) {
    return this._allowed.has(`${platform}:${platformUserId}`);
  }

  /**
   * Return the exact persisted pairing record for runtime provenance checks.
   * Old records are returned unchanged: absence of runtimeEpoch is meaningful
   * and must never be upgraded merely because the file was loaded or saved.
   * @param {string} platform
   * @param {string} platformUserId
   * @returns {ActivePairing|null}
   */
  getPairing(platform, platformUserId) {
    return this._allowed.get(`${platform}:${platformUserId}`) ?? null;
  }

  /**
   * Revoke a pairing by its ID.
   * @param {string} pairingId
   * @returns {boolean} True if a pairing was found and revoked
   */
  revoke(pairingId) {
    for (const [key, pairing] of this._allowed) {
      if (pairing.id === pairingId) {
        this._allowed.delete(key);
        this._saveToDisk();
        return true;
      }
    }
    return false;
  }

  /**
   * Get all active pairings.
   * @returns {ActivePairing[]}
   */
  getAllPairings() {
    return Array.from(this._allowed.values());
  }

  /**
   * Remove expired pending codes.
   */
  _cleanExpired() {
    const now = Date.now();
    for (const [code, pending] of this._pending) {
      if (pending.expiresAt < now) {
        this._pending.delete(code);
      }
    }
  }

  /**
   * Get the path to the pairings file, or null if no vault.
   * @returns {string|null}
   */
  _getPath() {
    const vaultRoot = requireVaultRoot();
    if (!vaultRoot) return null;
    return join(vaultRoot, '.orion', PAIRINGS_FILENAME);
  }

  /**
   * Load persisted active pairings from disk.
   */
  _loadFromDisk() {
    const filePath = this._getPath();
    if (!filePath || !existsSync(filePath)) return;

    try {
      const raw = readFileSync(filePath, 'utf-8');
      const entries = JSON.parse(raw);
      if (Array.isArray(entries)) {
        for (const pairing of entries) {
          if (pairing.platform && pairing.platformUserId && pairing.id) {
            const key = `${pairing.platform}:${pairing.platformUserId}`;
            this._allowed.set(key, pairing);
          }
        }
      }
    } catch {
      // Corrupted file — start fresh
    }
  }

  /**
   * Save active pairings to disk.
   */
  _saveToDisk() {
    const filePath = this._getPath();
    if (!filePath) return;

    const dir = dirname(filePath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }

    const entries = Array.from(this._allowed.values());
    writeFileSync(filePath, JSON.stringify(entries, null, 2), 'utf-8');
  }

  /**
   * Generate a random code from the unambiguous charset.
   * @returns {string}
   */
  _randomCode() {
    const bytes = randomBytes(CODE_LENGTH);
    let code = '';
    for (let i = 0; i < CODE_LENGTH; i++) {
      code += CHARSET[bytes[i] % CHARSET.length];
    }
    // Ensure uniqueness (extremely unlikely collision but worth checking)
    if (this._pending.has(code)) {
      return this._randomCode();
    }
    return code;
  }
}
