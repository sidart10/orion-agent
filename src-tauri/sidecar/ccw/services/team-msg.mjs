/**
 * CCW Team Message Service
 *
 * Persistent JSONL-based message bus for Agent Team communication.
 * Ported from CCW tools/team-msg.ts (602 LOC).
 *
 * Operations:
 * - log:       Append a message (to defaults to "coordinator", summary auto-generated if omitted)
 * - read:      Read a specific message by ID
 * - list:      List recent messages with optional filters (from/to/type/last N)
 * - status:    Summarize team member activity from message history
 * - delete:    Delete a specific message by ID
 * - clear:     Clear all messages for a team
 * - broadcast: Log a message with to="all"
 * - get_state: Read role state from meta.json
 *
 * Storage:
 *   .orion/ccw/projects/{project-id}/messages/messages.jsonl
 *   .orion/ccw/projects/{project-id}/messages/meta.json
 */

import { existsSync, mkdirSync, readFileSync, appendFileSync, writeFileSync, rmSync, statSync } from 'fs';
import { join, dirname, resolve } from 'path';
import { getCcwProjectPaths, getCcwProjectPathsForRead, ensureCcwDir } from '../config/paths.mjs';
import { validateSessionId } from './session-manager.mjs';

// ── Session ID Resolution ────────────────────────────────────────────────

/**
 * Resolve team session ID from params, supporting legacy param names.
 * Priority: session_id > team_session_id > team
 *
 * @param {object} params
 * @returns {string|null}
 */
function resolveTeamId(params) {
  return params.session_id || params.team_session_id || params.team || null;
}

// ── Path Helpers ─────────────────────────────────────────────────────────

/**
 * Join a session id onto the messages root and refuse anything that is not a
 * direct child of it (#655). `teamMsg` already rejects unsafe ids; this is the
 * second line so no mkdir / rmSync can ever be pointed outside the store.
 *
 * @param {string} projectRoot - the CCW project root
 * @param {string} sessionId
 * @returns {string}
 * @throws {Error} when the resolved directory escapes `<root>/messages`
 */
function sessionDirUnder(projectRoot, sessionId) {
  const messagesRoot = resolve(projectRoot, 'messages');
  const dir = resolve(messagesRoot, sessionId);
  if (dirname(dir) !== messagesRoot) {
    throw new Error(`Invalid session_id: "${sessionId}" resolves outside the team messages store`);
  }
  return dir;
}

/**
 * Get the messages directory for a session (WRITE path).
 * Returns null when no vault is active.
 * Path: .orion/ccw/projects/{project-id}/messages/{session-id}/
 *
 * @param {string} sessionId
 * @param {string} projectPath
 * @returns {string|null}
 */
function getMessagesDir(sessionId, projectPath) {
  const paths = getCcwProjectPaths(projectPath);
  if (!paths) return null;
  return sessionDirUnder(paths.root, sessionId);
}

/**
 * Get the messages directory for a session (READ path with fallback).
 * Path: .orion/ccw/projects/{project-id}/messages/{session-id}/
 *
 * @param {string} sessionId
 * @param {string} projectPath
 * @returns {string}
 */
function getMessagesDirForRead(sessionId, projectPath) {
  const paths = getCcwProjectPathsForRead(projectPath);
  return sessionDirUnder(paths.root, sessionId);
}

/**
 * Get the JSONL log file path for a session.
 *
 * @param {string} sessionId
 * @param {string} projectPath
 * @returns {string}
 */
function getLogPath(sessionId, projectPath) {
  const dir = getMessagesDirForRead(sessionId, projectPath);
  return join(dir, 'messages.jsonl');
}

/**
 * Get the meta.json path for a session.
 *
 * @param {string} sessionId
 * @param {string} projectPath
 * @returns {string}
 */
function getMetaPath(sessionId, projectPath) {
  const dir = getMessagesDirForRead(sessionId, projectPath);
  return join(dir, 'meta.json');
}

/**
 * Ensure the log file exists, creating directories as needed.
 * Returns the log file path.
 *
 * @param {string} sessionId
 * @param {string} projectPath
 * @returns {string}
 */
function ensureLogFile(sessionId, projectPath) {
  const dir = getMessagesDir(sessionId, projectPath);
  if (!dir) {
    // Fallback to read path for local-only scenarios
    const readDir = getMessagesDirForRead(sessionId, projectPath);
    ensureCcwDir(readDir);
    const logPath = join(readDir, 'messages.jsonl');
    if (!existsSync(logPath)) {
      appendFileSync(logPath, '', 'utf-8');
    }
    return logPath;
  }
  ensureCcwDir(dir);
  const logPath = join(dir, 'messages.jsonl');
  if (!existsSync(logPath)) {
    appendFileSync(logPath, '', 'utf-8');
  }
  return logPath;
}

// ── Message I/O ──────────────────────────────────────────────────────────

/**
 * Read all messages from a session's JSONL log.
 *
 * @param {string} sessionId
 * @param {string} projectPath
 * @returns {Array<object>}
 */
function readAllMessages(sessionId, projectPath) {
  const logPath = getLogPath(sessionId, projectPath);
  if (!existsSync(logPath)) return [];

  const content = readFileSync(logPath, 'utf-8').trim();
  if (!content) return [];

  return content.split('\n').map(line => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  }).filter(m => m !== null);
}

/**
 * Get the next sequential message ID (MSG-001, MSG-002, ...).
 *
 * @param {Array<object>} messages
 * @returns {string}
 */
function getNextId(messages) {
  const maxNum = messages.reduce((max, m) => {
    const match = m.id.match(/^MSG-(\d+)$/);
    return match ? Math.max(max, parseInt(match[1], 10)) : max;
  }, 0);
  return `MSG-${String(maxNum + 1).padStart(3, '0')}`;
}

/**
 * Current ISO timestamp.
 * @returns {string}
 */
function nowISO() {
  return new Date().toISOString().replace('Z', '+00:00');
}

// ── Team Metadata ────────────────────────────────────────────────────────

/**
 * Read meta.json for a session.
 *
 * @param {string} sessionId
 * @param {string} projectPath
 * @returns {object|null}
 */
function readTeamMeta(sessionId, projectPath) {
  const metaPath = getMetaPath(sessionId, projectPath);
  if (!existsSync(metaPath)) return null;
  try {
    return JSON.parse(readFileSync(metaPath, 'utf-8'));
  } catch {
    return null;
  }
}

/**
 * Write meta.json for a session.
 *
 * @param {string} sessionId
 * @param {object} meta
 * @param {string} projectPath
 */
function writeTeamMeta(sessionId, meta, projectPath) {
  const dir = getMessagesDir(sessionId, projectPath);
  const targetDir = dir || getMessagesDirForRead(sessionId, projectPath);
  ensureCcwDir(targetDir);
  const metaPath = join(targetDir, 'meta.json');
  writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf-8');
}

/**
 * Infer team status when no meta.json exists.
 * If last message is 'shutdown' -> 'completed', otherwise 'active'.
 *
 * @param {string} sessionId
 * @param {string} projectPath
 * @returns {string}
 */
function inferTeamStatus(sessionId, projectPath) {
  const messages = readAllMessages(sessionId, projectPath);
  if (messages.length === 0) return 'active';
  const lastMsg = messages[messages.length - 1];
  return lastMsg.type === 'shutdown' ? 'completed' : 'active';
}

/**
 * Get effective team meta: reads meta.json, falling back to inferred status.
 * NOTE: Legacy backward compat (shared-memory.json, team-session.json) is removed.
 *       Orion sessions always use meta.json.
 *
 * @param {string} sessionId
 * @param {string} projectPath
 * @returns {object}
 */
function getEffectiveTeamMeta(sessionId, projectPath) {
  const meta = readTeamMeta(sessionId, projectPath);
  if (meta) return meta;

  // No meta.json — build from inferred status
  const status = inferTeamStatus(sessionId, projectPath);
  const dir = getMessagesDirForRead(sessionId, projectPath);
  let created_at = new Date().toISOString();
  try {
    if (existsSync(dir)) {
      const stat = statSync(dir);
      created_at = stat.birthtime.toISOString();
    }
  } catch { /* use now as fallback */ }

  const messages = readAllMessages(sessionId, projectPath);
  const lastMsg = messages[messages.length - 1];
  const updated_at = lastMsg?.ts || created_at;

  return {
    status,
    created_at,
    updated_at,
  };
}

// ── Operations ───────────────────────────────────────────────────────────

/**
 * Log a message to the team bus.
 */
function opLog(params, teamId, projectPath) {
  if (!params.from) return { success: false, error: 'log requires "from"' };

  const to = params.to || 'coordinator';

  // Auto-generate summary if not provided
  const summary = params.summary || `[${params.from}] ${params.type || 'message'} -> ${to}`;

  const logPath = ensureLogFile(teamId, projectPath);
  const messages = readAllMessages(teamId, projectPath);
  const id = getNextId(messages);

  const msg = {
    id,
    ts: nowISO(),
    from: params.from,
    to,
    type: params.type || 'message',
    summary,
  };
  if (params.data) msg.data = params.data;

  appendFileSync(logPath, JSON.stringify(msg) + '\n', 'utf-8');

  // Auto-sync state_update to meta.json
  if (params.type === 'state_update' && params.data) {
    const meta = getEffectiveTeamMeta(teamId, projectPath);

    // Role state: store under role_state namespace
    if (params.from) {
      if (!meta.role_state) meta.role_state = {};
      meta.role_state[params.from] = {
        ...meta.role_state[params.from],
        ...params.data,
        _updated_at: nowISO(),
      };
    }

    // Promote top-level keys directly to meta
    const topLevelKeys = ['pipeline_mode', 'pipeline_stages', 'team_name', 'task_description', 'roles'];
    for (const key of topLevelKeys) {
      if (params.data[key] !== undefined) {
        meta[key] = params.data[key];
      }
    }

    meta.updated_at = nowISO();
    writeTeamMeta(teamId, meta, projectPath);
  }

  return { success: true, result: { id, message: `Logged ${id}: [${msg.from} -> ${msg.to}] ${msg.summary}` } };
}

/**
 * Read a specific message by ID.
 */
function opRead(params, teamId, projectPath) {
  if (!params.id) return { success: false, error: 'read requires "id"' };

  const messages = readAllMessages(teamId, projectPath);
  const msg = messages.find(m => m.id === params.id);

  if (!msg) {
    return { success: false, error: `Message ${params.id} not found in team "${teamId}"` };
  }

  return { success: true, result: msg };
}

/**
 * List recent messages with optional filters.
 */
function opList(params, teamId, projectPath) {
  let messages = readAllMessages(teamId, projectPath);

  // Apply filters
  if (params.from) messages = messages.filter(m => m.from === params.from);
  if (params.to) messages = messages.filter(m => m.to === params.to);
  if (params.type) messages = messages.filter(m => m.type === params.type);

  // Take last N
  const last = params.last || 20;
  const sliced = messages.slice(-last);

  const lines = sliced.map(m =>
    `${m.id} [${m.ts.substring(11, 19)}] ${m.from} -> ${m.to} (${m.type}) ${m.summary}`
  );

  return {
    success: true,
    result: {
      total: messages.length,
      showing: sliced.length,
      messages: sliced,
      formatted: lines.join('\n'),
    },
  };
}

/**
 * Summarize team member activity from message history.
 */
function opStatus(params, teamId, projectPath) {
  const messages = readAllMessages(teamId, projectPath);

  if (messages.length === 0) {
    return { success: true, result: { members: [], summary: 'No messages recorded yet.' } };
  }

  // Aggregate per-member stats
  const memberMap = new Map();

  for (const msg of messages) {
    for (const role of [msg.from, msg.to]) {
      if (!memberMap.has(role)) {
        memberMap.set(role, { member: role, lastSeen: msg.ts, lastAction: '', messageCount: 0 });
      }
    }
    const fromEntry = memberMap.get(msg.from);
    fromEntry.lastSeen = msg.ts;
    fromEntry.lastAction = `sent ${msg.type} -> ${msg.to}`;
    fromEntry.messageCount++;
  }

  const members = Array.from(memberMap.values()).sort((a, b) => b.lastSeen.localeCompare(a.lastSeen));

  const formatted = members.map(m =>
    `${m.member.padEnd(12)} | last: ${m.lastSeen.substring(11, 19)} | msgs: ${m.messageCount} | ${m.lastAction}`
  ).join('\n');

  return {
    success: true,
    result: {
      members,
      total_messages: messages.length,
      formatted,
    },
  };
}

/**
 * Delete a specific message by ID.
 */
function opDelete(params, teamId, projectPath) {
  if (!params.id) return { success: false, error: 'delete requires "id"' };

  const messages = readAllMessages(teamId, projectPath);
  const idx = messages.findIndex(m => m.id === params.id);

  if (idx === -1) {
    return { success: false, error: `Message ${params.id} not found in team "${teamId}"` };
  }

  const removed = messages.splice(idx, 1)[0];
  const logPath = ensureLogFile(teamId, projectPath);
  writeFileSync(logPath, messages.map(m => JSON.stringify(m)).join('\n') + (messages.length > 0 ? '\n' : ''), 'utf-8');

  return { success: true, result: { deleted: removed.id, message: `Deleted ${removed.id}: [${removed.from} -> ${removed.to}] ${removed.summary}` } };
}

/**
 * Broadcast a message to all team members (to="all").
 */
function opBroadcast(params, teamId, projectPath) {
  if (!params.from) return { success: false, error: 'broadcast requires "from"' };
  // Delegate to opLog with to="all"
  return opLog({ ...params, operation: 'log', to: 'all' }, teamId, projectPath);
}

/**
 * Get role state from meta.json.
 */
function opGetState(params, teamId, projectPath) {
  const meta = getEffectiveTeamMeta(teamId, projectPath);
  const roleState = meta.role_state || {};

  if (params.role) {
    const state = roleState[params.role];
    if (!state) {
      return { success: true, result: { role: params.role, state: null, message: `No state found for role "${params.role}"` } };
    }
    return { success: true, result: { role: params.role, state } };
  }

  return { success: true, result: { role_state: roleState } };
}

/**
 * Clear all messages for a session.
 */
function opClear(params, teamId, projectPath) {
  const logPath = getLogPath(teamId, projectPath);
  const dir = getMessagesDirForRead(teamId, projectPath);

  if (!existsSync(logPath)) {
    return { success: true, result: { message: `Team "${teamId}" has no messages to clear.` } };
  }

  const count = readAllMessages(teamId, projectPath).length;
  rmSync(dir, { recursive: true, force: true });

  return { success: true, result: { cleared: count, message: `Cleared ${count} messages for team "${teamId}".` } };
}

// ── Main Entry Point ─────────────────────────────────────────────────────

/**
 * Team message bus service function.
 *
 * @param {object} params - { operation, session_id, from, to, type, summary, data, id, last, role, team_session_id, team }
 * @param {object} deps - { projectPath }
 * @returns {{ success: boolean, result?: object, error?: string }}
 */
export function teamMsg(params, deps) {
  const { projectPath } = deps;

  if (!params.operation) {
    return { success: false, error: 'Missing required parameter: operation' };
  }

  // Resolve team ID from session_id / team_session_id / team (backward compat)
  const teamId = resolveTeamId(params);
  if (!teamId) {
    return { success: false, error: 'Missing required parameter: session_id (or legacy "team_session_id" / "team")' };
  }

  // The id becomes a directory name under the messages store; reject anything
  // that could leave it (parent segments, separators, absolute paths) — #655.
  try {
    validateSessionId(teamId);
  } catch (err) {
    return { success: false, error: err.message };
  }

  switch (params.operation) {
    case 'log': return opLog(params, teamId, projectPath);
    case 'read': return opRead(params, teamId, projectPath);
    case 'list': return opList(params, teamId, projectPath);
    case 'status': return opStatus(params, teamId, projectPath);
    case 'delete': return opDelete(params, teamId, projectPath);
    case 'clear': return opClear(params, teamId, projectPath);
    case 'broadcast': return opBroadcast(params, teamId, projectPath);
    case 'get_state': return opGetState(params, teamId, projectPath);
    default:
      return { success: false, error: `Unknown operation: ${params.operation}` };
  }
}

// ── Exported helpers (for other services that need message access) ────────

export { readAllMessages, readTeamMeta, writeTeamMeta, getEffectiveTeamMeta, inferTeamStatus, getNextId };
