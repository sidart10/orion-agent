/**
 * Pi Session Manager - Session lifecycle for multi-turn Pi conversations
 *
 * Manages Pi agent session persistence, mapping Orion conversation IDs
 * to Pi SessionManager instances with disk-backed JSONL session files.
 *
 * Session files are stored at {appDataDir}/pi-sessions/{conversationId}/
 * and use Pi's native SessionManager.create() for disk persistence.
 *
 * Also provides cross-engine context injection: when a conversation
 * switches from Claude to Pi mid-conversation, prior message history
 * is formatted and injected as a context preamble.
 *
 * @module engine/pi-session-manager
 */

import { SessionManager } from '@earendil-works/pi-coding-agent';
import { join, resolve as resolvePath } from 'path';
import {
  mkdirSync,
  existsSync,
  rmSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  openSync,
  readSync,
  closeSync,
  fsyncSync,
} from 'fs';
import { log as defaultLog } from '../protocol/emit.mjs';
// Spec 7 (B2): typed stale-session class for the first-resume probe.
import { PiSessionStaleError } from './pi-errors.mjs';

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const MAX_HISTORY_TURNS = 10;          // Max user+assistant pairs for cross-engine context
const MAX_HISTORY_CONTENT_LEN = 1500;  // Truncate long messages in cross-engine context
const MAX_HISTORY_CHARS = 6000;        // Cap total cross-engine context size
const MAX_SESSION_HEADER_BYTES = 4096;

export const PI_CROSS_ENGINE_CONTEXT_CONTRACT = Object.freeze({
  schema: 'orion.pi-cross-engine-context',
  version: 1,
  maxRecentMessages: MAX_HISTORY_TURNS * 2,
  maxContentCharactersPerMessage: MAX_HISTORY_CONTENT_LEN,
  maxRenderedCharacters: MAX_HISTORY_CHARS,
  contentTruncationSuffix: '... [truncated]',
  renderedTruncationSuffix: '... (truncated)',
});

// Recovery-seed budget: a FRESH session seeded from durable history (legacy
// first-open, the #609 FM-C SQLite reseed, the context-mirror fallback). The
// upstream sources already bound that input to 20 turns x ~1,500 chars, so the
// 6,000-char contract cap threw most of it away — and cut from the END, i.e.
// dropped the NEWEST messages. Opt-in via `{ recoverySeed: true }` and
// deliberately NOT part of PI_CROSS_ENGINE_CONTEXT_CONTRACT: the contract and
// the default renderer output are hashed into persisted project-switch
// receipts (`seedRendererContract` / `seedPayloadSha256`) and must stay
// byte-identical.
export const PI_RECOVERY_SEED_BUDGET = Object.freeze({
  maxRecentMessages: MAX_HISTORY_TURNS * 2,
  maxContentCharactersPerMessage: MAX_HISTORY_CONTENT_LEN,
  maxRenderedCharacters: 32000,
});

// In-memory map of conversationId -> SessionManager instances
const activeSessions = new Map();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Resolve the base directory for Pi session storage.
 * Throws if ORION_APP_DATA_DIR is unset.
 *
 * @returns {string} Base directory path
 */
function getBaseDir() {
  const appDataDir = process.env.ORION_APP_DATA_DIR;
  if (!appDataDir) {
    throw new Error('ORION_APP_DATA_DIR not set — sidecar misconfigured. Rust always sets this env var; see docs/architecture/env-var-forwarding.md');
  }
  return join(appDataDir, 'pi-sessions');
}

function sanitizePiSessionError(error, message, conversationId) {
  if (error instanceof PiSessionStaleError) return error;
  return new PiSessionStaleError(message, { cause: error, conversationId });
}

/**
 * Get the session directory for a specific conversation.
 *
 * @param {string} conversationId - Orion conversation ID
 * @returns {string} Directory path for this conversation's Pi sessions
 */
export function getSessionDir(conversationId) {
  if (!conversationId || /[\/\\]|\.\./.test(conversationId)) {
    throw new Error(`Invalid conversationId: ${conversationId}`);
  }
  return join(getBaseDir(), conversationId);
}

/**
 * Ensure the session directory exists.
 *
 * @param {string} conversationId
 * @returns {string} The session directory path (created if needed)
 */
function ensureSessionDir(conversationId) {
  const dir = getSessionDir(conversationId);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function readSessionHeader(path) {
  const fd = openSync(path, 'r');
  try {
    const buffer = Buffer.alloc(MAX_SESSION_HEADER_BYTES);
    const bytesRead = readSync(fd, buffer, 0, MAX_SESSION_HEADER_BYTES, 0);
    const chunk = buffer.toString('utf8', 0, bytesRead);
    const newlineIdx = chunk.indexOf('\n');
    const firstLine = newlineIdx >= 0 ? chunk.slice(0, newlineIdx) : null;
    if (!firstLine) return null;
    const parsed = JSON.parse(firstLine);
    if (
      parsed?.type !== 'session' ||
      typeof parsed.id !== 'string' ||
      parsed.id.length === 0 ||
      typeof parsed.cwd !== 'string' ||
      parsed.cwd.length === 0
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

function sessionFilename(timestamp, runtimeSessionId) {
  return `${timestamp.replace(/[:.]/g, '-')}_${runtimeSessionId}.jsonl`;
}

function headerBytes({ runtimeSessionId, cwd, timestamp, parentSession = null }) {
  return Buffer.from(
    `${JSON.stringify({
      type: 'session',
      version: 3,
      id: runtimeSessionId,
      timestamp,
      cwd,
      ...(parentSession ? { parentSession } : {}),
    })}\n`,
    'utf8',
  );
}

export function locateSessionFileByRuntimeSessionId(conversationId, runtimeSessionId) {
  if (typeof runtimeSessionId !== 'string' || runtimeSessionId.length === 0) {
    throw new TypeError('locateSessionFileByRuntimeSessionId requires a runtimeSessionId');
  }
  try {
    const dir = getSessionDir(conversationId);
    if (!existsSync(dir)) return null;

    const matches = [];
    for (const file of readdirSync(dir).filter((name) => name.endsWith('.jsonl')).sort()) {
      const path = join(dir, file);
      const header = readSessionHeader(path);
      if (!header) continue;
      if (header.id === runtimeSessionId) {
        matches.push(path);
      }
    }

    if (matches.length > 1) {
      throw new PiSessionStaleError(
        `Pi session persistence for "${conversationId}" contains multiple session files for runtime ${runtimeSessionId}`,
        { conversationId },
      );
    }
    return matches[0] ?? null;
  } catch (error) {
    throw sanitizePiSessionError(
      error,
      `Pi session runtime lookup failed for "${conversationId}"`,
      conversationId,
    );
  }
}

export function materializeAdoptedSessionHeader(
  conversationId,
  { runtimeSessionId, cwd = process.cwd(), parentSession = null, timestamp = new Date().toISOString() } = {},
) {
  if (typeof runtimeSessionId !== 'string' || runtimeSessionId.length === 0) {
    throw new TypeError('materializeAdoptedSessionHeader requires a runtimeSessionId');
  }
  try {
    const resolvedCwd = resolvePath(cwd);
    const sessionDir = ensureSessionDir(conversationId);
    const existingPath = locateSessionFileByRuntimeSessionId(conversationId, runtimeSessionId);
    if (existingPath) {
      const existingHeader = readSessionHeader(existingPath);
      if (!existingHeader || resolvePath(existingHeader.cwd) !== resolvedCwd) {
        throw new PiSessionStaleError(
          `Pi session runtime ${runtimeSessionId} has an unexpected working directory for "${conversationId}"`,
          { conversationId },
        );
      }
      return existingPath;
    }

    const path = join(sessionDir, sessionFilename(timestamp, runtimeSessionId));
    const bytes = headerBytes({ runtimeSessionId, cwd: resolvedCwd, timestamp, parentSession });
    let fd;
    try {
      fd = openSync(path, 'wx', 0o600);
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
    const dirFd = openSync(sessionDir, 'r');
    try {
      fsyncSync(dirFd);
    } finally {
      closeSync(dirFd);
    }
    const header = readSessionHeader(path);
    if (!header || header.id !== runtimeSessionId || resolvePath(header.cwd) !== resolvedCwd) {
      throw new PiSessionStaleError(
        `Pi session header materialization failed for "${conversationId}"`,
        { conversationId },
      );
    }
    return path;
  } catch (error) {
    throw sanitizePiSessionError(
      error,
      `Pi session header materialization failed for "${conversationId}"`,
      conversationId,
    );
  }
}

// ---------------------------------------------------------------------------
// Core API
// ---------------------------------------------------------------------------

/**
 * Create a new Pi SessionManager or resume an existing one for a conversation.
 *
 * On first turn (no existing session files), creates a fresh SessionManager
 * with disk persistence. On subsequent turns, uses SessionManager.continueRecent()
 * to resume the most recent session in the conversation's directory.
 *
 * The returned SessionManager is cached in-memory for the duration of the query.
 * Call disposeSession() when the query completes.
 *
 * @param {string} conversationId - Orion conversation ID
 * @param {{ cwd?: string, isContinue?: boolean }} [opts]
 * @returns {SessionManager} The Pi SessionManager instance
 */
export function createOrResumeSession(conversationId, opts = {}) {
  const {
    cwd = process.cwd(),
    isContinue = false,
    runtimeSessionId = null,
  } = opts;
  const sessionDir = ensureSessionDir(conversationId);
  const logFn = defaultLog;

  // Check if there's an existing session to continue
  const hasExisting = hasSessionFiles(conversationId);

  let mgr;
  if (runtimeSessionId) {
    const exactPath = locateSessionFileByRuntimeSessionId(conversationId, runtimeSessionId);
    if (!exactPath) {
      throw new PiSessionStaleError(
        `Pi session runtime ${runtimeSessionId} is unavailable for "${conversationId}"`,
        { conversationId },
      );
    }
    const exactHeader = readSessionHeader(exactPath);
    const resolvedCwd = resolvePath(cwd);
    if (!exactHeader || resolvePath(exactHeader.cwd) !== resolvedCwd) {
      throw new PiSessionStaleError(
        `Pi session runtime ${runtimeSessionId} has an unexpected working directory for "${conversationId}"`,
        { conversationId },
      );
    }
    logFn(
      `[pi-session-manager] Opening exact runtime ${runtimeSessionId} for ${conversationId} at ${exactPath}`,
    );
    try {
      mgr = SessionManager.open(exactPath, sessionDir, resolvedCwd);
    } catch (error) {
      throw sanitizePiSessionError(
        error,
        `Pi session runtime ${runtimeSessionId} could not be reopened for "${conversationId}"`,
        conversationId,
      );
    }
  } else if (hasExisting) {
    // Resume or continue the most recent session in this conversation's directory
    logFn(`[pi-session-manager] Continuing session for ${conversationId} at ${sessionDir}`);
    mgr = SessionManager.continueRecent(cwd, sessionDir);
  } else {
    // First turn — create new persistent session
    logFn(`[pi-session-manager] Creating new session for ${conversationId} at ${sessionDir}`);
    mgr = SessionManager.create(cwd, sessionDir);
  }

  // Cache the session manager instance
  activeSessions.set(conversationId, mgr);
  return mgr;
}

/**
 * Check if a conversation has existing session files on disk.
 *
 * @param {string} conversationId
 * @returns {boolean}
 */
export function hasSessionFiles(conversationId) {
  const dir = getSessionDir(conversationId);
  if (!existsSync(dir)) return false;
  try {
    const files = readdirSync(dir);
    return files.some(f => f.endsWith('.jsonl'));
  } catch {
    return false;
  }
}

/**
 * #613 review: content-validating variant of `hasSessionFiles` for RECOVERY
 * gating. `hasSessionFiles` is a filename check only — a truncated/corrupt/
 * empty `.jsonl` counts as "persistence exists", which used to route a
 * damaged conversation past the SQLite reseed and into the Pi SDK's
 * `continueRecent`, which silently filters unparseable files and opens a
 * fresh EMPTY session (the exact #609 silent-amnesia symptom).
 *
 * Returns true only when the newest `.jsonl` carries a valid Pi session
 * header (the same bounded header read `probePiSession` applies). Returns
 * false — "treat as missing, reseed from the SQLite tail" — for both the
 * no-files case and the files-present-but-unusable case. Never throws for
 * corrupt persistence (unlike `probePiSession`, which is the loud
 * classifier for the resume path).
 *
 * A valid-header file with a corrupt TAIL still returns true: the Pi SDK
 * resumes it and drops malformed lines, which preserves strictly more
 * history than a reseed would.
 *
 * @param {string} conversationId
 * @returns {boolean}
 */
export function hasUsableSessionFiles(conversationId) {
  if (!hasSessionFiles(conversationId)) return false;
  try {
    const probe = probePiSession({ conversationId });
    return probe.valid;
  } catch (error) {
    if (error instanceof PiSessionStaleError) return false;
    // Namespaced ids (cron_/autopilot_/subagent_) never enter the probe;
    // for them filename presence remains the only available signal.
    if (error instanceof TypeError) return true;
    return false;
  }
}

/**
 * Spec 7 (B2 — Task 12): first-resume probe. Opens and validates the REAL
 * Pi session persistence for a conversation — filename existence alone is
 * explicitly insufficient (`hasSessionFiles`' any-`.jsonl` check does not
 * classify). Reads the most recent `.jsonl` (the same name-sorted pick the
 * rollback path uses; `continueRecent` resumes the same family) and
 * validates the Pi session header (`{type:'session', id: string}` — the
 * exact check the Pi SDK's own readSessionHeader applies).
 *
 * Classification (adaptation 6 — this probe is the single classifier while
 * the flag is off):
 * - no session files → `{ valid: false, runtimeSessionId: null }`
 * - valid header      → `{ valid: true, runtimeSessionId: header.id,
 *                          matchesCandidate }` (the REAL id always wins —
 *   a stale DB candidate is reported via `matchesCandidate: false`, never
 *   discarded silently)
 * - files present but no valid header → throws `PiSessionStaleError`
 *   (`PI_SESSION_STALE`) — invalid persistence must fail loud, not resume.
 *
 * Background/child namespaced ids (`cron_`/`autopilot_`/`subagent_`) never
 * enter the probe (M8) — they never had legacy (removed) Claude SDK transcripts; the host
 * namespace guard owns their identity.
 *
 * @param {{ conversationId: string, candidateSessionId?: string|null }} params
 * @returns {{ valid: boolean, runtimeSessionId: string|null, matchesCandidate: boolean|null }}
 */
export function probePiSession({ conversationId, candidateSessionId = null } = {}) {
  if (!conversationId || typeof conversationId !== 'string') {
    throw new TypeError('probePiSession requires a conversationId');
  }
  if (/^(cron|autopilot|subagent)_/.test(conversationId)) {
    throw new TypeError(
      `probePiSession: background/child-namespaced conversation ids never enter the resume probe ("${conversationId}")`,
    );
  }
  const dir = getSessionDir(conversationId);
  let files = [];
  try {
    if (existsSync(dir)) {
      files = readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort();
    }
  } catch {
    files = [];
  }
  if (files.length === 0) {
    return { valid: false, runtimeSessionId: null, matchesCandidate: null };
  }

  // Most recent session file (name-sorted, same pick as rollbackLastFailedTurn).
  const target = join(dir, files[files.length - 1]);
  let header = null;
  try {
    // Spec 7 (F9): BOUNDED header read — probe cost must not grow with the
    // transcript. Mirrors the Pi SDK's own readSessionHeader (fd read of a
    // fixed prefix); a first line exceeding the bound is invalid persistence.
    const fd = openSync(target, 'r');
    let firstLine;
    try {
      const buffer = Buffer.alloc(4096);
      const bytesRead = readSync(fd, buffer, 0, 4096, 0);
      const chunk = buffer.toString('utf8', 0, bytesRead);
      const newlineIdx = chunk.indexOf('\n');
      firstLine = newlineIdx >= 0 ? chunk.slice(0, newlineIdx) : null;
    } finally {
      closeSync(fd);
    }
    if (firstLine) {
      const parsed = JSON.parse(firstLine);
      if (parsed?.type === 'session' && typeof parsed.id === 'string') {
        header = parsed;
      }
    }
  } catch {
    header = null;
  }
  if (!header) {
    // Lazy import avoided: pi-errors is a leaf, safe as a static import —
    // but this module predates it; keep the require-shaped dynamic import
    // out and throw the typed class from the shared registry.
    throw new PiSessionStaleError(
      `Pi session persistence for "${conversationId}" is not a valid Pi session (no parseable session header in ${files[files.length - 1]})`,
      { conversationId },
    );
  }
  return {
    valid: true,
    runtimeSessionId: header.id,
    matchesCandidate: candidateSessionId == null ? null : header.id === candidateSessionId,
  };
}

/**
 * Locate and fully validate the most recent persisted Pi session.
 * Unlike `probePiSession`, this path reads the complete JSONL because lineage
 * cloning must fail closed on corruption anywhere in the source transcript.
 *
 * @param {{ conversationId: string, candidateSessionId?: string|null }} params
 * @returns {{ found: false, path: null, header: null, runtimeSessionId: null } |
 *   { found: true, path: string, header: object, runtimeSessionId: string }}
 */
export function locatePiSession({ conversationId, candidateSessionId = null } = {}) {
  if (!conversationId || typeof conversationId !== 'string') {
    throw new TypeError('locatePiSession requires a conversationId');
  }
  const dir = getSessionDir(conversationId);
  const files = existsSync(dir)
    ? readdirSync(dir).filter((file) => file.endsWith('.jsonl')).sort()
    : [];
  if (files.length === 0) {
    return { found: false, path: null, header: null, runtimeSessionId: null };
  }

  const path = join(dir, files[files.length - 1]);
  let entries;
  try {
    const raw = readFileSync(path, 'utf8');
    const lines = raw.split('\n').filter((line) => line.length > 0);
    entries = lines.map((line) => JSON.parse(line));
  } catch (error) {
    throw new PiSessionStaleError(
      `Pi session persistence for "${conversationId}" is corrupt`,
      { conversationId, cause: error },
    );
  }
  const header = entries[0];
  if (
    !header ||
    header.type !== 'session' ||
    typeof header.id !== 'string' ||
    header.id.length === 0
  ) {
    throw new PiSessionStaleError(
      `Pi session persistence for "${conversationId}" has no valid leading session header`,
      { conversationId },
    );
  }
  if (candidateSessionId != null && header.id !== candidateSessionId) {
    throw new PiSessionStaleError(
      `Pi session persistence for "${conversationId}" does not match its runtime identity`,
      { conversationId },
    );
  }
  return { found: true, path, header, runtimeSessionId: header.id };
}

/**
 * Get the in-memory cached SessionManager for a conversation.
 * Returns null if no active session exists.
 *
 * @param {string} conversationId
 * @returns {SessionManager|null}
 */
export function getActiveSession(conversationId) {
  return activeSessions.get(conversationId) || null;
}

/**
 * Dispose the in-memory SessionManager reference for a conversation.
 * Does NOT delete session files (they persist for future turns).
 *
 * @param {string} conversationId
 */
export function disposeSession(conversationId) {
  activeSessions.delete(conversationId);
  defaultLog(`[pi-session-manager] Disposed in-memory session for ${conversationId}`);
}

/**
 * Delete all session files and in-memory state for a conversation.
 * Called when a conversation is deleted.
 *
 * @param {string} conversationId
 */
export function deleteSession(conversationId) {
  // Remove in-memory reference
  activeSessions.delete(conversationId);

  // IMPL-6 (re-homed by Spec 5 M14): remove the live AgentSession via the
  // host — the SOLE sanctioned pi-live-session-cache caller. F7: a host
  // load failure means the eviction was SKIPPED — log it, never swallow.
  try {
    import('./pi-session-host.mjs').then(({ evictPiSession }) => {
      evictPiSession(conversationId, 'conversation_deleted');
    }).catch((err) => {
      console.error(
        `[pi-session-host:evict] conversation-delete eviction skipped for ${conversationId} — host import failed: ${err?.message ?? err}`,
      );
    });
  } catch (err) {
    console.error(
      `[pi-session-host:evict] conversation-delete eviction skipped for ${conversationId}: ${err?.message ?? err}`,
    );
  }

  // Remove session directory and all files
  const dir = getSessionDir(conversationId);
  try {
    if (existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
      defaultLog(`[pi-session-manager] Deleted session files for ${conversationId}`);
    }
  } catch (err) {
    defaultLog(`[pi-session-manager] Failed to delete session dir for ${conversationId}: ${err?.message}`);
  }
}

// ---------------------------------------------------------------------------
// Failed-turn rollback
// ---------------------------------------------------------------------------

/**
 * Roll back the last failed turn from the on-disk Pi session JSONL.
 *
 * Pi SDK appends every message to the session log immediately, including
 * assistant turns that errored with empty content (stopReason='error',
 * content=[]). When the user retries the same conversation, `continueRecent`
 * replays this `[user, assistant:empty-error]` pair plus the new user
 * message — Gemini's chat API collapses two consecutive user messages
 * (separated by an empty assistant turn) into one concatenated string,
 * e.g. "hey"+"hey"="heyhey". This corrupts input context and wastes tokens
 * on every retry.
 *
 * Restores transactional semantics: a failed turn leaves no residue.
 *
 * Criteria for rollback (conservative — preserves real content):
 *   - Last assistant message has stopReason==='error'
 *   - Last assistant message has empty content array
 *   - A preceding user message exists (no orphaned assistant rollback)
 *
 * MUST be called AFTER disposeSession() — Pi SDK should not be holding the
 * file open. Pi SDK reads JSONL fresh on the next continueRecent(), so the
 * truncation takes effect for the next user retry.
 *
 * @param {string} conversationId
 * @param {function} [logFn=defaultLog]
 * @returns {{ ok: boolean, reason?: string, removed?: number }}
 */
export function rollbackLastFailedTurn(conversationId, logFn = defaultLog) {
  if (!conversationId) return { ok: false, reason: 'no_conversation_id' };
  let dir;
  try {
    dir = getSessionDir(conversationId);
  } catch (err) {
    return { ok: false, reason: `invalid_conversation_id: ${err?.message}` };
  }
  if (!existsSync(dir)) return { ok: false, reason: 'no_session_dir' };

  let files;
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort();
  } catch (err) {
    return { ok: false, reason: `readdir_failed: ${err?.message}` };
  }
  if (files.length === 0) return { ok: false, reason: 'no_jsonl' };

  // Most recent JSONL — Pi names files by ISO timestamp so lexicographic sort
  // puts the newest last.
  const filePath = join(dir, files[files.length - 1]);
  let raw;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (err) {
    return { ok: false, reason: `read_failed: ${err?.message}` };
  }

  const lines = raw.split('\n').filter((l) => l.length > 0);
  if (lines.length === 0) return { ok: false, reason: 'empty_jsonl' };

  // Locate the trailing assistant message.
  let assistantIdx = -1;
  let assistantEntry = null;
  for (let i = lines.length - 1; i >= 0; i--) {
    let entry;
    try { entry = JSON.parse(lines[i]); } catch { continue; }
    if (entry.type === 'message' && entry.message?.role === 'assistant') {
      assistantIdx = i;
      assistantEntry = entry;
      break;
    }
    // If the trailing message is a user (no assistant after it yet), there's
    // nothing to roll back — caller likely got here in a weird state.
    if (entry.type === 'message' && entry.message?.role === 'user') {
      return { ok: false, reason: 'trailing_user_no_assistant' };
    }
  }
  if (assistantIdx < 0) return { ok: false, reason: 'no_assistant_msg' };

  const msg = assistantEntry.message;
  const isErrored = msg?.stopReason === 'error';
  const hasContent = Array.isArray(msg?.content) && msg.content.length > 0;
  if (!isErrored || hasContent) {
    return { ok: false, reason: 'assistant_not_empty_error' };
  }

  // Walk back to the immediately preceding user message.
  let userIdx = -1;
  for (let i = assistantIdx - 1; i >= 0; i--) {
    let e;
    try { e = JSON.parse(lines[i]); } catch { continue; }
    if (e.type !== 'message') continue;
    if (e.message?.role === 'user') {
      userIdx = i;
      break;
    }
    // Crossing another assistant before finding a user means the structure is
    // unexpected; bail out without modifying the file.
    if (e.message?.role === 'assistant') {
      return { ok: false, reason: 'no_paired_user_msg' };
    }
  }
  if (userIdx < 0) return { ok: false, reason: 'no_user_before_assistant' };

  // Truncate from userIdx onward (also drops anything between user and
  // assistant — typically nothing, but defensive).
  const kept = lines.slice(0, userIdx);
  const newRaw = kept.length > 0 ? kept.join('\n') + '\n' : '';
  try {
    writeFileSync(filePath, newRaw);
  } catch (err) {
    return { ok: false, reason: `write_failed: ${err?.message}` };
  }

  const removed = lines.length - userIdx;
  logFn(`[pi-session-manager] Rolled back failed turn: removed ${removed} JSONL lines from ${filePath}`);
  return { ok: true, removed };
}

// ---------------------------------------------------------------------------
// Cross-engine context injection
// ---------------------------------------------------------------------------

/**
 * Build a context preamble from prior conversation history for cross-engine
 * continuity (Claude -> Pi switch).
 *
 * Takes an array of prior conversation turns and formats them as a compact
 * context block suitable for injection into the Pi system prompt.
 *
 * IMPL-006 NOTE: Since IMPL-006 (2026-05-27), this function is the FALLBACK
 * cross-engine formatter. `run-pi-engine.mjs::runPiEngineFresh` prefers the
 * structured continuity store rendered via `formatContinuityPrompt(record,
 * { mode: 'pi-cross-engine' })` when a continuity root is wired (IMPL-008+).
 * This formatter remains the safety net for environments without structured
 * continuity AND for any future caller that has only turn arrays to work with.
 *
 * Behavior is UNCHANGED from pre-IMPL-006 — IMPL-006 does not alter this
 * function's body. See `tests/unit/sidecar/engine/pi-session-manager.spec.ts`
 * smoke tests under "buildCrossEngineContext (legacy fallback — IMPL-006)" for
 * the regression contract.
 *
 * @param {Array<{role: string, content: string, tools?: Array}>} turns
 *   Array of conversation turns from conversation-context or frontend.
 *   Each turn has `role` ('user' | 'assistant') and `content`.
 * @param {{ recoverySeed?: boolean }} [options]
 *   `recoverySeed: true` renders with PI_RECOVERY_SEED_BUDGET and, when over
 *   budget, drops the OLDEST messages first. The default (omitted) output is
 *   the hashed contract rendering and must not change.
 * @returns {string|null} Formatted context string, or null if no turns.
 */
export function buildCrossEngineContext(turns, { recoverySeed = false } = {}) {
  if (!turns || turns.length === 0) return null;

  const budget = recoverySeed
    ? PI_RECOVERY_SEED_BUDGET
    : PI_CROSS_ENGINE_CONTEXT_CONTRACT;

  // Take the most recent turns (up to MAX_HISTORY_TURNS pairs)
  const recentTurns = turns.slice(-budget.maxRecentMessages);

  const header = [
    '',
    '---',
    'PREVIOUS CONVERSATION CONTEXT',
    'This conversation was started with a different AI model. Below is a summary of the prior exchange.',
    'Continue naturally, building on what was discussed.',
    '---',
    '',
  ];

  let turnBlocks = recentTurns.map((turn) => {
    const role = turn.role === 'user' ? 'User' : 'Assistant';
    const content = truncateContent(
      turn.content,
      budget.maxContentCharactersPerMessage,
    );
    const block = [`[${role}]: ${content}`];

    // Include brief tool usage summary if present
    if (turn.tools && turn.tools.length > 0) {
      for (const t of turn.tools) {
        const status = t.isError ? 'ERROR' : 'OK';
        block.push(`  - Tool: ${t.name} [${status}]`);
      }
    }
    block.push('');
    return block;
  });

  const assemble = (blocks) =>
    [
      ...header,
      ...blocks.flat(),
      '---',
      `(${blocks.length} messages from prior conversation context)`,
      '---',
    ].join('\n');

  let result = assemble(turnBlocks);
  if (recoverySeed) {
    // Over budget: shed the oldest messages, never the newest.
    while (result.length > budget.maxRenderedCharacters && turnBlocks.length > 1) {
      turnBlocks = turnBlocks.slice(1);
      result = assemble(turnBlocks);
    }
  }

  if (result.length > budget.maxRenderedCharacters) {
    const truncated = result.slice(
      0,
      budget.maxRenderedCharacters,
    );
    const lastNewline = truncated.lastIndexOf('\n');
    return (
      (lastNewline > 0 ? truncated.slice(0, lastNewline) : truncated) +
      `\n${PI_CROSS_ENGINE_CONTEXT_CONTRACT.renderedTruncationSuffix}`
    );
  }
  return result;
}

// ---------------------------------------------------------------------------
// Cleanup
// ---------------------------------------------------------------------------
// #609 (owner decision 2026-08-19): the 7-day `cleanupStaleSessions` boot sweep
// was DELETED. Conversation JSONL is permanent — SQLite keeps the messages
// forever, and deleting the transcript silently emptied the model's memory of
// any chat idle >7 days (FM-C). Session directories are removed only for a
// user-initiated conversation delete — the LIVE implementation is Rust-side
// (`cleanup_conversation_files` in commands/conversation/crud.rs, which runs
// after `delete_conversation` kills this sidecar; the in-process `deleteSession`
// above covers the same surface but nothing sends its `cleanup_conversation`
// stdin command) — plus the snapshot-scoped legacy-conversion failure
// rollback in sessions/legacy-session-bridge.mjs, which only ever removes
// persistence the failed attempt itself created, and the lineage bridge's
// owned-stage cleanup (`removeOwnedStage` in sessions/pi-lineage-bridge.mjs),
// which removes the fork/merge staging dir it created and an empty target
// dir only when the same attempt created it. Contract:
// docs/architecture/conversation-storage.md.

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function truncateContent(str, maxLen) {
  if (!str || str.length <= maxLen) return str || '';
  return str.slice(0, maxLen) + PI_CROSS_ENGINE_CONTEXT_CONTRACT.contentTruncationSuffix;
}

// ---------------------------------------------------------------------------
// Test-only helpers
// ---------------------------------------------------------------------------

/**
 * Reset all in-memory state. Used by tests only.
 * @private
 */
export function _reset() {
  activeSessions.clear();
}

/**
 * Get the count of active sessions. Used by tests only.
 * @private
 */
export function _activeCount() {
  return activeSessions.size;
}
