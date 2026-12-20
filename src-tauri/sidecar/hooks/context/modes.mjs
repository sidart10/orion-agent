/**
 * Age formatting and project artifact context for sessions.
 */

import { openMemoryDb } from './memory-recall.mjs';

// ---------------------------------------------------------------------------
// Age Formatting
// ---------------------------------------------------------------------------

/**
 * Format an ISO date as a relative age string.
 * @param {string} isoDate
 * @returns {string}
 */
export function formatAge(isoDate) {
  if (!isoDate) return 'unknown date';
  try {
    const then = new Date(isoDate);
    const now = new Date();
    const days = Math.floor((now - then) / (1000 * 60 * 60 * 24));
    if (days === 0) return 'today';
    if (days === 1) return 'yesterday';
    if (days < 7) return `${days} days ago`;
    if (days < 30) return `${Math.floor(days / 7)} weeks ago`;
    return `${Math.floor(days / 30)} months ago`;
  } catch {
    return isoDate;
  }
}

// ---------------------------------------------------------------------------
// Project Artifacts
// ---------------------------------------------------------------------------

/**
 * Get canvas artifacts for a project.
 * @param {string} projectId - PARA project ID
 * @returns {string|null}
 */
export function getProjectArtifacts(projectId) {
  if (!projectId) return null;
  const db = openMemoryDb();
  if (!db) return null;

  try {
    const tableCheck = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='canvas_artifacts'"
    ).get();
    if (!tableCheck) { db.close(); return null; }

    const rows = db.prepare(
      `SELECT name, description, updated_at
       FROM canvas_artifacts
       WHERE is_archived = 0 AND project_id = ?
       ORDER BY updated_at DESC
       LIMIT 10`
    ).all(projectId);
    db.close();

    if (!rows || rows.length === 0) return null;

    const lines = rows.map(r => {
      const desc = r.description ? ` -- ${r.description}` : '';
      const age = formatAge(r.updated_at);
      return `- "${r.name}" (${age})${desc}`;
    });

    return `<project-artifacts count="${rows.length}">\n${lines.join('\n')}\n</project-artifacts>`;
  } catch {
    return null;
  }
}
