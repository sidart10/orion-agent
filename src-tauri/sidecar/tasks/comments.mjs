/**
 * Task Comments — write/read helpers for `para_task_comments`.
 *
 * Part of Multica backend port (IMPL-003, plan §5 Phase 3, post-0046).
 *
 * Locked decision #5 (flat comments v1):
 *   The schema has a `parent_id` column (added in migration 0046 M2), but
 *   the API layer REJECTS any attempt to set it. The column is schema-ready
 *   for v2 threaded rendering only — v1 UI stays flat.
 *
 * Post-0046 notes:
 *   • activity_log table was dropped (0046 C1). Do NOT write to it.
 *   • Run completion produces a SYSTEM comment (kind='run_summary'),
 *     which is what the derived activity view consumes.
 *
 * Public API:
 *   createComment({taskId, authorType, authorId, bodyMd, kind?, taskRunId?})
 *     → string (new comment id). Publishes 'comment:created' on bus.
 *   listComments(taskId) → ParaTaskComment[], ASC by created_at.
 *   getComment(id)       → ParaTaskComment | null.
 */

import { createRequire } from "module";
import { randomBytes } from "crypto";
import { scrub } from "../events/redact.mjs";
import { publish as publishEvent } from "../events/bus.mjs";

const _require = createRequire(import.meta.url);

/** Safe publish wrapper — never let a bus failure break a DB write. */
function _publishSafe(topic, payload) {
  try {
    publishEvent(topic, payload);
  } catch {
    /* bus.mjs already wraps subscribers; swallow anything that escapes */
  }
}

const VALID_AUTHOR_TYPES = new Set(["user", "agent", "system"]);
const VALID_KINDS = new Set([
  "comment",
  "status_change",
  "run_summary",
  "system",
]);

/**
 * @param {string} [explicitPath]
 */
function openDb(explicitPath) {
  const dbPath = explicitPath || process.env.ORION_DB_PATH;
  if (!dbPath) {
    throw new Error(
      "tasks/comments: no ORION_DB_PATH set — cannot open vault database",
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
function newCommentId() {
  return `cmt_${Date.now()}_${randomBytes(6).toString("hex")}`;
}

/**
 * Insert a row into `para_task_comments` and publish `comment:created`.
 *
 * Flat-comments-v1: if `parent_id` / `parentId` is passed as a parameter
 * (in any form), this throws. Schema-level parent_id stays NULL in v1.
 *
 * @param {object} params
 * @param {string} params.taskId       - Required.
 * @param {'user' | 'agent' | 'system'} params.authorType - Required.
 * @param {string | null} [params.authorId] - Optional (system author can be null).
 * @param {string} params.bodyMd       - Required. Redacted via scrub() before persist.
 * @param {string} [params.kind='comment'] - 'comment' | 'status_change' | 'run_summary' | 'system'.
 * @param {string} [params.taskRunId]  - Optional FK to para_task_runs.id.
 * @param {object} [opts]
 * @param {string} [opts.dbPath]
 * @param {import('node:sqlite').DatabaseSync} [opts.db]
 * @returns {string} the new comment id
 */
export function createComment(params, opts = {}) {
  if (!params || typeof params !== "object") {
    throw new Error("createComment: params object is required");
  }

  // Locked decision #5 — flat comments v1.
  // Any attempt to pass a parent id throws immediately. We check BOTH spellings
  // because external callers may use either camelCase or snake_case.
  if (
    Object.prototype.hasOwnProperty.call(params, "parent_id") ||
    Object.prototype.hasOwnProperty.call(params, "parentId")
  ) {
    throw new Error(
      "createComment: parent_id not accepted in v1 — locked decision #5 flat comments",
    );
  }

  const { taskId, authorType, authorId, bodyMd, kind, taskRunId } = params;

  if (!taskId || typeof taskId !== "string") {
    throw new Error("createComment: taskId is required");
  }
  if (!VALID_AUTHOR_TYPES.has(authorType)) {
    throw new Error(
      `createComment: invalid authorType "${authorType}" (allowed: ${Array.from(VALID_AUTHOR_TYPES).join(", ")})`,
    );
  }
  if (typeof bodyMd !== "string" || bodyMd.length === 0) {
    throw new Error("createComment: bodyMd must be a non-empty string");
  }
  const resolvedKind = kind || "comment";
  if (!VALID_KINDS.has(resolvedKind)) {
    throw new Error(
      `createComment: invalid kind "${resolvedKind}" (allowed: ${Array.from(VALID_KINDS).join(", ")})`,
    );
  }

  // Redact secrets / home-dir paths before persisting. Matches the invariant
  // documented in tasks/message-log.mjs.
  const redacted = scrub(bodyMd);

  const db = opts.db || openDb(opts.dbPath);
  const ownsDb = !opts.db;
  try {
    const id = newCommentId();
    db.prepare(
      `INSERT INTO para_task_comments (
          id, task_id, author_type, author_id, body_md, kind, task_run_id, parent_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
    ).run(
      id,
      taskId,
      authorType,
      authorId || null,
      redacted,
      resolvedKind,
      taskRunId || null,
    );

    _publishSafe("comment:created", {
      commentId: id,
      taskId,
      authorType,
      authorId: authorId || null,
      bodyMd: redacted,
      kind: resolvedKind,
      taskRunId: taskRunId || null,
      createdAt: new Date().toISOString(),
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
 * List every comment for a task, ordered chronologically (ASC by created_at).
 *
 * @param {string} taskId
 * @param {object} [opts]
 * @param {string} [opts.dbPath]
 * @param {import('node:sqlite').DatabaseSync} [opts.db]
 */
export function listComments(taskId, opts = {}) {
  if (!taskId || typeof taskId !== "string") {
    throw new Error("listComments: taskId is required");
  }
  const db = opts.db || openDb(opts.dbPath);
  const ownsDb = !opts.db;
  try {
    const rows = db
      .prepare(
        `SELECT id,
                task_id AS taskId,
                author_type AS authorType,
                author_id AS authorId,
                body_md AS bodyMd,
                kind,
                task_run_id AS taskRunId,
                parent_id AS parentId,
                created_at AS createdAt
           FROM para_task_comments
          WHERE task_id = ?
          ORDER BY created_at ASC`,
      )
      .all(taskId);
    return rows;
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
 * Fetch a single comment by id.
 *
 * @param {string} id
 * @param {object} [opts]
 * @param {string} [opts.dbPath]
 * @param {import('node:sqlite').DatabaseSync} [opts.db]
 */
export function getComment(id, opts = {}) {
  if (!id || typeof id !== "string") {
    throw new Error("getComment: id is required");
  }
  const db = opts.db || openDb(opts.dbPath);
  const ownsDb = !opts.db;
  try {
    const row = db
      .prepare(
        `SELECT id,
                task_id AS taskId,
                author_type AS authorType,
                author_id AS authorId,
                body_md AS bodyMd,
                kind,
                task_run_id AS taskRunId,
                parent_id AS parentId,
                created_at AS createdAt
           FROM para_task_comments
          WHERE id = ?`,
      )
      .get(id);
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

export const _internals = {
  VALID_AUTHOR_TYPES,
  VALID_KINDS,
  newCommentId,
};
