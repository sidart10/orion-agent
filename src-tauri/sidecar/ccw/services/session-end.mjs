/**
 * CCW Session End Handler
 *
 * Cleanup tasks when a session ends:
 *   - Archive completed session state
 *   - Clean up stale mode markers (> 1 hour)
 *   - Clean up stale continuation state files
 *
 * Detailed cleanup logic comes in Plan B.
 */

import { existsSync, unlinkSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import {
  getCcwProjectPaths,
  getCcwProjectPathsForRead,
} from '../config/paths.mjs';
import { STALE_MARKER_THRESHOLD, MODE_CONFIGS } from './mode-registry.mjs';

// ── Factory ──────────────────────────────────────────────────────────────

/**
 * Create a session end handler.
 *
 * @param {object} opts
 * @param {string} opts.projectPath - Absolute path to the user's project
 * @param {Function} [opts.log] - Logging function
 * @returns {Function} Async handler function
 */
export function createSessionEndHandler({ projectPath, log }) {
  /**
   * Handle session end cleanup.
   *
   * @param {object} [input] - Optional input context
   * @returns {Promise<void>}
   */
  return async function handleSessionEnd(input) {
    try {
      log?.('[ccw:session-end] Starting session end cleanup');

      const paths = getCcwProjectPaths(projectPath);
      if (!paths) {
        log?.('[ccw:session-end] No vault active — skipping cleanup');
        return;
      }

      // 1. Clean up stale continuation state files (> 24h old)
      _cleanStaleContinuationState(paths, log);

      // 2. Clean up stale mode markers (> 1h old)
      _cleanStaleModeMarkers(paths, log);

      log?.('[ccw:session-end] Session end cleanup complete');
    } catch (err) {
      log?.(`[ccw:session-end] Error during cleanup (non-fatal): ${err?.message || err}`);
    }
  };
}

// ── Internal Cleanup Functions ───────────────────────────────────────────

/**
 * Remove continuation state files older than 24 hours.
 */
function _cleanStaleContinuationState(paths, log) {
  const TTL_MS = 24 * 60 * 60 * 1000;
  const continuationPath = join(paths.sessionState, 'continuation.json');

  if (!existsSync(continuationPath)) return;

  try {
    const raw = readFileSync(continuationPath, 'utf-8');
    const state = JSON.parse(raw);
    const age = Date.now() - (state.ts || 0);

    if (age > TTL_MS) {
      unlinkSync(continuationPath);
      log?.(`[ccw:session-end] Removed stale continuation state (${Math.round(age / 3600000)}h old)`);
    }
  } catch {
    // Non-fatal — skip
  }
}

/**
 * Remove mode marker files older than the stale threshold (1h).
 */
function _cleanStaleModeMarkers(paths, log) {
  const modesDir = join(paths.root, 'modes', 'sessions');
  if (!existsSync(modesDir)) return;

  let cleaned = 0;

  try {
    const sessionDirs = readdirSync(modesDir, { withFileTypes: true })
      .filter(d => d.isDirectory());

    for (const dir of sessionDirs) {
      const sessionDir = join(modesDir, dir.name);

      for (const mode of Object.keys(MODE_CONFIGS)) {
        const config = MODE_CONFIGS[mode];
        const stateFile = join(sessionDir, config.stateFile);

        if (!existsSync(stateFile)) continue;

        try {
          const content = readFileSync(stateFile, 'utf-8');
          const state = JSON.parse(content);

          if (state.activatedAt) {
            const age = Date.now() - new Date(state.activatedAt).getTime();

            if (age > STALE_MARKER_THRESHOLD) {
              unlinkSync(stateFile);
              cleaned++;
              log?.(`[ccw:session-end] Removed stale ${mode} marker for session ${dir.name}`);
            }
          }
        } catch {
          // Skip invalid files
        }
      }
    }
  } catch {
    // Non-fatal
  }

  if (cleaned > 0) {
    log?.(`[ccw:session-end] Cleaned ${cleaned} stale mode marker(s)`);
  }
}
