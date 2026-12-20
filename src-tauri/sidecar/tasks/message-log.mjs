/**
 * Task Run Message Log — persistent event log keyed by (task_run_id, seq).
 *
 * Every streamed SDK event during a run is appended here so transcripts
 * survive sidecar reloads and can be re-played to the UI from disk.
 *
 * Part of Multica backend port (IMPL-001, plan §5 Phase 1).
 *
 * Key invariants:
 *   • seq is monotonic and gap-free per task_run_id (UNIQUE (task_run_id, seq)
 *     constraint from migration 0045 plus a per-run in-memory allocator).
 *   • Appends are batched and flushed every 50ms (or on shutdown()), reducing
 *     DB write load on chatty tool streams (pre-mortem risk #5).
 *   • All string payloads (input_json, output_json, content) are scrubbed via
 *     events/redact.mjs before persist.
 *   • type MUST be one of the 5 values the migration's CHECK allows:
 *     tool_use, tool_result, thinking, text, error.
 *
 * Public API:
 *   appendMessage({ taskRunId, type, tool, input, output, content, isError })
 *     → { seq, id } (returns synchronously once the seq is allocated)
 *   flush()                    — force a flush NOW
 *   shutdown()                 — flush + stop the interval timer
 *   getMessages(taskRunId, { limit, afterSeq }) — read helper for tests
 */

import { createRequire } from "module";
import { randomBytes } from "crypto";
import { scrub, scrubToJson } from "../events/redact.mjs";
import { publish as publishEvent } from "../events/bus.mjs";

const _require = createRequire(import.meta.url);

/** Safe publish wrapper — never let a bus failure break an append. */
function _publishSafe(topic, payload) {
  try {
    publishEvent(topic, payload);
  } catch {
    /* swallow — bus.mjs already panic-isolates subscribers */
  }
}

/** @type {Set<'tool_use' | 'tool_result' | 'thinking' | 'text' | 'error'>} */
const VALID_TYPES = new Set([
  "tool_use",
  "tool_result",
  "thinking",
  "text",
  "error",
]);

const FLUSH_INTERVAL_MS = 50;

/**
 * Per-run seq allocator. Key is taskRunId. Value is the highest seq already
 * allocated (initialized from DB on first use). Atomic-by-nature because
 * Node.js has a single JS thread — read+update is never preempted.
 *
 * @type {Map<string, number>}
 */
const _seqByRun = new Map();

/**
 * Pending-write buffer. Drained by flush().
 * @type {Array<object>}
 */
let _pending = [];

/** @type {ReturnType<typeof setInterval> | null} */
let _flushTimer = null;

/** @type {string | null} */
let _dbPathOverride = null;

/** @type {(msg: string) => void} */
let _log = () => {};

/**
 * Configure the log. Idempotent — safe to call on every sidecar startup.
 *
 * @param {object} opts
 * @param {string} [opts.dbPath]
 * @param {(msg: string) => void} [opts.log]
 * @param {number} [opts.flushIntervalMs=50]
 */
export function configure(opts = {}) {
  if (opts.dbPath) _dbPathOverride = opts.dbPath;
  if (typeof opts.log === "function") _log = opts.log;
  const interval = opts.flushIntervalMs ?? FLUSH_INTERVAL_MS;

  if (_flushTimer) clearInterval(_flushTimer);
  _flushTimer = setInterval(() => {
    try {
      flush();
    } catch (err) {
      _log(`[message-log] periodic flush threw: ${err?.message ?? err}`);
    }
  }, interval);
  // Don't keep the event loop alive for this alone.
  if (typeof _flushTimer?.unref === "function") _flushTimer.unref();
}

/**
 * @param {string} [explicitPath]
 */
function openDb(explicitPath) {
  const dbPath = explicitPath || _dbPathOverride || process.env.ORION_DB_PATH;
  if (!dbPath) return null;
  try {
    const { DatabaseSync } = _require("node:sqlite");
    const db = new DatabaseSync(dbPath);
    try {
      db.exec("PRAGMA foreign_keys = ON");
    } catch {
      /* non-fatal */
    }
    return db;
  } catch {
    return null;
  }
}

/**
 * Return the current highest seq for a task_run. Lazily populated by reading
 * from DB on first access so we survive sidecar restarts mid-run.
 *
 * @param {string} taskRunId
 */
function nextSeq(taskRunId) {
  let current = _seqByRun.get(taskRunId);
  if (current === undefined) {
    // Initialize from DB — necessary when sidecar restarts mid-run.
    const db = openDb();
    if (db) {
      try {
        const row = db
          .prepare(
            "SELECT MAX(seq) AS maxSeq FROM task_run_messages WHERE task_run_id = ?",
          )
          .get(taskRunId);
        current = Number(row?.maxSeq || 0);
      } catch {
        current = 0;
      } finally {
        try {
          db.close();
        } catch {
          /* ignore */
        }
      }
    } else {
      current = 0;
    }
  }
  const next = (current || 0) + 1;
  _seqByRun.set(taskRunId, next);
  return next;
}

/**
 * @returns {string}
 */
function newMessageId() {
  return `msg_${Date.now()}_${randomBytes(6).toString("hex")}`;
}

/**
 * Append a message. Returns synchronously once the seq is allocated; the DB
 * write happens on the next flush (≤50ms later).
 *
 * @param {object} params
 * @param {string} params.taskRunId - REQUIRED. FK to para_task_runs(id).
 * @param {'tool_use' | 'tool_result' | 'thinking' | 'text' | 'error'} params.type
 * @param {string} [params.tool] - Tool name when type = tool_use / tool_result.
 * @param {unknown} [params.input] - Tool input (any JSON).
 * @param {unknown} [params.output] - Tool output (any JSON).
 * @param {string} [params.content] - Body for thinking / text / error events.
 * @param {boolean} [params.isError=false]
 * @returns {{ id: string, seq: number }}
 */
export function appendMessage(params) {
  if (!params || typeof params !== "object") {
    throw new Error("appendMessage: params object is required");
  }
  const { taskRunId, type, tool, input, output, content, isError } = params;
  if (!taskRunId || typeof taskRunId !== "string") {
    throw new Error("appendMessage: taskRunId is required");
  }
  if (!VALID_TYPES.has(type)) {
    throw new Error(
      `appendMessage: invalid type "${type}" (allowed: ${Array.from(VALID_TYPES).join(", ")})`,
    );
  }

  const seq = nextSeq(taskRunId);
  const id = newMessageId();

  const inputJson = scrubToJson(input);
  const outputJson = scrubToJson(output);
  const scrubbedContent =
    typeof content === "string" && content.length > 0 ? scrub(content) : null;

  _pending.push({
    id,
    taskRunId,
    seq,
    type,
    tool: typeof tool === "string" ? tool : null,
    inputJson,
    outputJson,
    content: scrubbedContent,
    isError: isError ? 1 : 0,
  });

  // IMPL-002: Publish HIGH-frequency event. The Rust routing.rs enqueues
  // into a per-run 50ms buffer and emits a single batched
  // `orion://taskRun/messageAppended` per run_id per tick (pre-mortem #5).
  _publishSafe("taskRunMessageAppended", {
    runId: taskRunId,
    seq,
    type,
    tool: typeof tool === "string" ? tool : null,
    inputJson,
    outputJson,
    content: scrubbedContent,
    isError: Boolean(isError),
    createdAt: new Date().toISOString(),
  });

  return { id, seq };
}

/**
 * Drain the pending buffer into the DB in a single transaction.
 * Silently no-ops when there is nothing to write.
 *
 * @returns {number} rows written
 */
export function flush() {
  if (_pending.length === 0) return 0;

  const batch = _pending;
  _pending = [];

  const db = openDb();
  if (!db) {
    // No DB available — drop the batch to avoid unbounded memory growth.
    _log(`[message-log] flush dropped ${batch.length} rows (DB unavailable)`);
    return 0;
  }

  let written = 0;
  try {
    const insert = db.prepare(
      `INSERT INTO task_run_messages (
          id, task_run_id, seq, type, tool, input_json, output_json, content, is_error
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    db.exec("BEGIN");
    try {
      for (const row of batch) {
        try {
          insert.run(
            row.id,
            row.taskRunId,
            row.seq,
            row.type,
            row.tool,
            row.inputJson,
            row.outputJson,
            row.content,
            row.isError,
          );
          written++;
        } catch (err) {
          // UNIQUE(task_run_id, seq) collision should be unreachable given the
          // per-run allocator, but if it ever happens, log and skip — never
          // let one bad row kill the whole batch.
          _log(
            `[message-log] insert failed for run=${row.taskRunId} seq=${row.seq}: ${err?.message ?? err}`,
          );
        }
      }
      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        /* ignore */
      }
      _log(`[message-log] flush transaction failed: ${err?.message ?? err}`);
    }
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
  return written;
}

/**
 * Shutdown hook — flush remaining rows and cancel the timer.
 * Safe to call multiple times.
 */
export function shutdown() {
  if (_flushTimer) {
    clearInterval(_flushTimer);
    _flushTimer = null;
  }
  try {
    flush();
  } catch (err) {
    _log(`[message-log] shutdown flush threw: ${err?.message ?? err}`);
  }
}

/**
 * Remove cached seq state for a run. Useful when the run is fully terminated
 * to keep the Map bounded.
 *
 * @param {string} taskRunId
 */
export function forgetRun(taskRunId) {
  _seqByRun.delete(taskRunId);
}

/**
 * Read messages for a run. Flushes pending writes first so callers always see
 * a consistent view.
 *
 * @param {string} taskRunId
 * @param {object} [opts]
 * @param {number} [opts.limit=500]
 * @param {number} [opts.afterSeq=0]
 */
export function getMessages(taskRunId, opts = {}) {
  flush();
  const db = openDb();
  if (!db) return [];
  try {
    const limit = Number.isFinite(opts.limit) ? Number(opts.limit) : 500;
    const afterSeq = Number.isFinite(opts.afterSeq) ? Number(opts.afterSeq) : 0;
    return db
      .prepare(
        `SELECT id, task_run_id AS taskRunId, seq, type, tool,
                input_json AS inputJson, output_json AS outputJson,
                content, is_error AS isError, created_at AS createdAt
           FROM task_run_messages
          WHERE task_run_id = ? AND seq > ?
          ORDER BY seq ASC
          LIMIT ?`,
      )
      .all(taskRunId, afterSeq, limit);
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
}

export const _internals = {
  VALID_TYPES,
  FLUSH_INTERVAL_MS,
  _seqByRun,
  _getPendingSize: () => _pending.length,
  _setDbPath: (/** @type {string | null} */ p) => {
    _dbPathOverride = p;
  },
  _resetState: () => {
    _seqByRun.clear();
    _pending = [];
    if (_flushTimer) {
      clearInterval(_flushTimer);
      _flushTimer = null;
    }
  },
};
