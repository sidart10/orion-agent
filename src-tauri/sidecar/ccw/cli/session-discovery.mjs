/**
 * CCW CLI Session Discovery
 *
 * Given an ExecutionRecord, locate the native CLI session file on disk.
 * Four strategies:
 *
 * 1. **Claude** — Direct lookup via nativeSessionId:
 *    `~/.claude/projects/<encoded-cwd>/<nativeSessionId>.jsonl`
 *
 * 2. **Gemini** — Time-based: compute SHA-256 project hash from execution dir,
 *    scan `~/.gemini/tmp/<hash>/chats/session-*.json`, match by startTime
 *    closest to execution timestamp (within 60s window).
 *
 * 3. **Codex** — Date-dir scoped: derive YYYY/MM/DD from execution timestamp,
 *    scan `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`, match by UUID in
 *    filename or by timestamp (within 60s window). Checks +/-1 day dirs as
 *    timezone fallback (T6 fix).
 *
 * 4. **Qwen** — Claude-style path encoding: direct lookup via nativeSessionId
 *    at `~/.qwen/projects/<encoded-cwd>/chats/<sessionId>.jsonl`, or
 *    time-based fallback scanning all .jsonl files in the chats dir.
 *
 * SECURITY: Only works with data from an ExecutionRecord (which has a known,
 * Orion-generated executionId). Does NOT browse all native sessions — prevents
 * exposing private CLI conversations from other projects.
 *
 * @typedef {Object} DiscoveredSession
 * @property {string} filePath - Absolute path to the session file
 * @property {string} tool - CLI tool name
 * @property {string} [sessionId] - Native session ID (if known)
 * @property {number} [confidence] - Match confidence 0-1 (for time-based)
 */

import { createHash } from 'crypto';
import { existsSync, readdirSync } from 'fs';
import { join } from 'path';
import { homedir } from 'os';
import { getSessionStartTime, getGeminiSessionId } from './session-parsers.mjs';
import { debugLog } from './command-builder.mjs';

// ── Constants ────────────────────────────────────────────────────────────────

/** Maximum time delta (ms) for Gemini time-based matching. */
const TIME_WINDOW_MS = 60_000;

/** Regex for valid native session IDs (UUID chars only, no path separators). */
const SESSION_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

// ── Main Entry Point ─────────────────────────────────────────────────────────

/**
 * Discover the native session file for a given execution.
 *
 * Routes to the appropriate discovery strategy based on the execution's `tool`
 * field. Supports `claude` (direct lookup), `gemini` (time-based), `codex`
 * (date-dir + UUID/time), and `qwen` (direct + time-based).
 * Returns null for unsupported tools or when no session file is found.
 *
 * @param {import('./state.mjs').ExecutionRecord} execution
 * @returns {DiscoveredSession|null}
 */
export function discoverSession(execution) {
  if (!execution || !execution.tool) {
    debugLog('DISCOVER', 'No execution or tool provided');
    return null;
  }

  debugLog('DISCOVER', `Discovering session for ${execution.tool}`, {
    id: execution.id,
    nativeSessionId: execution.nativeSessionId || null,
    dir: execution.dir || null,
  });

  switch (execution.tool) {
    case 'claude':
      return discoverClaudeSession(execution);

    case 'gemini':
      return discoverGeminiSession(execution);

    case 'codex':
      return discoverCodexSession(execution);

    case 'qwen':
      return discoverQwenSession(execution);

    default:
      debugLog('DISCOVER', `No discovery strategy for tool: ${execution.tool}`);
      return null;
  }
}

// ── Claude Session Discovery ─────────────────────────────────────────────────

/**
 * Find Claude session file by nativeSessionId.
 *
 * Path: `~/.claude/projects/<encoded-cwd>/<nativeSessionId>.jsonl`
 *
 * `<encoded-cwd>` is the absolute path with `/` replaced by `-`.
 * Example: `/Users/example/Desktop/orion-butler` -> `-Users-example-Desktop-orion-butler`
 *
 * @param {object} execution - Must have nativeSessionId and dir
 * @returns {DiscoveredSession|null}
 */
export function discoverClaudeSession(execution) {
  if (!execution.nativeSessionId) {
    debugLog('DISCOVER', 'Claude: no nativeSessionId on execution');
    return null;
  }

  if (!execution.dir) {
    debugLog('DISCOVER', 'Claude: no dir on execution');
    return null;
  }

  // Validate nativeSessionId format — must be UUID-like (no path separators)
  if (!SESSION_ID_RE.test(execution.nativeSessionId)) {
    debugLog('DISCOVER', 'Claude: invalid nativeSessionId format, rejecting');
    return null;
  }

  const normalizedDir = execution.dir.replace(/\/+$/, '');
  const encodedCwd = encodeClaudeCwd(normalizedDir);
  const filePath = join(
    homedir(),
    '.claude',
    'projects',
    encodedCwd,
    execution.nativeSessionId + '.jsonl',
  );

  debugLog('DISCOVER', `Claude: checking ${filePath}`);

  if (!existsSync(filePath)) {
    debugLog('DISCOVER', 'Claude: session file not found');
    return null;
  }

  debugLog('DISCOVER', 'Claude: session file found');
  return {
    filePath,
    tool: 'claude',
    sessionId: execution.nativeSessionId,
    confidence: 1.0,
  };
}

// ── Gemini Session Discovery ─────────────────────────────────────────────────

/**
 * Find Gemini session file by time-based matching.
 *
 * Computes SHA-256 hash of `execution.dir` to find the project-scoped chats
 * directory. Scans session files and matches by startTime closest to
 * `execution.timestamp` (within a 60-second window).
 *
 * @param {object} execution - Must have dir and timestamp
 * @returns {DiscoveredSession|null}
 */
export function discoverGeminiSession(execution) {
  if (!execution.dir) {
    debugLog('DISCOVER', 'Gemini: no dir on execution');
    return null;
  }

  if (!execution.timestamp) {
    debugLog('DISCOVER', 'Gemini: no timestamp on execution');
    return null;
  }

  const normalizedDir = execution.dir.replace(/\/+$/, '');
  const projectHash = geminiProjectHash(normalizedDir);
  const chatsDir = join(homedir(), '.gemini', 'tmp', projectHash, 'chats');

  debugLog('DISCOVER', `Gemini: scanning ${chatsDir}`);

  if (!existsSync(chatsDir)) {
    debugLog('DISCOVER', 'Gemini: chats directory not found');
    return null;
  }

  /** @type {string[]} */
  let entries;
  try {
    entries = readdirSync(chatsDir);
  } catch (err) {
    debugLog('DISCOVER', `Gemini: failed to read chats dir: ${err.message}`);
    return null;
  }

  const sessionFiles = entries.filter(
    (f) => f.startsWith('session-') && f.endsWith('.json'),
  );

  if (sessionFiles.length === 0) {
    debugLog('DISCOVER', 'Gemini: no session files found');
    return null;
  }

  const execTime = new Date(execution.timestamp).getTime();
  if (Number.isNaN(execTime)) {
    debugLog('DISCOVER', 'Gemini: invalid execution timestamp');
    return null;
  }

  debugLog('DISCOVER', `Gemini: checking ${sessionFiles.length} session files`);

  /** @type {{ filePath: string, delta: number }[]} */
  const candidates = [];

  for (const file of sessionFiles) {
    const filePath = join(chatsDir, file);
    const startTime = getSessionStartTime(filePath, 'gemini');

    if (startTime == null) continue;

    const delta = Math.abs(startTime - execTime);
    if (delta < TIME_WINDOW_MS) {
      candidates.push({ filePath, delta });
    }
  }

  if (candidates.length === 0) {
    debugLog('DISCOVER', 'Gemini: no session matched within time window');
    return null;
  }

  // Sort by delta ascending — closest match first
  candidates.sort((a, b) => a.delta - b.delta);

  const best = candidates[0];
  const confidence = 1.0 - best.delta / TIME_WINDOW_MS;

  debugLog('DISCOVER', `Gemini: matched ${best.filePath}`, {
    delta: best.delta,
    confidence,
    candidateCount: candidates.length,
  });

  // Extract native session ID from the matched file (top-level `sessionId` field)
  const sessionId = getGeminiSessionId(best.filePath);

  return {
    filePath: best.filePath,
    tool: 'gemini',
    sessionId,
    confidence,
  };
}

// ── Codex Session Discovery ──────────────────────────────────────────────────

/**
 * Find Codex session file by UUID filename match or time-based fallback.
 *
 * Codex stores sessions at `~/.codex/sessions/YYYY/MM/DD/rollout-<ts>-<uuid>.jsonl`.
 * Date dirs use LOCAL time, but execution.timestamp is UTC. To handle timezone
 * ambiguity (T6 fix), we check the primary date dir plus +/-1 day as fallback.
 *
 * Strategy A: If nativeSessionId exists, scan date dir for filename containing
 *   the UUID string -> confidence 1.0.
 * Strategy B: If no nativeSessionId, read first line's timestamp from each
 *   rollout-*.jsonl file and match by closest to execution.timestamp (within 60s).
 *
 * @param {object} execution - Must have timestamp; optionally nativeSessionId
 * @returns {DiscoveredSession|null}
 */
export function discoverCodexSession(execution) {
  if (!execution.timestamp) {
    debugLog('DISCOVER', 'Codex: no timestamp on execution');
    return null;
  }

  const execDate = new Date(execution.timestamp);
  if (Number.isNaN(execDate.getTime())) {
    debugLog('DISCOVER', 'Codex: invalid execution timestamp');
    return null;
  }

  const execTime = execDate.getTime();

  // Build candidate date dirs (+/-1 day for timezone ambiguity — T6 fix)
  const dateDirs = getCodexDateDirs(execDate);

  for (const dateDir of dateDirs) {
    const fullDir = join(homedir(), '.codex', 'sessions', ...dateDir.split('/'));
    if (!existsSync(fullDir)) continue;

    /** @type {string[]} */
    let entries;
    try {
      entries = readdirSync(fullDir);
    } catch { continue; }

    const sessionFiles = entries.filter(f => f.startsWith('rollout-') && f.endsWith('.jsonl'));
    if (sessionFiles.length === 0) continue;

    // Strategy A: UUID filename match (if nativeSessionId exists and is valid)
    if (execution.nativeSessionId && SESSION_ID_RE.test(execution.nativeSessionId)) {
      const match = sessionFiles.find(f => f.includes(execution.nativeSessionId));
      if (match) {
        debugLog('DISCOVER', `Codex: UUID match in ${dateDir}/${match}`);
        return {
          filePath: join(fullDir, match),
          tool: 'codex',
          sessionId: execution.nativeSessionId,
          confidence: 1.0,
        };
      }
    }

    // Strategy B: Time-based fallback
    /** @type {{ filePath: string, delta: number }[]} */
    const candidates = [];

    for (const file of sessionFiles) {
      const filePath = join(fullDir, file);
      const startTime = getSessionStartTime(filePath, 'codex');

      if (startTime == null) continue;

      const delta = Math.abs(startTime - execTime);
      if (delta < TIME_WINDOW_MS) {
        candidates.push({ filePath, delta });
      }
    }

    if (candidates.length > 0) {
      candidates.sort((a, b) => a.delta - b.delta);
      const best = candidates[0];
      const confidence = 1.0 - best.delta / TIME_WINDOW_MS;

      debugLog('DISCOVER', `Codex: time-based match ${best.filePath}`, {
        delta: best.delta,
        confidence,
        candidateCount: candidates.length,
      });

      return {
        filePath: best.filePath,
        tool: 'codex',
        sessionId: null,
        confidence,
      };
    }
  }

  debugLog('DISCOVER', 'Codex: no session found across date dirs');
  return null;
}

/**
 * Compute candidate date directories for Codex session discovery.
 *
 * Returns the primary date dir derived from the given date, plus +/-1 day
 * dirs as fallback for timezone ambiguity. Codex uses local time for date
 * dirs, but execution timestamps are UTC.
 *
 * @param {Date} date - Execution timestamp (UTC)
 * @returns {string[]} Array of date dir strings like '2026/03/21'
 */
function getCodexDateDirs(date) {
  const dirs = [];
  for (const offset of [0, -1, 1]) {
    const d = new Date(date);
    d.setDate(d.getDate() + offset);
    const y = String(d.getFullYear());
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    dirs.push(`${y}/${m}/${day}`);
  }
  return dirs;
}

// ── Qwen Session Discovery ──────────────────────────────────────────────────

/**
 * Find Qwen session file by direct lookup or time-based fallback.
 *
 * Qwen stores sessions at `~/.qwen/projects/<encoded-cwd>/chats/<sessionId>.jsonl`.
 * Uses the same path encoding as Claude (encodeClaudeCwd — `/` replaced by `-`).
 *
 * Strategy A: If nativeSessionId exists, direct lookup -> confidence 1.0.
 * Strategy B: If no nativeSessionId, scan all .jsonl files in chats dir,
 *   read first line's timestamp, match by closest to execution.timestamp
 *   (within 60s window).
 *
 * @param {object} execution - Must have dir; optionally nativeSessionId and timestamp
 * @returns {DiscoveredSession|null}
 */
export function discoverQwenSession(execution) {
  if (!execution.dir) {
    debugLog('DISCOVER', 'Qwen: no dir on execution');
    return null;
  }

  const normalizedDir = execution.dir.replace(/\/+$/, '');
  const encodedCwd = encodeClaudeCwd(normalizedDir);
  const chatsDir = join(homedir(), '.qwen', 'projects', encodedCwd, 'chats');

  debugLog('DISCOVER', `Qwen: scanning ${chatsDir}`);

  // Strategy A: Direct lookup by nativeSessionId
  if (execution.nativeSessionId) {
    if (!SESSION_ID_RE.test(execution.nativeSessionId)) {
      debugLog('DISCOVER', 'Qwen: invalid nativeSessionId format, rejecting');
      return null;
    }

    const filePath = join(chatsDir, execution.nativeSessionId + '.jsonl');

    if (existsSync(filePath)) {
      debugLog('DISCOVER', 'Qwen: session file found by direct lookup');
      return {
        filePath,
        tool: 'qwen',
        sessionId: execution.nativeSessionId,
        confidence: 1.0,
      };
    }

    debugLog('DISCOVER', 'Qwen: direct lookup file not found, trying time-based');
  }

  // Strategy B: Time-based fallback
  if (!execution.timestamp) {
    debugLog('DISCOVER', 'Qwen: no timestamp for time-based fallback');
    return null;
  }

  const execTime = new Date(execution.timestamp).getTime();
  if (Number.isNaN(execTime)) {
    debugLog('DISCOVER', 'Qwen: invalid execution timestamp');
    return null;
  }

  if (!existsSync(chatsDir)) {
    debugLog('DISCOVER', 'Qwen: chats directory not found');
    return null;
  }

  /** @type {string[]} */
  let entries;
  try {
    entries = readdirSync(chatsDir);
  } catch (err) {
    debugLog('DISCOVER', `Qwen: failed to read chats dir: ${err.message}`);
    return null;
  }

  const sessionFiles = entries.filter(f => f.endsWith('.jsonl'));
  if (sessionFiles.length === 0) {
    debugLog('DISCOVER', 'Qwen: no session files found');
    return null;
  }

  debugLog('DISCOVER', `Qwen: checking ${sessionFiles.length} session files`);

  /** @type {{ filePath: string, delta: number, sessionId: string|null }[]} */
  const candidates = [];

  for (const file of sessionFiles) {
    const filePath = join(chatsDir, file);
    const startTime = getSessionStartTime(filePath, 'qwen');

    if (startTime == null) continue;

    const delta = Math.abs(startTime - execTime);
    if (delta < TIME_WINDOW_MS) {
      // Extract session ID from the filename (strip .jsonl extension)
      const fileSessionId = file.replace(/\.jsonl$/, '');
      candidates.push({ filePath, delta, sessionId: fileSessionId });
    }
  }

  if (candidates.length === 0) {
    debugLog('DISCOVER', 'Qwen: no session matched within time window');
    return null;
  }

  candidates.sort((a, b) => a.delta - b.delta);

  const best = candidates[0];
  const confidence = 1.0 - best.delta / TIME_WINDOW_MS;

  debugLog('DISCOVER', `Qwen: time-based match ${best.filePath}`, {
    delta: best.delta,
    confidence,
    candidateCount: candidates.length,
  });

  return {
    filePath: best.filePath,
    tool: 'qwen',
    sessionId: best.sessionId,
    confidence,
  };
}

// ── Utility Exports ──────────────────────────────────────────────────────────

/**
 * Compute Gemini's SHA-256 project hash from a CWD path.
 * Gemini uses this to scope sessions by working directory.
 *
 * @param {string} cwd - Absolute path
 * @returns {string} Hex-encoded SHA-256 hash
 */
export function geminiProjectHash(cwd) {
  return createHash('sha256').update(cwd).digest('hex');
}

/**
 * Encode a CWD path for Claude's project directory structure.
 * Replaces `/` with `-`.
 *
 * Example: `/Users/example/Desktop` -> `-Users-example-Desktop`
 *
 * @param {string} cwd
 * @returns {string}
 */
export function encodeClaudeCwd(cwd) {
  return cwd.replace(/[/\\]/g, '-');
}

// ── List Functions ───────────────────────────────────────────────────────────

/**
 * List all Claude session files for a given CWD.
 *
 * @param {string} cwd - Absolute path to the working directory
 * @returns {string[]} Array of absolute file paths (sorted by name)
 */
export function listClaudeSessions(cwd) {
  if (!cwd) return [];

  const normalizedCwd = cwd.replace(/\/+$/, '');
  const encodedCwd = encodeClaudeCwd(normalizedCwd);
  const projectDir = join(homedir(), '.claude', 'projects', encodedCwd);

  if (!existsSync(projectDir)) {
    debugLog('DISCOVER', `Claude: project dir not found: ${projectDir}`);
    return [];
  }

  /** @type {string[]} */
  let entries;
  try {
    entries = readdirSync(projectDir);
  } catch (err) {
    debugLog('DISCOVER', `Claude: failed to read project dir: ${err.message}`);
    return [];
  }

  return entries
    .filter((f) => f.endsWith('.jsonl'))
    .sort()
    .map((f) => join(projectDir, f));
}

/**
 * List all Gemini session files for a given CWD.
 *
 * @param {string} cwd - Absolute path to the working directory
 * @returns {string[]} Array of absolute file paths (sorted by name)
 */
export function listGeminiSessions(cwd) {
  if (!cwd) return [];

  const normalizedCwd = cwd.replace(/\/+$/, '');
  const projectHash = geminiProjectHash(normalizedCwd);
  const chatsDir = join(homedir(), '.gemini', 'tmp', projectHash, 'chats');

  if (!existsSync(chatsDir)) {
    debugLog('DISCOVER', `Gemini: chats dir not found: ${chatsDir}`);
    return [];
  }

  /** @type {string[]} */
  let entries;
  try {
    entries = readdirSync(chatsDir);
  } catch (err) {
    debugLog('DISCOVER', `Gemini: failed to read chats dir: ${err.message}`);
    return [];
  }

  return entries
    .filter((f) => f.startsWith('session-') && f.endsWith('.json'))
    .sort()
    .map((f) => join(chatsDir, f));
}
