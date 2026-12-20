#!/usr/bin/env node
/**
 * Session Briefing Hook -- SessionStart
 *
 * On every fresh session start (startup/clear), builds a structured briefing from:
 * 1. Today's tasks (para_tasks WHERE do_date = today OR due_date = today)
 * 2. Overdue actionable tasks (due_date < local today, DB canonical statuses)
 * 3. DB-backed unprocessed Inbox count
 * 4. Last session summary
 * 5. Recent sessions (Phase 3F: session-to-session awareness)
 *
 * Skips briefing on resume/compact -- continuity hook handles those.
 *
 * Input (stdin JSON): { source, hook_event_name, ... }
 * Output (stdout): { hookSpecificOutput: { hookEventName, additionalContext } } or {}
 *
 * Uses createRequire + node:sqlite pattern (same as para-context-hook.mjs).
 * Does NOT use better-sqlite3 or undefined openDb().
 */

import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';

// createRequire enables loading node:sqlite (CJS-only) from ESM context
const _require = createRequire(import.meta.url);

// ---------------------------------------------------------------------------
// QW-1: Dedup guard — skip briefing if already run for this session within 1 hour
// ---------------------------------------------------------------------------

const ONE_HOUR_MS = 60 * 60 * 1000;
const TASK_STATUS_SQL_CASE = `CASE status
  WHEN 'registered' THEN 'todo'
  WHEN 'planned' THEN 'todo'
  WHEN 'executing' THEN 'in_progress'
  WHEN 'paused' THEN 'blocked'
  WHEN 'failed' THEN 'blocked'
  WHEN 'completed' THEN 'done'
  ELSE status
END`;
const TASK_ACTIONABLE_STATUS_SQL = `${TASK_STATUS_SQL_CASE} IN ('todo', 'queued', 'in_progress')`;
const TASK_NOT_ARCHIVED_SQL = `COALESCE(is_archived, 0) = 0`;

export function getLocalDateString(date = new Date()) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

function hasTable(db, tableName) {
  const row = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name = ?"
  ).get(tableName);
  return Boolean(row);
}

function getUnprocessedInboxCount(db) {
  if (!hasTable(db, 'para_inbox_items')) return null;
  const row = db.prepare(`
    SELECT COUNT(*) as unprocessed
    FROM para_inbox_items
    WHERE COALESCE(processed, 0) = 0
  `).get();
  return row?.unprocessed || 0;
}

/**
 * Check if the briefing has already been generated for this session recently.
 * @param {string} cacheDir - Directory for marker files
 * @param {string} sessionId - Session identifier
 * @returns {boolean} true if briefing should be skipped
 */
export function shouldSkipBriefing(cacheDir, sessionId) {
  try {
    const markerPath = join(cacheDir, `session-briefing-${sessionId}.json`);
    if (!existsSync(markerPath)) return false;
    const data = JSON.parse(readFileSync(markerPath, 'utf-8'));
    if (typeof data.ts !== 'number') return false;
    return (Date.now() - data.ts) < ONE_HOUR_MS;
  } catch {
    return false;
  }
}

/**
 * Write a marker file indicating the briefing was generated for this session.
 * @param {string} cacheDir - Directory for marker files
 * @param {string} sessionId - Session identifier
 */
export function writeBriefingMarker(cacheDir, sessionId) {
  try {
    mkdirSync(cacheDir, { recursive: true });
    const markerPath = join(cacheDir, `session-briefing-${sessionId}.json`);
    writeFileSync(markerPath, JSON.stringify({ ts: Date.now(), sessionId }));
  } catch {
    // Non-fatal — dedup is best-effort
  }
}

/**
 * Resolve the cache directory for briefing dedup markers.
 * @returns {string}
 */
function getBriefingCacheDir() {
  const vaultRoot = process.env.ORION_VAULT_ROOT;
  if (vaultRoot) return join(vaultRoot, '.cache', 'briefing-dedup');
  return join(tmpdir(), 'orion-briefing-dedup');
}

// ---------------------------------------------------------------------------
// stdin reader
// ---------------------------------------------------------------------------

let inputData = '';
process.stdin.setEncoding('utf-8');
process.stdin.on('data', chunk => { inputData += chunk; });
process.stdin.on('end', () => {
  try {
    main();
  } catch (err) {
    process.stderr.write(`[session-briefing-hook] Error: ${err.message}\n`);
    process.stdout.write(JSON.stringify({}));
  }
});

// ---------------------------------------------------------------------------
// Time-ago formatting (Phase 3F)
// ---------------------------------------------------------------------------

/**
 * Convert an ISO timestamp to a human-readable relative time string.
 * @param {string} ts - ISO timestamp
 * @returns {string}
 */
function timeAgo(ts) {
  if (!ts) return '';
  const diff = Date.now() - new Date(ts).getTime();
  const hours = Math.floor(diff / 3600000);
  if (hours < 1) return 'just now';
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main() {
  let input;
  try {
    input = JSON.parse(inputData);
  } catch {
    process.stdout.write(JSON.stringify({}));
    return;
  }

  const source = input.source || input.type || '';

  // Skip briefing on resume/compact -- continuity hook handles those
  if (source === 'resume' || source === 'compact') {
    process.stdout.write(JSON.stringify({}));
    return;
  }

  // QW-1: Dedup guard — skip if briefing already generated for this session within 1 hour
  const sessionId = input.session_id || input.sessionId || '';
  const cacheDir = getBriefingCacheDir();
  if (sessionId && shouldSkipBriefing(cacheDir, sessionId)) {
    process.stdout.write(JSON.stringify({}));
    return;
  }

  // Database access via node:sqlite (same pattern as para-context-hook.mjs)
  const dbPath = process.env.ORION_DB_PATH;
  if (!dbPath || !existsSync(dbPath)) {
    process.stdout.write(JSON.stringify({}));
    return;
  }

  let db;
  try {
    const { DatabaseSync } = _require('node:sqlite');
    db = new DatabaseSync(dbPath, { open: true });
  } catch {
    process.stdout.write(JSON.stringify({}));
    return;
  }

  const today = getLocalDateString();
  const parts = [];

  try {
    // 1. Today's tasks
    try {
      const todayTasks = db.prepare(`
        SELECT title, priority, project_id, assignee FROM para_tasks
        WHERE (do_date = ? OR due_date = ?)
          AND ${TASK_NOT_ARCHIVED_SQL}
          AND ${TASK_ACTIONABLE_STATUS_SQL}
        ORDER BY priority ASC LIMIT 10
      `).all(today, today);

      if (todayTasks.length) {
        const userTasks = todayTasks.filter(t => !t.assignee || t.assignee === 'user');
        const orionTasks = todayTasks.filter(t => t.assignee === 'orion');
        const collabTasks = todayTasks.filter(t => t.assignee === 'collaborative');

        if (userTasks.length) parts.push(`Your tasks today: ${userTasks.map(t => t.title).join(', ')}`);
        if (orionTasks.length) parts.push(`Tasks I can handle: ${orionTasks.map(t => t.title).join(', ')} — want me to start on any of these?`);
        if (collabTasks.length) parts.push(`Collaborative tasks: ${collabTasks.map(t => t.title).join(', ')}`);
      }
    } catch { /* table may not exist yet */ }

    // 2. Overdue tasks
    try {
      const overdue = db.prepare(`
        SELECT title, due_date, project_id, assignee FROM para_tasks
        WHERE due_date IS NOT NULL
          AND due_date < ?
          AND ${TASK_NOT_ARCHIVED_SQL}
          AND ${TASK_ACTIONABLE_STATUS_SQL}
        ORDER BY due_date ASC LIMIT 5
      `).all(today);

      if (overdue.length) {
        const userOverdue = overdue.filter(t => !t.assignee || t.assignee === 'user');
        const orionOverdue = overdue.filter(t => t.assignee === 'orion');

        if (userOverdue.length) parts.push(`Overdue: ${userOverdue.map(t => `${t.title} (due ${t.due_date})`).join(', ')}`);
        if (orionOverdue.length) parts.push(`Overdue (I can handle): ${orionOverdue.map(t => `${t.title} (due ${t.due_date})`).join(', ')}`);
      }
    } catch { /* table may not exist */ }

    // 3. Inbox count: canonical DB-backed unprocessed queue only.
    try {
      const inboxCount = getUnprocessedInboxCount(db);
      if (inboxCount !== null && inboxCount > 5) {
        parts.push(`Inbox: ${inboxCount} unprocessed items — want me to triage them?`);
      }
    } catch { /* no inbox table */ }

    // 6. CLI tools are always available
    parts.push('CLI tools (orion para, orion media, orion cron, orion cli) are always available. External services can be added via MCP in Settings > Connected Services.');

    // 4+5. Last session + recent sessions (single query)
    try {
      const recentSessions = db.prepare(`
        SELECT display_name, type, last_active FROM session_index
        WHERE is_active = 0 ORDER BY last_active DESC LIMIT 3
      `).all();

      if (recentSessions.length > 0) {
        parts.push(`Last session: ${recentSessions[0].display_name} (${recentSessions[0].type})`);
      }

      if (recentSessions.length > 1) {
        parts.push(`Recent sessions: ${recentSessions.map(s =>
          `${s.display_name} (${s.type}, ${timeAgo(s.last_active)})`
        ).join('; ')}`);
      }
    } catch { /* table may not exist */ }

  } finally {
    try { db.close(); } catch { /* ignore */ }
  }

  if (parts.length === 0) {
    process.stdout.write(JSON.stringify({}));
    return;
  }

  const briefing = `<session-briefing>\n${parts.join('\n')}\n</session-briefing>`;

  // QW-1: Write dedup marker after successful briefing generation
  if (sessionId) {
    writeBriefingMarker(cacheDir, sessionId);
  }

  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext: briefing,
    },
  }));
}
