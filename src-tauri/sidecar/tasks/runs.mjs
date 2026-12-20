/**
 * Task Runs — lifecycle helpers for the `para_task_runs` table.
 *
 * One row per (task × agent × invocation). The row persists across sidecar
 * restarts so UI can always display the canonical transcript for a run.
 *
 * Part of Multica backend port (IMPL-001, plan §5 Phase 1).
 *
 * State machine:
 *   queued → dispatched → running → (completed | failed | cancelled)
 *
 * Invariants:
 *   • Transitions are enforced via a whitelist; invalid transitions throw.
 *   • createRun starts at 'queued' (mirrors DB default).
 *   • completeRun is a single-call terminator that sets completed_at.
 *   • All writes use node:sqlite's DatabaseSync (matches the rest of the sidecar).
 *   • ID format: `run_<millis>_<rand>` (ULID-ish; keeps sort order roughly monotonic
 *     without pulling a ULID dep).
 */

import { createRequire } from "module";
import { randomBytes } from "crypto";
import { publish as publishEvent } from "../events/bus.mjs";

const _require = createRequire(import.meta.url);

/**
 * Safe publish wrapper — the events bus is panic-isolated but we add a
 * second try/catch here so a publish failure can never break a DB write.
 *
 * @param {string} topic
 * @param {unknown} payload
 */
function _publishSafe(topic, payload) {
  try {
    publishEvent(topic, payload);
  } catch {
    /* bus.mjs already wraps subscribers; swallow anything that escapes */
  }
}

const TERMINAL_STATES = new Set(["completed", "failed", "cancelled"]);

/**
 * Allowed transitions per current status. If the destination is absent from
 * the array, the transition is rejected.
 *
 * Notes:
 *   • 'dispatched' is the bridge state for queued jobs accepted by a worker.
 *   • 'running' is entered once the first token/event is observed.
 *   • All three terminal states are final; no resurrection.
 *
 * @type {Record<string, string[]>}
 */
const ALLOWED_TRANSITIONS = {
  queued: ["dispatched", "running", "completed", "failed", "cancelled"],
  dispatched: ["running", "completed", "failed", "cancelled"],
  running: ["completed", "failed", "cancelled"],
  completed: [],
  failed: [],
  cancelled: [],
};

const ALL_STATES = new Set([
  "queued",
  "dispatched",
  "running",
  "completed",
  "failed",
  "cancelled",
]);

const ALL_SOURCES = new Set([
  "manual",
  "autopilot",
  "mention",
  "webhook",
  "api",
]);

/**
 * @param {string} [explicitPath]
 */
function openDb(explicitPath) {
  const dbPath = explicitPath || process.env.ORION_DB_PATH;
  if (!dbPath) {
    throw new Error(
      "tasks/runs: no ORION_DB_PATH set — cannot open vault database",
    );
  }
  const { DatabaseSync } = _require("node:sqlite");
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA foreign_keys = ON");
  } catch {
    /* non-fatal */
  }
  return db;
}

/** @returns {string} */
function newRunId() {
  return `run_${Date.now()}_${randomBytes(6).toString("hex")}`;
}

/**
 * Validate a candidate transition. Throws if rejected.
 *
 * @param {string} from
 * @param {string} to
 */
export function assertValidTransition(from, to) {
  if (!ALL_STATES.has(from)) {
    throw new Error(`task-run: unknown current status "${from}"`);
  }
  if (!ALL_STATES.has(to)) {
    throw new Error(`task-run: unknown target status "${to}"`);
  }
  const allowed = ALLOWED_TRANSITIONS[from] || [];
  if (!allowed.includes(to)) {
    throw new Error(
      `task-run: invalid status transition ${from} → ${to} (allowed: ${allowed.join(", ") || "(none, terminal)"})`,
    );
  }
}

/**
 * Create a new para_task_runs row in `queued`.
 *
 * @param {object} params
 * @param {string} params.taskId - Required; FK to para_tasks(id).
 * @param {string} params.agentId - Required; FK to agents(id).
 * @param {string} [params.source='manual'] - One of manual/autopilot/mention/webhook/api.
 * @param {string} [params.conversationId] - Optional; FK to conversations(id).
 * @param {string} [params.workDir] - Optional cwd snapshot.
 * @param {object} [opts]
 * @param {string} [opts.dbPath]
 * @param {import('node:sqlite').DatabaseSync} [opts.db] - Reuse an existing handle.
 * @returns {string} the new run id
 */
export function createRun(
  { taskId, agentId, source = "manual", conversationId, workDir },
  opts = {},
) {
  if (!taskId || typeof taskId !== "string") {
    throw new Error("createRun: taskId is required");
  }
  if (!agentId || typeof agentId !== "string") {
    throw new Error("createRun: agentId is required");
  }
  if (!ALL_SOURCES.has(source)) {
    throw new Error(
      `createRun: invalid source "${source}" (allowed: ${Array.from(ALL_SOURCES).join(", ")})`,
    );
  }

  const db = opts.db || openDb(opts.dbPath);
  const ownsDb = !opts.db;
  try {
    const id = newRunId();
    db.prepare(
      `INSERT INTO para_task_runs (
          id, task_id, agent_id, conversation_id, work_dir, status, source
        ) VALUES (?, ?, ?, ?, ?, 'queued', ?)`,
    ).run(id, taskId, agentId, conversationId || null, workDir || null, source);

    // IMPL-002: Publish low-frequency event. Rust routing.rs emits this
    // to all windows on `orion://taskRun/created` (no batching — broadcast
    // immediately).
    _publishSafe("taskRunCreated", {
      runId: id,
      taskId,
      agentId,
      createdAt: new Date().toISOString(),
      source,
    });

    return id;
  } finally {
    if (ownsDb) {
      try {
        db.close();
      } catch {
        /* ignore */
      }
    }
  }
}

/**
 * Fetch the current status for a run. Returns null if not found.
 *
 * @param {string} runId
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {string | null}
 */
function getStatus(runId, db) {
  const row = db
    .prepare("SELECT status FROM para_task_runs WHERE id = ?")
    .get(runId);
  return row ? String(row.status) : null;
}

/**
 * Transition a run to a new status. Validates the transition and updates the
 * matching timestamp column (dispatched_at / started_at / completed_at).
 *
 * @param {string} runId
 * @param {string} newStatus
 * @param {object} [opts]
 * @param {string} [opts.error] - Free-form error string; only honoured when newStatus = 'failed'.
 * @param {string} [opts.dbPath]
 * @param {import('node:sqlite').DatabaseSync} [opts.db]
 * @returns {{ from: string, to: string }}
 */
export function updateStatus(runId, newStatus, opts = {}) {
  if (!runId || typeof runId !== "string") {
    throw new Error("updateStatus: runId is required");
  }
  if (!ALL_STATES.has(newStatus)) {
    throw new Error(`updateStatus: invalid target status "${newStatus}"`);
  }
  const db = opts.db || openDb(opts.dbPath);
  const ownsDb = !opts.db;
  try {
    const current = getStatus(runId, db);
    if (!current) {
      throw new Error(`updateStatus: run ${runId} not found`);
    }
    if (current === newStatus) {
      return { from: current, to: newStatus };
    }
    assertValidTransition(current, newStatus);

    let timestampCol = null;
    if (newStatus === "dispatched") timestampCol = "dispatched_at";
    else if (newStatus === "running") timestampCol = "started_at";
    else if (TERMINAL_STATES.has(newStatus)) timestampCol = "completed_at";

    const sql = timestampCol
      ? `UPDATE para_task_runs
           SET status = ?, ${timestampCol} = datetime('now'),
               updated_at = datetime('now'),
               error = CASE WHEN ? = 'failed' THEN ? ELSE error END
         WHERE id = ?`
      : `UPDATE para_task_runs
           SET status = ?, updated_at = datetime('now'),
               error = CASE WHEN ? = 'failed' THEN ? ELSE error END
         WHERE id = ?`;

    db.prepare(sql).run(newStatus, newStatus, opts.error || null, runId);

    // IMPL-002: Publish low-frequency status-change event. Rust routing.rs
    // emits to all windows on `orion://taskRun/statusChanged`.
    _publishSafe("taskRunStatusChanged", {
      runId,
      status: newStatus,
      previousStatus: current,
    });

    return { from: current, to: newStatus };
  } finally {
    if (ownsDb) {
      try {
        db.close();
      } catch {
        /* ignore */
      }
    }
  }
}

/**
 * Store the SDK session id on the run row (for future --resume).
 *
 * @param {string} runId
 * @param {string | null} sessionId
 * @param {object} [opts]
 * @param {string} [opts.dbPath]
 * @param {import('node:sqlite').DatabaseSync} [opts.db]
 */
export function setSessionId(runId, sessionId, opts = {}) {
  if (!runId) throw new Error("setSessionId: runId is required");
  const db = opts.db || openDb(opts.dbPath);
  const ownsDb = !opts.db;
  try {
    db.prepare(
      `UPDATE para_task_runs
         SET sdk_session_id = ?, updated_at = datetime('now')
       WHERE id = ?`,
    ).run(sessionId || null, runId);
  } finally {
    if (ownsDb) {
      try {
        db.close();
      } catch {
        /* ignore */
      }
    }
  }
}

/**
 * Terminate a run. Sets status, completed_at, and optionally stores the
 * result JSON or error text.
 *
 * @param {string} runId
 * @param {object} params
 * @param {'completed' | 'failed' | 'cancelled'} params.status
 * @param {unknown} [params.finalOutput] - Stored as result_json (JSON-encoded).
 * @param {string} [params.error] - Honoured when status = 'failed'.
 * @param {object} [opts]
 * @param {string} [opts.dbPath]
 * @param {import('node:sqlite').DatabaseSync} [opts.db]
 */
export function completeRun(runId, params, opts = {}) {
  if (!runId) throw new Error("completeRun: runId is required");
  if (!params || !TERMINAL_STATES.has(params.status)) {
    throw new Error(
      `completeRun: status must be one of ${Array.from(TERMINAL_STATES).join(", ")}`,
    );
  }
  const db = opts.db || openDb(opts.dbPath);
  const ownsDb = !opts.db;
  try {
    // updateStatus enforces the transition rules and sets completed_at.
    updateStatus(runId, params.status, { db, error: params.error });

    if (params.finalOutput !== undefined) {
      let json = null;
      try {
        json = JSON.stringify(params.finalOutput);
      } catch {
        json = null;
      }
      db.prepare(
        "UPDATE para_task_runs SET result_json = ?, updated_at = datetime('now') WHERE id = ?",
      ).run(json, runId);
    }
  } finally {
    if (ownsDb) {
      try {
        db.close();
      } catch {
        /* ignore */
      }
    }
  }
}

/**
 * Fetch a run row by id (all columns, camelCase).
 *
 * @param {string} runId
 * @param {object} [opts]
 * @param {string} [opts.dbPath]
 * @param {import('node:sqlite').DatabaseSync} [opts.db]
 */
export function getRun(runId, opts = {}) {
  const db = opts.db || openDb(opts.dbPath);
  const ownsDb = !opts.db;
  try {
    const row = db
      .prepare(
        `SELECT id, task_id AS taskId, agent_id AS agentId,
                conversation_id AS conversationId,
                sdk_session_id AS sdkSessionId, work_dir AS workDir,
                status, source, error,
                result_json AS resultJson,
                dispatched_at AS dispatchedAt,
                started_at AS startedAt,
                completed_at AS completedAt,
                created_at AS createdAt,
                updated_at AS updatedAt
           FROM para_task_runs
          WHERE id = ?`,
      )
      .get(runId);
    return row || null;
  } finally {
    if (ownsDb) {
      try {
        db.close();
      } catch {
        /* ignore */
      }
    }
  }
}

/**
 * List runs, optionally filtered by taskId, agentId, and/or status.
 *
 * @param {object} [filters]
 * @param {string} [filters.taskId]
 * @param {string} [filters.agentId]
 * @param {string} [filters.status]
 * @param {number} [filters.limit=50]
 * @param {object} [opts]
 * @param {string} [opts.dbPath]
 * @param {import('node:sqlite').DatabaseSync} [opts.db]
 */
export function listRuns(filters = {}, opts = {}) {
  const db = opts.db || openDb(opts.dbPath);
  const ownsDb = !opts.db;
  try {
    const clauses = [];
    const params = [];
    if (filters.taskId) {
      clauses.push("task_id = ?");
      params.push(filters.taskId);
    }
    if (filters.agentId) {
      clauses.push("agent_id = ?");
      params.push(filters.agentId);
    }
    if (filters.status) {
      clauses.push("status = ?");
      params.push(filters.status);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Number.isFinite(filters.limit) ? Number(filters.limit) : 50;
    const sql = `SELECT id, task_id AS taskId, agent_id AS agentId, status, source,
                        created_at AS createdAt, completed_at AS completedAt
                   FROM para_task_runs
                   ${where}
                   ORDER BY created_at DESC
                   LIMIT ?`;
    return db.prepare(sql).all(...params, limit);
  } finally {
    if (ownsDb) {
      try {
        db.close();
      } catch {
        /* ignore */
      }
    }
  }
}

export const _internals = {
  ALLOWED_TRANSITIONS,
  TERMINAL_STATES,
  ALL_STATES,
  ALL_SOURCES,
};
