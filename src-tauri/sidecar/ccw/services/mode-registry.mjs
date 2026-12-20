/**
 * CCW Mode Registry Service
 *
 * Centralized mode state management for CCW execution modes.
 * Stores mode state in vault at .orion/ccw/projects/{id}/modes/.
 *
 * Features:
 *   - Mode activation/deactivation tracking
 *   - Exclusive mode conflict detection
 *   - Stale marker cleanup (1 hour threshold)
 *   - File-based state persistence
 *
 * Ported from CCW: ccw/src/core/services/mode-registry-service.ts
 * Adapted for Orion Agent vault-aware storage.
 */

import {
  existsSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
  readdirSync,
  statSync,
  rmSync,
} from 'fs';
import { join, dirname } from 'path';
import {
  getCcwProjectPaths,
  getCcwProjectPathsForRead,
  ensureCcwDir,
} from '../config/paths.mjs';

// ── Constants ────────────────────────────────────────────────────────────

/** Stale marker threshold (1 hour in ms) */
export const STALE_MARKER_THRESHOLD = 60 * 60 * 1000;

/** Modes that are mutually exclusive (cannot run concurrently) */
export const EXCLUSIVE_MODES = ['autopilot', 'swarm', 'pipeline'];

/**
 * Mode configuration registry.
 * Maps each mode to its state file and detection config.
 */
export const MODE_CONFIGS = {
  autopilot: {
    name: 'Autopilot',
    stateFile: 'autopilot-state.json',
    activeProperty: 'active',
    exclusive: true,
    description: 'Autonomous execution mode for multi-step tasks',
  },
  ralph: {
    name: 'Ralph',
    stateFile: 'ralph-state.json',
    activeProperty: 'active',
    exclusive: false,
    description: 'Research and Analysis Learning Pattern Handler',
  },
  ultrawork: {
    name: 'Ultrawork',
    stateFile: 'ultrawork-state.json',
    activeProperty: 'active',
    exclusive: false,
    description: 'Ultra-focused work mode for deep tasks',
  },
  swarm: {
    name: 'Swarm',
    stateFile: 'swarm-state.json',
    activeProperty: 'active',
    exclusive: true,
    description: 'Multi-agent swarm execution mode',
  },
  pipeline: {
    name: 'Pipeline',
    stateFile: 'pipeline-state.json',
    activeProperty: 'active',
    exclusive: true,
    description: 'Pipeline execution mode for sequential tasks',
  },
  team: {
    name: 'Team',
    stateFile: 'team-state.json',
    activeProperty: 'active',
    exclusive: false,
    description: 'Team collaboration mode',
  },
  ultraqa: {
    name: 'UltraQA',
    stateFile: 'ultraqa-state.json',
    activeProperty: 'active',
    exclusive: false,
    description: 'Ultra-focused QA mode',
  },
};

// ── Factory ──────────────────────────────────────────────────────────────

/**
 * Create a mode registry service for a project.
 *
 * @param {object} opts
 * @param {string} opts.projectPath - Absolute path to the user's project
 * @param {Function} [opts.log] - Logging function
 * @returns {object} Mode registry API
 */
export function createModeRegistry({ projectPath, log }) {

  // ── Internal: path resolution ────────────────────────────────────────

  /** Get modes dir (write path). Returns null if no vault. */
  function _getModesDir() {
    const paths = getCcwProjectPaths(projectPath);
    if (!paths) return null;
    return join(paths.root, 'modes');
  }

  /** Get modes dir (read path, always returns). */
  function _getModesDirForRead() {
    const paths = getCcwProjectPathsForRead(projectPath);
    return join(paths.root, 'modes');
  }

  /** Get session-scoped state file path. */
  function _getSessionStatePath(mode, sessionId) {
    const modesDir = _getModesDirForRead();
    const config = MODE_CONFIGS[mode];
    if (!config) return null;
    return join(modesDir, 'sessions', sessionId, config.stateFile);
  }

  /** Get legacy shared state file path. */
  function _getSharedStatePath(mode) {
    const modesDir = _getModesDirForRead();
    const config = MODE_CONFIGS[mode];
    if (!config) return null;
    return join(modesDir, config.stateFile);
  }

  /** Validate session ID format. */
  function _isValidSessionId(sessionId) {
    if (!sessionId || typeof sessionId !== 'string') return false;
    return /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,255}$/.test(sessionId);
  }

  /** Check if a JSON state file indicates the mode is active. */
  function _isJsonModeActive(stateFile, config, sessionId) {
    if (!existsSync(stateFile)) return false;

    try {
      const content = readFileSync(stateFile, 'utf-8');
      const state = JSON.parse(content);

      // Validate session identity if sessionId provided
      if (sessionId && state.session_id && state.session_id !== sessionId) {
        return false;
      }

      if (config.activeProperty) {
        return state[config.activeProperty] === true;
      }

      return true;
    } catch {
      return false;
    }
  }

  /** List all session IDs that have mode state files. */
  function _listSessionIds() {
    const modesDir = _getModesDirForRead();
    const sessionsDir = join(modesDir, 'sessions');
    if (!existsSync(sessionsDir)) return [];

    try {
      return readdirSync(sessionsDir, { withFileTypes: true })
        .filter(d => d.isDirectory())
        .map(d => d.name)
        .filter(name => _isValidSessionId(name));
    } catch {
      return [];
    }
  }

  // ── Public: Mode State Queries ────────────────────────────────────────

  /**
   * Check if a specific mode is currently active.
   *
   * @param {string} mode
   * @param {string} [sessionId]
   * @returns {boolean}
   */
  function isModeActive(mode, sessionId) {
    const config = MODE_CONFIGS[mode];
    if (!config) return false;

    if (sessionId) {
      const sessionFile = _getSessionStatePath(mode, sessionId);
      return sessionFile ? _isJsonModeActive(sessionFile, config, sessionId) : false;
    }

    const sharedFile = _getSharedStatePath(mode);
    return sharedFile ? _isJsonModeActive(sharedFile, config) : false;
  }

  /**
   * Check if a mode is active in ANY session.
   *
   * @param {string} mode
   * @returns {boolean}
   */
  function isModeActiveInAnySession(mode) {
    if (isModeActive(mode)) return true;

    const sessionIds = _listSessionIds();
    for (const sid of sessionIds) {
      if (isModeActive(mode, sid)) return true;
    }
    return false;
  }

  /**
   * Get all currently active modes.
   *
   * @param {string} [sessionId]
   * @returns {string[]}
   */
  function getActiveModes(sessionId) {
    const modes = [];
    for (const mode of Object.keys(MODE_CONFIGS)) {
      if (isModeActive(mode, sessionId)) {
        modes.push(mode);
      }
    }
    return modes;
  }

  /**
   * Check if any mode is currently active.
   *
   * @param {string} [sessionId]
   * @returns {boolean}
   */
  function isAnyModeActive(sessionId) {
    return getActiveModes(sessionId).length > 0;
  }

  // ── Public: Mode Control ──────────────────────────────────────────────

  /**
   * Check if a new mode can be started.
   *
   * @param {string} mode
   * @param {string} [sessionId]
   * @returns {{ allowed: boolean, blockedBy?: string, message?: string }}
   */
  function canStartMode(mode, sessionId) {
    const config = MODE_CONFIGS[mode];
    if (!config) {
      return { allowed: false, message: `Unknown mode: ${mode}` };
    }

    // Check mutually exclusive modes
    if (EXCLUSIVE_MODES.includes(mode)) {
      for (const exclusiveMode of EXCLUSIVE_MODES) {
        if (exclusiveMode !== mode && isModeActiveInAnySession(exclusiveMode)) {
          const exclusiveConfig = MODE_CONFIGS[exclusiveMode];
          return {
            allowed: false,
            blockedBy: exclusiveMode,
            message: `Cannot start ${config.name} while ${exclusiveConfig.name} is active. Cancel ${exclusiveConfig.name} first.`,
          };
        }
      }
    }

    // Check if already active in this session
    if (sessionId && isModeActive(mode, sessionId)) {
      return {
        allowed: false,
        blockedBy: mode,
        message: `${config.name} is already active in this session.`,
      };
    }

    return { allowed: true };
  }

  /**
   * Activate a mode.
   *
   * @param {string} mode
   * @param {string} sessionId
   * @param {object} [context] - Optional context to store with state
   * @returns {boolean} true if activation succeeded
   */
  function activateMode(mode, sessionId, context) {
    const config = MODE_CONFIGS[mode];
    if (!config) return false;

    const canStart = canStartMode(mode, sessionId);
    if (!canStart.allowed) {
      log?.(`[ccw:modes] Cannot activate ${config.name}: ${canStart.message}`);
      return false;
    }

    const modesDir = _getModesDir();
    if (!modesDir) {
      log?.('[ccw:modes] No vault active — skipping mode activation');
      return false;
    }

    try {
      const stateFile = join(modesDir, 'sessions', sessionId, config.stateFile);
      ensureCcwDir(dirname(stateFile));

      const state = {
        [config.activeProperty]: true,
        session_id: sessionId,
        activatedAt: new Date().toISOString(),
        ...context,
      };

      writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf-8');
      log?.(`[ccw:modes] Activated ${config.name} for session ${sessionId}`);
      return true;
    } catch (err) {
      log?.(`[ccw:modes] Failed to activate ${config.name}: ${err?.message || err}`);
      return false;
    }
  }

  /**
   * Deactivate a mode.
   *
   * @param {string} mode
   * @param {string} sessionId
   * @returns {boolean}
   */
  function deactivateMode(mode, sessionId) {
    const config = MODE_CONFIGS[mode];
    if (!config) return false;

    const modesDir = _getModesDir();
    if (!modesDir) return true; // No vault = nothing to deactivate

    try {
      const stateFile = join(modesDir, 'sessions', sessionId, config.stateFile);
      if (!existsSync(stateFile)) return true; // Already inactive

      unlinkSync(stateFile);
      log?.(`[ccw:modes] Deactivated ${config.name} for session ${sessionId}`);
      return true;
    } catch (err) {
      log?.(`[ccw:modes] Failed to deactivate ${config.name}: ${err?.message || err}`);
      return false;
    }
  }

  // ── Public: Stale Cleanup ─────────────────────────────────────────────

  /**
   * Clean up stale markers (older than threshold).
   *
   * @returns {string[]} Cleaned up session IDs
   */
  function cleanupStaleMarkers() {
    const cleaned = [];
    const sessionIds = _listSessionIds();

    for (const sid of sessionIds) {
      for (const mode of Object.keys(MODE_CONFIGS)) {
        const stateFile = _getSessionStatePath(mode, sid);
        if (!stateFile || !existsSync(stateFile)) continue;

        try {
          const content = readFileSync(stateFile, 'utf-8');
          const state = JSON.parse(content);

          if (state.activatedAt) {
            const age = Date.now() - new Date(state.activatedAt).getTime();

            if (age > STALE_MARKER_THRESHOLD) {
              log?.(`[ccw:modes] Cleaning stale ${mode} marker for session ${sid} (${Math.round(age / 60000)} min old)`);
              unlinkSync(stateFile);
              cleaned.push(sid);
            }
          }
        } catch {
          // Skip invalid files
        }
      }
    }

    return [...new Set(cleaned)]; // Deduplicate
  }

  /**
   * Clear stale session directories.
   *
   * @param {number} [maxAgeMs=86400000] - Maximum age in ms (default: 24h)
   * @returns {string[]} Removed session IDs
   */
  function clearStaleSessionDirs(maxAgeMs = 24 * 60 * 60 * 1000) {
    const modesDir = _getModesDirForRead();
    const sessionsDir = join(modesDir, 'sessions');
    if (!existsSync(sessionsDir)) return [];

    const removed = [];
    const sessionIds = _listSessionIds();

    for (const sid of sessionIds) {
      const sessionDir = join(sessionsDir, sid);
      try {
        const files = readdirSync(sessionDir);

        // Remove empty directories
        if (files.length === 0) {
          rmSync(sessionDir, { recursive: true, force: true });
          removed.push(sid);
          continue;
        }

        // Check newest file modification time
        let newest = 0;
        for (const f of files) {
          const stat = statSync(join(sessionDir, f));
          if (stat.mtimeMs > newest) newest = stat.mtimeMs;
        }

        // Remove if stale
        if (Date.now() - newest > maxAgeMs) {
          rmSync(sessionDir, { recursive: true, force: true });
          removed.push(sid);
        }
      } catch {
        // Skip on error
      }
    }

    return removed;
  }

  return {
    isModeActive,
    isModeActiveInAnySession,
    getActiveModes,
    isAnyModeActive,
    canStartMode,
    activateMode,
    deactivateMode,
    cleanupStaleMarkers,
    clearStaleSessionDirs,
  };
}
