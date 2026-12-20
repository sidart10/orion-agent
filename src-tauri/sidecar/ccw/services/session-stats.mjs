/**
 * CCW Session Statistics Service
 *
 * Read-only service that returns aggregated statistics about CCW sessions.
 * Plain function — no MCP tool wrappers.
 */

import { existsSync, readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { getCcwProjectPathsForRead } from '../config/paths.mjs';

/**
 * Get aggregated statistics about CCW workflow sessions.
 *
 * @param {object} _params - Currently unused (reserved for future filters)
 * @param {object} deps
 * @param {string} deps.projectPath - Absolute path to the user's project
 * @returns {Promise<object>} Stats object with session/task counts
 */
export async function sessionStats(_params, { projectPath }) {
  const readPaths = getCcwProjectPathsForRead(projectPath);

  const stats = {
    activeSessions: 0,
    archivedSessions: 0,
    totalSessions: 0,
    totalTasks: 0,
    tasksByMode: {},
    tasksByStatus: {},
  };

  const loadDir = (dir, archived) => {
    if (!existsSync(dir)) return;
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.json')) continue;
      try {
        const data = JSON.parse(readFileSync(join(dir, file), 'utf-8'));
        if (archived) stats.archivedSessions++;
        else stats.activeSessions++;

        if (Array.isArray(data.tasks)) {
          stats.totalTasks += data.tasks.length;
        }

        const mode = data.mode || 'default';
        stats.tasksByMode[mode] = (stats.tasksByMode[mode] || 0) + 1;

        const status = data.status || 'unknown';
        stats.tasksByStatus[status] = (stats.tasksByStatus[status] || 0) + 1;
      } catch { /* skip corrupt files */ }
    }
  };

  loadDir(readPaths.activeDir, false);
  loadDir(readPaths.archiveDir, true);

  stats.totalSessions = stats.activeSessions + stats.archivedSessions;

  return stats;
}
