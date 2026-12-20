/**
 * CCW Session State Service
 *
 * Centralized session state persistence for CCW hooks and services.
 * Stores session state in the vault at .orion/ccw/projects/{id}/session-state/.
 *
 * Ported from CCW: ccw/src/core/services/session-state-service.ts
 * Adapted for Orion Agent vault-aware storage.
 */

import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'fs';
import { join, dirname } from 'path';
import { getCcwProjectPaths, getCcwProjectPathsForRead, ensureCcwDir } from '../config/paths.mjs';

// ── Session ID Validation ────────────────────────────────────────────────

/**
 * Validate that a session ID is safe to use in file paths.
 * Prevents path traversal attacks (e.g., "../../../etc").
 *
 * @param {string} sessionId
 * @returns {boolean}
 */
export function validateSessionId(sessionId) {
  if (!sessionId || typeof sessionId !== 'string') {
    return false;
  }
  // Allow alphanumeric, hyphens, and underscores only.
  // Must be 1-256 characters. Must not start with a dot or hyphen.
  const SAFE_SESSION_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,255}$/;
  return SAFE_SESSION_ID_PATTERN.test(sessionId);
}

// ── Path Resolution ──────────────────────────────────────────────────────

/**
 * Get the path to a session state file (for WRITE).
 * Returns null when no vault is active.
 *
 * @param {string} sessionId
 * @param {string} projectPath - Absolute path to the user's project
 * @returns {string|null}
 */
export function getSessionStatePath(sessionId, projectPath) {
  if (!validateSessionId(sessionId)) {
    return null;
  }
  const paths = getCcwProjectPaths(projectPath);
  if (!paths) return null;
  return join(paths.sessionState, `session-${sessionId}.json`);
}

/**
 * Get the path to a session state file (for READ, with fallback).
 *
 * @param {string} sessionId
 * @param {string} projectPath
 * @returns {string|null}
 */
export function getSessionStatePathForRead(sessionId, projectPath) {
  if (!validateSessionId(sessionId)) {
    return null;
  }
  const paths = getCcwProjectPathsForRead(projectPath);
  return join(paths.sessionState, `session-${sessionId}.json`);
}

// ── CRUD Operations ──────────────────────────────────────────────────────

/**
 * Load session state from file.
 *
 * @param {string} sessionId
 * @param {string} projectPath
 * @returns {object|null} SessionState or null
 */
export function loadSessionState(sessionId, projectPath) {
  if (!validateSessionId(sessionId)) {
    return null;
  }

  try {
    const stateFile = getSessionStatePathForRead(sessionId, projectPath);
    if (!stateFile || !existsSync(stateFile)) {
      return null;
    }

    const content = readFileSync(stateFile, 'utf-8');
    const parsed = JSON.parse(content);

    // Validate required fields
    if (typeof parsed.firstLoad !== 'string' || typeof parsed.loadCount !== 'number') {
      return null;
    }

    return parsed;
  } catch {
    return null;
  }
}

/**
 * Save session state to file.
 *
 * @param {string} sessionId
 * @param {object} state - { firstLoad: string, loadCount: number, lastPrompt?: string, activeMode?: string }
 * @param {string} projectPath
 * @returns {boolean} true if saved successfully
 */
export function saveSessionState(sessionId, state, projectPath) {
  if (!validateSessionId(sessionId)) {
    return false;
  }

  const stateFile = getSessionStatePath(sessionId, projectPath);
  if (!stateFile) {
    return false; // No vault active
  }

  try {
    ensureCcwDir(dirname(stateFile));
    writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf-8');
    return true;
  } catch {
    return false;
  }
}

/**
 * Delete session state file.
 *
 * @param {string} sessionId
 * @param {string} projectPath
 * @returns {boolean} true if deleted, false if not found or error
 */
export function deleteSessionState(sessionId, projectPath) {
  if (!validateSessionId(sessionId)) {
    return false;
  }

  try {
    // Try write path first (canonical location)
    const writePath = getSessionStatePath(sessionId, projectPath);
    if (writePath && existsSync(writePath)) {
      unlinkSync(writePath);
      return true;
    }

    // Also check read path (fallback location)
    const readPath = getSessionStatePathForRead(sessionId, projectPath);
    if (readPath && existsSync(readPath)) {
      unlinkSync(readPath);
      return true;
    }

    return false;
  } catch {
    return false;
  }
}

/**
 * Update session state by merging with existing state.
 *
 * @param {string} sessionId
 * @param {object} updates - Partial session state to merge
 * @param {string} projectPath
 * @returns {object|null} The updated state, or null if write failed
 */
export function updateSessionState(sessionId, updates, projectPath) {
  const existing = loadSessionState(sessionId, projectPath);

  const newState = existing
    ? { ...existing, ...updates }
    : {
        firstLoad: new Date().toISOString(),
        loadCount: 1,
        ...updates,
      };

  const saved = saveSessionState(sessionId, newState, projectPath);
  return saved ? newState : null;
}

/**
 * Increment the load count for a session.
 *
 * @param {string} sessionId
 * @param {string} projectPath
 * @param {string} [prompt] - Optional prompt to record
 * @returns {{ isFirstPrompt: boolean, state: object }|null}
 */
export function incrementSessionLoad(sessionId, projectPath, prompt) {
  const existing = loadSessionState(sessionId, projectPath);
  const isFirstPrompt = !existing;

  const state = isFirstPrompt
    ? {
        firstLoad: new Date().toISOString(),
        loadCount: 1,
        lastPrompt: prompt,
      }
    : {
        ...existing,
        loadCount: existing.loadCount + 1,
        ...(prompt !== undefined && { lastPrompt: prompt }),
      };

  const saved = saveSessionState(sessionId, state, projectPath);
  if (!saved) return null;

  return { isFirstPrompt, state };
}
