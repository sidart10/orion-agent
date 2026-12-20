/**
 * Session Manager
 *
 * Maps bot conversations to Orion conversation IDs and durable runtime IDs.
 * The live map is ephemeral, so first access after a process restart recovers
 * durable Pi identity or the exact historical Claude identity before a query
 * is serialized. The bot_sessions Drizzle table is for UI display only.
 */

import { lstatSync, opendirSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

import { probePiSession } from '../engine/pi-session-manager.mjs';

const SAFE_ID = /^[a-zA-Z0-9_-]{1,200}$/;
const MAX_PROJECT_DIRECTORIES = 64;
const MAX_PROJECT_ENTRIES = 512;
const MAX_LEGACY_IDENTITIES = 64;

function isMissingPathError(error) {
  return error?.code === 'ENOENT' || error?.code === 'ENOTDIR';
}

function historicalBotError(code, message, cause = undefined) {
  const error = new Error(message, cause === undefined ? undefined : { cause });
  error.code = code;
  return error;
}

function closeHistoricalDirectory(directory, conversationId, label) {
  if (!directory) return;
  try {
    directory.closeSync();
  } catch (error) {
    throw historicalBotError(
      'BOT_LEGACY_HISTORY_IO',
      `Historical bot ${label} directory could not be closed for "${conversationId}"`,
      error,
    );
  }
}

/**
 * Recover the Claude SDK id from the exact per-conversation config directory
 * used by the historical bot runtime. This is identity discovery only: the
 * durable resolver still performs the bounded descriptor read and transcript
 * validation in the child query. Multiple distinct ids are not guessed.
 */
function discoverHistoricalLegacySessionId(appDataDir, conversationId) {
  if (!appDataDir) return null;
  if (!isAbsolute(appDataDir) || !SAFE_ID.test(conversationId)) {
    throw historicalBotError(
      'BOT_LEGACY_HISTORY_INVALID_INPUT',
      `Invalid historical bot session identity for "${conversationId}"`,
    );
  }

  const sessionRoot = join(resolve(appDataDir), 'sdk-sessions', conversationId);
  let sessionStat;
  try {
    sessionStat = lstatSync(sessionRoot);
  } catch (error) {
    if (isMissingPathError(error)) return null;
    throw historicalBotError(
      'BOT_LEGACY_HISTORY_IO',
      `Historical bot session is unreadable for "${conversationId}"`,
      error,
    );
  }
  if (sessionStat.isSymbolicLink() || !sessionStat.isDirectory()) {
    throw historicalBotError(
      'BOT_LEGACY_HISTORY_UNSAFE_PATH',
      `Historical bot session has an unsafe path for "${conversationId}"`,
    );
  }

  const projectsRoot = join(sessionRoot, 'projects');
  let projectsDirectory = null;
  try {
    const stat = lstatSync(projectsRoot);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw historicalBotError(
        'BOT_LEGACY_HISTORY_UNSAFE_PATH',
        `Historical bot projects path is unsafe for "${conversationId}"`,
      );
    }
    projectsDirectory = opendirSync(projectsRoot);
    const identities = new Set();
    let scannedProjects = 0;
    let scannedEntries = 0;
    while (true) {
      const projectDir = projectsDirectory.readSync();
      if (!projectDir) break;
      scannedProjects += 1;
      if (scannedProjects > MAX_PROJECT_DIRECTORIES) {
        throw historicalBotError(
          'BOT_LEGACY_HISTORY_LIMIT_EXCEEDED',
          `Historical bot session exceeds the project limit for "${conversationId}"`,
        );
      }
      if (projectDir.isSymbolicLink()) {
        throw historicalBotError(
          'BOT_LEGACY_HISTORY_UNSAFE_PATH',
          `Historical bot project path is unsafe for "${conversationId}"`,
        );
      }
      if (!projectDir.isDirectory()) continue;

      const projectRoot = join(projectsRoot, projectDir.name);
      let entriesDirectory = null;
      try {
        const projectStat = lstatSync(projectRoot);
        if (projectStat.isSymbolicLink() || !projectStat.isDirectory()) {
          throw historicalBotError(
            'BOT_LEGACY_HISTORY_UNSAFE_PATH',
            `Historical bot project path is unsafe for "${conversationId}"`,
          );
        }
        entriesDirectory = opendirSync(projectRoot);
        while (true) {
          const entry = entriesDirectory.readSync();
          if (!entry) break;
          scannedEntries += 1;
          if (scannedEntries > MAX_PROJECT_ENTRIES) {
            throw historicalBotError(
              'BOT_LEGACY_HISTORY_LIMIT_EXCEEDED',
              `Historical bot session exceeds the entry limit for "${conversationId}"`,
            );
          }
          if (!entry.name.endsWith('.jsonl')) continue;
          if (entry.isSymbolicLink() || !entry.isFile()) {
            throw historicalBotError(
              'BOT_LEGACY_HISTORY_UNSAFE_PATH',
              `Historical bot transcript path is unsafe for "${conversationId}"`,
            );
          }
          const identity = entry.name.slice(0, -'.jsonl'.length);
          if (!SAFE_ID.test(identity)) {
            throw historicalBotError(
              'BOT_LEGACY_HISTORY_INVALID_INPUT',
              `Historical bot transcript identity is invalid for "${conversationId}"`,
            );
          }
          identities.add(identity);
          if (identities.size > MAX_LEGACY_IDENTITIES) {
            throw historicalBotError(
              'BOT_LEGACY_HISTORY_LIMIT_EXCEEDED',
              `Historical bot session exceeds the identity limit for "${conversationId}"`,
            );
          }
        }
      } catch (error) {
        if (error?.code?.startsWith?.('BOT_LEGACY_HISTORY_')) throw error;
        throw historicalBotError(
          'BOT_LEGACY_HISTORY_IO',
          `Historical bot project is unreadable for "${conversationId}"`,
          error,
        );
      } finally {
        closeHistoricalDirectory(entriesDirectory, conversationId, 'project');
      }
    }

    if (identities.size === 0) {
      throw historicalBotError(
        'BOT_LEGACY_HISTORY_UNAVAILABLE',
        `Historical bot session is unavailable for "${conversationId}"`,
      );
    }
    if (identities.size !== 1) {
      throw historicalBotError(
        'BOT_LEGACY_HISTORY_AMBIGUOUS',
        `Ambiguous historical bot session for "${conversationId}"`,
      );
    }
    return identities.values().next().value;
  } catch (error) {
    if (error?.code?.startsWith?.('BOT_LEGACY_HISTORY_')) throw error;
    throw historicalBotError(
      'BOT_LEGACY_HISTORY_UNAVAILABLE',
      `Historical bot session is unavailable for "${conversationId}"`,
      error,
    );
  } finally {
    closeHistoricalDirectory(projectsDirectory, conversationId, 'projects');
  }
}

/**
 * @typedef {Object} BotSession
 * @property {string} conversationId - Orion conversation ID
 * @property {string|null} runtimeSessionId - runtime session ID from the
 *   complete event (for multi-turn). Spec 6 (B7) renamed it from
 *   sdkSessionId; Spec 7 (B4/M7) removed the read-through compat alias.
 *   The serialized wire surface (`sessionId` query option) and the
 *   bot_sessions display rows keep their names (blast-radius bound M7).
 * @property {'pi'|'legacy'} runtimeKind - current process runtime provenance
 * @property {string|null} legacySdkSessionId - exact historical Claude SDK id
 * @property {number} messageCount - Messages in this session
 * @property {number} lastMessageAt - Last message timestamp (ms)
 * @property {number} createdAt - Session creation timestamp (ms)
 */

// Spec 7 (B4/M7): the Spec-6 read-through `sdkSessionId` compat alias and
// the deprecated `updateSdkSessionId` delegate are REMOVED with the
// persistence migration — `runtimeSessionId` is the single in-memory name.
// The serialized wire field (`sessionId` query option) and the
// `bot_sessions.sdk_session_id` display column are deliberately unchanged.

export class SessionManager {
  constructor({
    appDataDir = process.env.ORION_APP_DATA_DIR ?? null,
    getPairingFn = null,
    probePiSessionFn = appDataDir ? probePiSession : null,
  } = {}) {
    /** @type {Map<string, BotSession>} compositeKey -> session */
    this._sessions = new Map();
    this._appDataDir = appDataDir;
    this._getPairing = typeof getPairingFn === 'function' ? getPairingFn : null;
    this._probePiSession = probePiSessionFn;
  }

  /**
   * Build composite key from platform, chatId, userId.
   * @param {string} platform
   * @param {string} chatId
   * @param {string} userId
   * @returns {string}
   */
  _key(platform, chatId, userId) {
    return `${platform}:${chatId}:${userId}`;
  }

  /**
   * Get or create a session for the given bot conversation.
   * @param {string} platform - 'telegram' | 'discord'
   * @param {string} chatId - Platform chat/channel ID
   * @param {string} userId - Platform user ID
   * @returns {BotSession}
   */
  getOrCreate(platform, chatId, userId) {
    const key = this._key(platform, chatId, userId);
    let session = this._sessions.get(key);

    if (!session) {
      const now = Date.now();
      const conversationId = `bot_${platform}_${chatId}_${userId}`;
      const piProbe = this._probePiSession
        ? this._probePiSession({ conversationId })
        : { valid: false, runtimeSessionId: null };
      if (piProbe?.valid && !SAFE_ID.test(piProbe.runtimeSessionId ?? '')) {
        throw historicalBotError(
          'BOT_PI_SESSION_INVALID',
          `Persisted Pi bot session has an invalid identity for "${conversationId}"`,
        );
      }
      const pairing = piProbe?.valid
        ? null
        : (this._getPairing?.(platform, userId) ?? null);
      const isExplicitlyPiEra = pairing?.runtimeEpoch === 'pi';
      const legacySdkSessionId = piProbe?.valid || isExplicitlyPiEra
        ? null
        : discoverHistoricalLegacySessionId(this._appDataDir, conversationId);
      if (!piProbe?.valid && !legacySdkSessionId && !isExplicitlyPiEra) {
        throw historicalBotError(
          'BOT_LEGACY_HISTORY_UNAVAILABLE',
          `Historical bot session is unavailable for "${conversationId}"`,
        );
      }
      session = ({
        conversationId,
        runtimeSessionId: piProbe?.valid ? piProbe.runtimeSessionId : null,
        runtimeKind: legacySdkSessionId ? 'legacy' : 'pi',
        legacySdkSessionId,
        messageCount: 0,
        lastMessageAt: now,
        createdAt: now,
      });
      this._sessions.set(key, session);
    }

    session.messageCount++;
    session.lastMessageAt = Date.now();
    return session;
  }

  /**
   * Store the runtime session ID returned in the complete event.
   * Enables multi-turn by passing this ID back on subsequent queries.
   * @param {string} platform
   * @param {string} chatId
   * @param {string} userId
   * @param {string} sessionId - runtime session ID from complete event
   */
  updateRuntimeSessionId(platform, chatId, userId, sessionId) {
    const key = this._key(platform, chatId, userId);
    const session = this._sessions.get(key);
    if (session) {
      session.runtimeSessionId = sessionId;
    }
  }

  /**
   * Reset a session (e.g., /new command). Creates a new conversationId
   * with a timestamp suffix so the SDK treats it as a fresh conversation.
   * @param {string} platform
   * @param {string} chatId
   * @param {string} userId
   * @returns {BotSession}
   */
  reset(platform, chatId, userId) {
    const key = this._key(platform, chatId, userId);
    const now = Date.now();
    const session = ({
      conversationId: `bot_${platform}_${chatId}_${userId}_${now}`,
      runtimeSessionId: null,
      runtimeKind: 'pi',
      legacySdkSessionId: null,
      messageCount: 0,
      lastMessageAt: now,
      createdAt: now,
    });
    this._sessions.set(key, session);
    return session;
  }

  /**
   * List recent sessions for a user, sorted by lastMessageAt descending.
   * @param {string} platform
   * @param {string} userId
   * @param {number} [limit=5]
   * @returns {BotSession[]}
   */
  listRecent(platform, userId, limit = 5) {
    const prefix = `${platform}:`;
    const suffix = `:${userId}`;
    const results = [];

    for (const [key, session] of this._sessions) {
      if (key.startsWith(prefix) && key.endsWith(suffix)) {
        results.push(session);
      }
    }

    return results
      .sort((a, b) => b.lastMessageAt - a.lastMessageAt)
      .slice(0, limit);
  }
}
