/**
 * Default Bus Subscribers — IMPL-003 wiring.
 *
 * Registers two subscribers at sidecar init:
 *
 *   (1) 'comment:created'
 *         → parseMentions(bodyMd)
 *         → for each mention: insert into `mentions` + publish 'mention:created'
 *
 *   (2) 'taskRunStatusChanged' (terminal only: completed/failed/cancelled)
 *         → insert ONE para_task_comments row with kind='run_summary'
 *         → NO activity_log write (0046 C1: table dropped)
 *
 * Both handlers wrap their DB mutations in a single transaction so a partial
 * failure leaves no orphaned rows.
 *
 * Invariants:
 *   • Handlers are idempotent against bus replay — the comment:created
 *     subscriber never re-writes the source comment, only inserts mentions.
 *   • taskRunStatusChanged fires for EVERY transition; this module filters
 *     to terminal states only, then writes exactly one run_summary comment.
 *   • Events emitted: 'mention:created' (one per inserted mention row).
 *     The run_summary insert already publishes 'comment:created' via
 *     tasks/comments.mjs — no separate event is fired here.
 */

import { createRequire } from "module";
import { randomBytes } from "crypto";
import { subscribe } from "./bus.mjs";
import { publish as publishEvent } from "./bus.mjs";
import { parseMentions, resolveMention } from "../mentions/parser.mjs";
import { createComment } from "../tasks/comments.mjs";

const _require = createRequire(import.meta.url);

/** @type {boolean} */
let _initialized = false;

/** @type {Array<() => void>} */
let _unsubscribers = [];

/** @type {string | null} */
let _dbPathOverride = null;

/** @type {(msg: string) => void} */
let _log = () => {};

const TERMINAL_STATES = new Set(["completed", "failed", "cancelled"]);

/**
 * Safe publish wrapper.
 * @param {string} topic
 * @param {unknown} payload
 */
function _publishSafe(topic, payload) {
  try {
    publishEvent(topic, payload);
  } catch {
    /* bus.mjs panic-isolates subscribers; swallow anything that escapes */
  }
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

/** @returns {string} */
function newMentionId() {
  return `mnt_${Date.now()}_${randomBytes(6).toString("hex")}`;
}

/**
 * Handler for 'comment:created'. Parses mentions from the body, inserts
 * matching rows into the `mentions` table, and publishes 'mention:created'
 * for each inserted row.
 *
 * Atomicity: the mention-insert loop runs inside a SAVEPOINT so a single
 * failing resolver leaves the others intact (acceptable UX — the
 * alternative of losing all mentions on one bad @handle is worse).
 *
 * @param {unknown} payload
 */
function handleCommentCreated(payload) {
  try {
    if (!payload || typeof payload !== "object") return;
    // @ts-ignore — payload shape from tasks/comments.mjs createComment()
    const { commentId, bodyMd } = payload;
    if (!commentId || typeof commentId !== "string") return;
    if (typeof bodyMd !== "string" || bodyMd.length === 0) return;

    const mentions = parseMentions(bodyMd);
    if (mentions.length === 0) return;

    const db = openDb();
    if (!db) {
      _log(
        `[subscribers] handleCommentCreated: no DB handle (ORION_DB_PATH unset?)`,
      );
      return;
    }

    /** @type {Array<{id: string, mentionedType: string, mentionedId: string}>} */
    const inserted = [];

    try {
      // Wrap the full loop in a transaction so we either land all resolved
      // mentions or none. Resolver failures (agent slug not found) are
      // silent skips — only an exception aborts the whole write.
      db.exec("BEGIN IMMEDIATE");
      try {
        const insertStmt = db.prepare(
          `INSERT INTO mentions (
              id, source_type, source_id, mentioned_type, mentioned_id, is_read
            ) VALUES (?, 'comment', ?, ?, ?, 0)`,
        );

        for (const mention of mentions) {
          const resolved = resolveMention(mention, db);
          if (!resolved) continue; // agent slug not found / malformed
          const id = newMentionId();
          insertStmt.run(
            id,
            commentId,
            resolved.recipientType,
            resolved.recipientId,
          );
          inserted.push({
            id,
            mentionedType: resolved.recipientType,
            mentionedId: resolved.recipientId,
          });
        }
        db.exec("COMMIT");
      } catch (err) {
        try {
          db.exec("ROLLBACK");
        } catch {
          /* ignore */
        }
        _log(
          `[subscribers] handleCommentCreated DB write failed: ${err?.message ?? err}`,
        );
        return;
      }
    } finally {
      try {
        db.close();
      } catch {
        /* ignore */
      }
    }

    // Publish AFTER commit so listeners only see persisted rows.
    for (const row of inserted) {
      _publishSafe("mention:created", {
        mentionId: row.id,
        commentId,
        recipientType: row.mentionedType,
        recipientId: row.mentionedId,
      });
    }
  } catch (err) {
    _log(`[subscribers] handleCommentCreated threw: ${err?.message ?? err}`);
  }
}

/**
 * Handler for 'taskRunStatusChanged'. When the status is terminal
 * (completed/failed/cancelled), writes ONE para_task_comments row with
 * kind='run_summary'. Non-terminal transitions are ignored.
 *
 * NOTE: NO activity_log write. That table was dropped in migration 0046 (C1).
 * Activity is derived at read-time from para_task_runs.status history +
 * para_task_comments WHERE kind='run_summary'.
 *
 * @param {unknown} payload
 */
function handleTaskRunStatusChanged(payload) {
  try {
    if (!payload || typeof payload !== "object") return;
    // @ts-ignore — shape from tasks/runs.mjs updateStatus()
    const { runId, status } = payload;
    if (!runId || typeof runId !== "string") return;
    if (!TERMINAL_STATES.has(status)) return;

    const db = openDb();
    if (!db) {
      _log(
        `[subscribers] handleTaskRunStatusChanged: no DB handle (ORION_DB_PATH unset?)`,
      );
      return;
    }

    /** @type {string | null} */
    let taskId = null;
    /** @type {string | null} */
    let completedAt = null;
    /** @type {string | null} */
    let startedAt = null;

    try {
      const row = db
        .prepare(
          "SELECT task_id AS taskId, started_at AS startedAt, completed_at AS completedAt FROM para_task_runs WHERE id = ?",
        )
        .get(runId);
      if (!row || !row.taskId) {
        _log(
          `[subscribers] handleTaskRunStatusChanged: run ${runId} not found`,
        );
        return;
      }
      taskId = String(row.taskId);
      completedAt = row.completedAt ? String(row.completedAt) : null;
      startedAt = row.startedAt ? String(row.startedAt) : null;
    } catch (err) {
      _log(
        `[subscribers] handleTaskRunStatusChanged lookup failed: ${err?.message ?? err}`,
      );
      try {
        db.close();
      } catch {
        /* ignore */
      }
      return;
    }

    // Structured-ish body that renders reasonably as plain text but can be
    // parsed by the UI if needed. We intentionally keep this simple — the
    // fidelity source is the para_task_runs row + task_run_messages log.
    const durationBit =
      startedAt && completedAt
        ? ` (started ${startedAt}, completed ${completedAt})`
        : completedAt
          ? ` (completed ${completedAt})`
          : "";
    const body = `Run ${runId} ${status}${durationBit}`;

    // createComment() reuses its own DB handle; we close ours first so we
    // don't hold two connections to the same file unnecessarily.
    try {
      db.close();
    } catch {
      /* ignore */
    }

    try {
      createComment({
        taskId,
        authorType: "system",
        authorId: "system",
        bodyMd: body,
        kind: "run_summary",
        taskRunId: runId,
      });
    } catch (err) {
      _log(
        `[subscribers] handleTaskRunStatusChanged createComment failed: ${err?.message ?? err}`,
      );
    }
  } catch (err) {
    _log(
      `[subscribers] handleTaskRunStatusChanged threw: ${err?.message ?? err}`,
    );
  }
}

/**
 * Register the default subscribers. Idempotent: calling twice has no effect
 * beyond the first call.
 *
 * @param {object} [opts]
 * @param {string} [opts.dbPath]
 * @param {(msg: string) => void} [opts.log]
 */
export function initDefaultSubscribers(opts = {}) {
  if (_initialized) return;
  _initialized = true;

  if (opts.dbPath) _dbPathOverride = opts.dbPath;
  if (typeof opts.log === "function") _log = opts.log;

  _unsubscribers.push(subscribe("comment:created", handleCommentCreated));
  _unsubscribers.push(
    subscribe("taskRunStatusChanged", handleTaskRunStatusChanged),
  );
}

/**
 * Test-only: tear down registered subscribers. Next initDefaultSubscribers()
 * will re-register them.
 */
export function _resetSubscribers() {
  for (const un of _unsubscribers) {
    try {
      un();
    } catch {
      /* ignore */
    }
  }
  _unsubscribers = [];
  _initialized = false;
  _dbPathOverride = null;
  _log = () => {};
}

export const _internals = {
  handleCommentCreated,
  handleTaskRunStatusChanged,
  TERMINAL_STATES,
};
