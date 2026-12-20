/**
 * CCW CLI Execution State
 * JSON-file persistence for CLI execution records.
 * Vault-aware: stores in .orion/ccw/executions/{id}.json
 *
 * Simplified port of CCW cli-executor-state.ts (no SQLite for C1).
 * Uses flat JSON files in .orion/ccw/executions/ instead of a database.
 *
 * @typedef {Object} ExecutionRecord
 * @property {string} id - Execution ID (e.g., gem-143022-x7k2)
 * @property {string} timestamp - ISO timestamp
 * @property {string} tool - CLI tool name (gemini, qwen, etc.)
 * @property {string} [model] - Model used
 * @property {string} mode - Execution mode (analysis, write, auto)
 * @property {string} prompt - User prompt
 * @property {'success'|'error'|'timeout'} status
 * @property {number|null} exitCode
 * @property {number} durationMs
 * @property {{stdout: string, stderr: string, truncated: boolean}} output
 * @property {string} [nativeSessionId] - CLI-native session ID (e.g., Claude emits in 'system' event)
 * @property {string} [dir] - Working directory used for execution
 */

import { join } from 'path';
import { existsSync, readFileSync, writeFileSync, readdirSync, unlinkSync, mkdirSync } from 'fs';
import { getOrionHome, requireVaultRoot } from '../../lib/paths.mjs';

// ── ID Prefix Map ────────────────────────────────────────────────────

const ID_PREFIX_MAP = {
  gemini: 'gem',
  qwen: 'qwn',
  codex: 'cdx',
  claude: 'cld',
  opencode: 'opc',
};

// ── Path Helpers ─────────────────────────────────────────────────────

/**
 * Get the executions directory path (for READ operations).
 * Falls back to ~/Orion/ when no vault is active.
 * @returns {string}
 */
export function getExecutionsDir() {
  return join(getOrionHome(), '.orion', 'ccw', 'executions');
}

/**
 * Get the executions directory path for WRITE operations.
 * Returns null when no vault is active.
 * @returns {string|null}
 */
function getExecutionsDirForWrite() {
  const vaultRoot = requireVaultRoot();
  if (!vaultRoot) return null;
  return join(vaultRoot, '.orion', 'ccw', 'executions');
}

/**
 * Create the executions directory if it doesn't exist.
 * Uses requireVaultRoot() — returns false when no vault is active.
 * @returns {boolean} true if directory exists/was created, false if no vault
 */
export function ensureExecutionsDir() {
  const dir = getExecutionsDirForWrite();
  if (!dir) return false;
  mkdirSync(dir, { recursive: true });
  return true;
}

// ── ID Generation ────────────────────────────────────────────────────

/**
 * Generate a human-readable execution ID.
 * Format: {prefix}-{HHmmss}-{rand4}
 *
 * Prefix map: gemini->gem, qwen->qwn, codex->cdx, claude->cld, opencode->opc.
 * Unknown tools get the first 3 characters as prefix.
 *
 * @param {string} tool - CLI tool name
 * @returns {string} Execution ID
 */
export function generateExecutionId(tool) {
  const prefix = ID_PREFIX_MAP[tool] || tool.slice(0, 3);
  const now = new Date();
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()]
    .map(n => String(n).padStart(2, '0'))
    .join('');
  const rand = Math.random().toString(36).slice(2, 6);
  return `${prefix}-${time}-${rand}`;
}

// ── CRUD Operations ──────────────────────────────────────────────────

/**
 * Save an execution record as a JSON file.
 * Uses requireVaultRoot() — silently skips if no vault is active.
 *
 * @param {ExecutionRecord} record
 * @returns {boolean} true if saved, false if no vault or write failed
 */
export function saveExecution(record) {
  const dir = getExecutionsDirForWrite();
  if (!dir) return false;

  try {
    mkdirSync(dir, { recursive: true });
    const filePath = join(dir, `${record.id}.json`);
    writeFileSync(filePath, JSON.stringify(record, null, 2), 'utf-8');
    return true;
  } catch {
    return false;
  }
}

/**
 * Load an execution record by ID.
 *
 * @param {string} executionId
 * @returns {ExecutionRecord|null}
 */
export function getExecution(executionId) {
  const dir = getExecutionsDir();
  const filePath = join(dir, `${executionId}.json`);

  if (!existsSync(filePath)) return null;

  try {
    const raw = readFileSync(filePath, 'utf-8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * List execution records, sorted by timestamp (newest first).
 *
 * @param {Object} [options]
 * @param {number} [options.limit] - Maximum number of records to return
 * @param {string} [options.tool] - Filter by CLI tool name
 * @param {'success'|'error'|'timeout'} [options.status] - Filter by status
 * @returns {ExecutionRecord[]}
 */
export function listExecutions(options = {}) {
  const { limit, tool, status } = options;
  const dir = getExecutionsDir();

  if (!existsSync(dir)) return [];

  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }

  /** @type {ExecutionRecord[]} */
  const records = [];

  for (const entry of entries) {
    if (!entry.endsWith('.json')) continue;

    const filePath = join(dir, entry);
    try {
      const raw = readFileSync(filePath, 'utf-8');
      const record = JSON.parse(raw);
      records.push(record);
    } catch {
      // Skip corrupted or unreadable files
      continue;
    }
  }

  // Apply filters
  let filtered = records;

  if (tool) {
    filtered = filtered.filter(r => r.tool === tool);
  }
  if (status) {
    filtered = filtered.filter(r => r.status === status);
  }

  // Sort by timestamp descending (newest first)
  filtered.sort((a, b) => {
    const ta = new Date(a.timestamp).getTime();
    const tb = new Date(b.timestamp).getTime();
    return tb - ta;
  });

  // Apply limit
  if (limit && limit > 0) {
    return filtered.slice(0, limit);
  }

  return filtered;
}

/**
 * Delete an execution record by ID.
 *
 * @param {string} executionId
 * @returns {boolean} true if deleted, false if not found
 */
export function deleteExecution(executionId) {
  const dir = getExecutionsDir();
  const filePath = join(dir, `${executionId}.json`);

  if (!existsSync(filePath)) return false;

  try {
    unlinkSync(filePath);
    return true;
  } catch {
    return false;
  }
}

// ── Conversation Models ─────────────────────────────────────────────
//
// Multi-turn conversation persistence, parallel to ExecutionRecord.
// Stored in .orion/ccw/conversations/{id}.json
//
// @typedef {Object} ConversationTurn
// @property {number} turn - Turn number (1-based)
// @property {string} prompt - User prompt for this turn
// @property {Object} output - Turn output
// @property {string} output.stdout - Raw stdout
// @property {string} [output.stdout_full] - Full untruncated stdout
// @property {Array} [output.structured] - Parsed CliOutputUnit array from output-converter
// @property {string} timestamp - ISO timestamp
// @property {'success'|'error'|'timeout'} [status] - Turn outcome
// @property {number} [duration_ms] - Turn duration in ms
//
// @typedef {Object} ConversationRecord
// @property {string} id - Conversation ID (matches execution ID)
// @property {string} tool - CLI tool name
// @property {ConversationTurn[]} turns - Conversation turns
// @property {string} created - ISO timestamp of first turn
// @property {string} updated - ISO timestamp of latest turn

// ── Conversation Path Helpers ───────────────────────────────────────

/**
 * Get the conversations directory path (for READ operations).
 * Falls back to ~/Orion/ when no vault is active.
 * @returns {string}
 */
export function getConversationsDir() {
  return join(getOrionHome(), '.orion', 'ccw', 'conversations');
}

/**
 * Get the conversations directory path for WRITE operations.
 * Returns null when no vault is active.
 * @returns {string|null}
 */
export function getConversationsDirForWrite() {
  const vaultRoot = requireVaultRoot();
  if (!vaultRoot) return null;
  return join(vaultRoot, '.orion', 'ccw', 'conversations');
}

// ── Conversation CRUD ───────────────────────────────────────────────

/**
 * Save a conversation record as a JSON file.
 * Uses requireVaultRoot() — silently skips if no vault is active.
 *
 * @param {ConversationRecord} record
 * @returns {boolean} true if saved, false if no vault or write failed
 */
export function saveConversation(record) {
  const dir = getConversationsDirForWrite();
  if (!dir) return false;

  try {
    mkdirSync(dir, { recursive: true });
    const filePath = join(dir, `${record.id}.json`);
    writeFileSync(filePath, JSON.stringify(record, null, 2), 'utf-8');
    return true;
  } catch {
    return false;
  }
}

/**
 * Load a conversation record by ID.
 *
 * @param {string} conversationId
 * @returns {ConversationRecord|null}
 */
export function loadConversation(conversationId) {
  const dir = getConversationsDir();
  const filePath = join(dir, `${conversationId}.json`);

  if (!existsSync(filePath)) return null;

  try {
    const raw = readFileSync(filePath, 'utf-8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Append a turn to an existing conversation.
 * If no conversation exists, auto-creates one using the execution record for metadata.
 * Returns the updated conversation record, or null on failure.
 *
 * @param {string} id - Conversation/execution ID
 * @param {ConversationTurn} turn - Turn to append
 * @returns {ConversationRecord|null}
 */
export function appendTurn(id, turn) {
  // Require vault for write
  if (!getConversationsDirForWrite()) return null;

  let conversation = loadConversation(id);

  if (!conversation) {
    // Auto-create from execution record metadata
    const execution = getExecution(id);
    if (!execution) return null;

    const now = turn.timestamp || new Date().toISOString();
    conversation = {
      id,
      tool: execution.tool,
      turns: [],
      created: now,
      updated: now,
    };
  }

  // Auto-assign turn number (1-based) if not set or 0
  if (!turn.turn) {
    turn.turn = conversation.turns.length + 1;
  }
  conversation.turns.push(turn);
  conversation.updated = turn.timestamp || new Date().toISOString();

  const saved = saveConversation(conversation);
  return saved ? conversation : null;
}

/**
 * Bridge: get the native CLI session ID for a CCW execution.
 * Loads the execution record and returns its nativeSessionId field.
 *
 * @param {string} ccwId - CCW execution ID
 * @returns {string|null} Native session ID, or null if not found
 */
export function getNativeSessionId(ccwId) {
  const execution = getExecution(ccwId);
  if (!execution) return null;
  return execution.nativeSessionId || null;
}
