/**
 * Autopilot Runner — core state-machine for autopilot proposals / runs.
 *
 * Part of Multica backend port (WFS-multica-backend-port, IMPL-004, plan §5
 * Phase 4). Built as a thin layer over the existing `para_task_runs` and
 * `cron_jobs` infrastructure — NOT a new scheduler.
 *
 * Lifecycle (mirrors migration 0046 autopilot_runs.status CHECK values):
 *
 *   fire (cron/webhook/manual)
 *     ├─ acceptance_mode='suggest' (DEFAULT) → autopilot_runs.status='proposed'
 *     │     ├─ user accept  → 'accepted' → createRun → 'running'
 *     │     └─ user dismiss → 'dismissed'
 *     └─ acceptance_mode='auto' (per-rule opt-in) → 'auto_enqueued' → createRun → 'running'
 *
 * AI-WITH-YOU gate: `acceptance_mode` DEFAULT is 'suggest' per locked decision
 * #4 (2026-04-21). 'auto' is a per-autopilot Settings opt-in; the Rust command
 * guard (create_autopilot / update_autopilot) rejects 'auto' unless the caller
 * passes `explicit_user_opt_in=true`. Proposals never mutate `para_tasks`
 * until the user explicitly accepts.
 *
 * Concurrency policy (autopilots.concurrency_policy):
 *   • 'skip' (default) — if any live run exists for this autopilot, drop the
 *     new fire silently (autopilot_runs row inserted with status='skipped').
 *   • 'queue'          — insert proposed row even if a live run exists; each
 *     proposal is independent. v1 behavior; a real FIFO will come later.
 *   • 'replace'        — mark the live run 'skipped' before inserting the new
 *     proposal. Does NOT cancel an in-flight para_task_run (that belongs to
 *     the cancel_task_run path). v1 limitation.
 *
 * "Live" means autopilot_runs.status IN (proposed, accepted, auto_enqueued, running).
 */

import { createRequire } from "module";
import { randomBytes } from "crypto";
import { publish as publishEvent } from "../events/bus.mjs";
import { resolveAgentById } from "../agents/resolver.mjs";
import { createRun } from "../tasks/runs.mjs";

const _require = createRequire(import.meta.url);

// ============================================================================
// Constants + helpers
// ============================================================================

/** Terminal statuses — no further state transitions allowed. */
const TERMINAL_STATES = new Set([
  "dismissed",
  "completed",
  "failed",
  "skipped",
]);

/** Statuses that count as "live" when evaluating concurrency policy. */
const LIVE_STATES = new Set([
  "proposed",
  "accepted",
  "auto_enqueued",
  "running",
]);

/**
 * Open a node:sqlite handle to the vault DB. Mirrors tasks/runs.mjs for
 * consistency.
 *
 * @param {string} [explicitPath]
 */
function openDb(explicitPath) {
  const dbPath = explicitPath || process.env.ORION_DB_PATH;
  if (!dbPath) {
    throw new Error(
      "autopilot/runner: no ORION_DB_PATH set — cannot open vault database",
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

/** Safe wrapper — never allow a publish failure to break a DB write. */
function _publishSafe(topic, payload) {
  try {
    publishEvent(topic, payload);
  } catch {
    /* bus.mjs already wraps subscribers; swallow anything that escapes */
  }
}

function _scheduleAutopilotDispatch(payload, dispatchOpts) {
  const dispatcher =
    typeof dispatchOpts?.dispatcher === "function"
      ? dispatchOpts.dispatcher
      : (args) =>
          import("./dispatcher.mjs").then(({ dispatchAutopilotRun }) =>
            dispatchAutopilotRun(args),
          );
  queueMicrotask(() => {
    Promise.resolve(dispatcher(payload)).catch(() => {
      /* dispatcher owns logging + run finalization */
    });
  });
}

/** ULID-ish identifier — millisecond timestamp + 12 hex chars. */
function newAutopilotRunId() {
  return `arun_${Date.now()}_${randomBytes(6).toString("hex")}`;
}

/** Idempotent task id; matches `para_tasks.id` format used elsewhere. */
function newTaskId() {
  return `task_${Date.now()}_${randomBytes(6).toString("hex")}`;
}

/**
 * Render a title template. Only supports `{{var}}` token substitution — no
 * loops / conditionals / escaping. Deliberately tiny (no Mustache dep).
 * Unknown variables are left untouched so the proposal is still readable.
 *
 * @param {string} template
 * @param {Record<string, string>} vars
 * @returns {string}
 */
export function renderTitle(template, vars) {
  if (typeof template !== "string") return "";
  const map = vars || {};
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key) => {
    if (Object.prototype.hasOwnProperty.call(map, key)) {
      return String(map[key] ?? "");
    }
    return match;
  });
}

/**
 * Build the default variable set available to every template. Callers can
 * merge extras (e.g. autopilot-specific context) on top.
 *
 * @param {Date} [now]
 */
export function defaultTitleVars(now = new Date()) {
  const iso = now.toISOString();
  return {
    date: iso.slice(0, 10), // YYYY-MM-DD
    time: iso.slice(11, 16), // HH:MM (UTC)
    datetime: iso,
    day: now.toLocaleDateString("en-US", { weekday: "long" }),
  };
}

// ============================================================================
// Concurrency gate
// ============================================================================

/**
 * Look up the current number of live runs for an autopilot. Used by
 * concurrency policy.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} autopilotId
 * @returns {Array<{ id: string; status: string }>}
 */
function getLiveRuns(db, autopilotId) {
  const rows = db
    .prepare(
      `SELECT id, status
         FROM autopilot_runs
        WHERE autopilot_id = ?
          AND status IN ('proposed', 'accepted', 'auto_enqueued', 'running')`,
    )
    .all(autopilotId);
  return rows.map((r) => ({ id: String(r.id), status: String(r.status) }));
}

// ============================================================================
// fireAutopilot
// ============================================================================

/**
 * @typedef {object} FireResult
 * @property {string|null} autopilotRunId - null when concurrency gate skipped the fire.
 * @property {'proposed'|'auto_enqueued'|'skipped'} status
 * @property {string} [title] - rendered title (present when a row was created).
 * @property {string} [taskId] - present when status='auto_enqueued' produced a task.
 * @property {string} [taskRunId] - present when status='auto_enqueued' produced a run.
 * @property {string} [skippedReason] - why the fire was skipped (concurrency / inactive / missing).
 */

/**
 * Fire an autopilot. This is the canonical entry point invoked from:
 *   • cron/executor.mjs (scheduled fires, payload.type='autopilot')
 *   • Rust fire_autopilot_now (manual "Run now")
 *   • future webhook / mention handlers
 *
 * Returns a FireResult rather than throwing on policy-level rejections so the
 * caller can audit skipped/inactive fires. Hard errors (missing autopilot,
 * missing agent, DB failure) still throw.
 *
 * @param {string} autopilotId
 * @param {object} [ctx]
 * @param {string|null} [ctx.triggerId] - autopilot_triggers.id if fired by a trigger.
 * @param {'schedule'|'manual'|'webhook'|'api'|'mention'} [ctx.source='manual']
 * @param {Record<string, string>} [ctx.extraVars] - merged on top of defaultTitleVars.
 * @param {object} [opts]
 * @param {string} [opts.dbPath]
 * @param {import('node:sqlite').DatabaseSync} [opts.db] - reuse an existing handle.
 * @param {Date} [opts.now]
 * @returns {FireResult}
 */
export function fireAutopilot(autopilotId, ctx = {}, opts = {}) {
  if (!autopilotId || typeof autopilotId !== "string") {
    throw new Error("fireAutopilot: autopilotId is required");
  }
  const source = ctx.source || "manual";
  if (!["schedule", "manual", "webhook", "api", "mention"].includes(source)) {
    throw new Error(`fireAutopilot: invalid source "${source}"`);
  }

  const db = opts.db || openDb(opts.dbPath);
  const ownsDb = !opts.db;
  const now = opts.now || new Date();

  try {
    // 1. Resolve autopilot row.
    const autopilot = db
      .prepare(
        `SELECT id, name, agent_id, project_id, task_title_template,
                priority, status, acceptance_mode, concurrency_policy
           FROM autopilots
          WHERE id = ?`,
      )
      .get(autopilotId);

    if (!autopilot) {
      throw new Error(`fireAutopilot: autopilot ${autopilotId} not found`);
    }

    if (autopilot.status !== "active") {
      // Paused / archived autopilots silently skip. We DO write an
      // autopilot_runs row so the skip is auditable.
      const skipId = newAutopilotRunId();
      db.prepare(
        `INSERT INTO autopilot_runs (
            id, autopilot_id, trigger_id, source, status,
            proposed_title, decided_at
          ) VALUES (?, ?, ?, ?, 'skipped', ?, datetime('now'))`,
      ).run(
        skipId,
        autopilotId,
        ctx.triggerId || null,
        source,
        `[skipped: status=${autopilot.status}]`,
      );
      _publishSafe("autopilotRunSkipped", {
        autopilotRunId: skipId,
        autopilotId,
        reason: `autopilot status=${autopilot.status}`,
      });
      return {
        autopilotRunId: skipId,
        status: "skipped",
        skippedReason: `autopilot status=${autopilot.status}`,
      };
    }

    // 2. Concurrency policy.
    const live = getLiveRuns(db, autopilotId);
    if (live.length > 0) {
      if (autopilot.concurrency_policy === "skip") {
        const skipId = newAutopilotRunId();
        db.prepare(
          `INSERT INTO autopilot_runs (
              id, autopilot_id, trigger_id, source, status,
              proposed_title, decided_at
            ) VALUES (?, ?, ?, ?, 'skipped', ?, datetime('now'))`,
        ).run(
          skipId,
          autopilotId,
          ctx.triggerId || null,
          source,
          "[skipped: concurrency=skip, live run exists]",
        );
        _publishSafe("autopilotRunSkipped", {
          autopilotRunId: skipId,
          autopilotId,
          reason: "concurrency=skip (live run exists)",
        });
        return {
          autopilotRunId: skipId,
          status: "skipped",
          skippedReason: "concurrency=skip (live run exists)",
        };
      }
      if (autopilot.concurrency_policy === "replace") {
        // Mark every existing live run 'skipped' (does NOT cancel in-flight
        // para_task_runs — that is cancel_task_run's job). v1 limitation.
        const replaceIds = live.map((r) => r.id);
        const placeholders = replaceIds.map(() => "?").join(",");
        db.prepare(
          `UPDATE autopilot_runs
              SET status = 'skipped',
                  decided_at = datetime('now'),
                  error = 'replaced by newer fire'
            WHERE id IN (${placeholders})`,
        ).run(...replaceIds);
        for (const id of replaceIds) {
          _publishSafe("autopilotRunSkipped", {
            autopilotRunId: id,
            autopilotId,
            reason: "replaced by newer fire",
          });
        }
      }
      // 'queue' falls through — proposed rows are independent.
    }

    // 3. Resolve agent + render title.
    const resolved = resolveAgentById(autopilot.agent_id, {
      dbPath: opts.dbPath,
    });
    if (!resolved) {
      throw new Error(
        `fireAutopilot: agent ${autopilot.agent_id} could not be resolved`,
      );
    }
    const vars = {
      ...defaultTitleVars(now),
      project: autopilot.project_id || "",
      ...(ctx.extraVars || {}),
    };
    const title = renderTitle(autopilot.task_title_template, vars);

    // 4. Decide path by acceptance_mode.
    if (autopilot.acceptance_mode === "auto") {
      return _fireAutoPath({
        db,
        autopilot,
        triggerId: ctx.triggerId || null,
        source,
        title,
        resolved,
        dispatchOpts: opts.dispatchOpts,
      });
    }
    return _fireSuggestPath({
      db,
      autopilot,
      triggerId: ctx.triggerId || null,
      source,
      title,
    });
  } finally {
    // Always update the trigger's last_fired_at if one was supplied.
    if (ctx.triggerId) {
      try {
        db.prepare(
          `UPDATE autopilot_triggers
              SET last_fired_at = datetime('now'),
                  updated_at = datetime('now')
            WHERE id = ?`,
        ).run(ctx.triggerId);
      } catch {
        /* non-fatal */
      }
    }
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
 * Create a 'proposed' autopilot_runs row. No para_tasks / para_task_runs
 * side-effects — those wait for user accept.
 *
 * @returns {FireResult}
 */
function _fireSuggestPath({ db, autopilot, triggerId, source, title }) {
  const id = newAutopilotRunId();
  db.prepare(
    `INSERT INTO autopilot_runs (
        id, autopilot_id, trigger_id, source, status, proposed_title
      ) VALUES (?, ?, ?, ?, 'proposed', ?)`,
  ).run(id, autopilot.id, triggerId, source, title);

  _publishSafe("autopilotRunProposed", {
    autopilotRunId: id,
    autopilotId: autopilot.id,
    title,
    source,
    triggerId,
  });

  return { autopilotRunId: id, status: "proposed", title };
}

/**
 * 'auto' path — create para_tasks + para_task_runs immediately and mark the
 * autopilot_runs row 'auto_enqueued'. Only reachable when the user has
 * explicitly opted this autopilot into 'auto' mode via Settings.
 *
 * @returns {FireResult}
 */
function _fireAutoPath({
  db,
  autopilot,
  triggerId,
  source,
  title,
  resolved,
  dispatchOpts,
}) {
  const autopilotRunId = newAutopilotRunId();
  const taskId = newTaskId();
  const sourcePath = autopilot.project_id
    ? `autopilot:${autopilot.id}`
    : `autopilot:${autopilot.id}`;

  // Atomic: para_tasks + para_task_runs + autopilot_runs together.
  // Insert order respects FKs: task → task_run → autopilot_run.
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      `INSERT INTO para_tasks (
          id, title, status, priority, project_id, notes,
          source_path, created_at, updated_at, created_by, tags
        ) VALUES (?, ?, 'queued', ?, ?, ?, ?, datetime('now'), datetime('now'), ?, ?)`,
    ).run(
      taskId,
      title,
      autopilot.priority || 3,
      autopilot.project_id || null,
      `Auto-enqueued by autopilot ${autopilot.name}`,
      sourcePath,
      `autopilot:${autopilot.id}`,
      JSON.stringify(["autopilot", `autopilot:${autopilot.id}`]),
    );

    const taskRunId = createRun(
      {
        taskId,
        agentId: autopilot.agent_id,
        source: "autopilot",
      },
      { db },
    );

    db.prepare(
      `INSERT INTO autopilot_runs (
          id, autopilot_id, trigger_id, source, status,
          proposed_title, task_id, task_run_id, decided_at
        ) VALUES (?, ?, ?, ?, 'auto_enqueued', ?, ?, ?, datetime('now'))`,
    ).run(
      autopilotRunId,
      autopilot.id,
      triggerId,
      source,
      title,
      taskId,
      taskRunId,
    );

    db.exec("COMMIT");

    _scheduleAutopilotDispatch(
      {
        taskRunId,
        taskId,
        autopilotId: autopilot.id,
        agentSlug: autopilot.agent_id,
        prompt: title,
        source,
      },
      dispatchOpts,
    );

    _publishSafe("autopilotRunAutoEnqueued", {
      autopilotRunId,
      autopilotId: autopilot.id,
      taskId,
      taskRunId,
      title,
      source,
      triggerId,
    });

    return {
      autopilotRunId,
      status: "auto_enqueued",
      title,
      taskId,
      taskRunId,
    };
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* ignore */
    }
    throw err;
  } finally {
    // Silence unused var warning while resolved is passed through for
    // future agent-specific context (custom_env forwarding, etc.).
    void resolved;
  }
}

// ============================================================================
// acceptProposal
// ============================================================================

/**
 * Accept a 'proposed' autopilot_runs row. Promotes it into:
 *   1. a new para_tasks row (status='queued'),
 *   2. a new para_task_runs row via tasks/runs.mjs::createRun,
 *   3. autopilot_runs.status='accepted' + task_id + task_run_id populated.
 *
 * Emits `autopilotRunAccepted` on success.
 *
 * @param {string} autopilotRunId
 * @param {object} [opts]
 * @param {string} [opts.dbPath]
 * @param {import('node:sqlite').DatabaseSync} [opts.db]
 * @param {{dispatcher?: Function}} [opts.dispatchOpts]
 * @returns {{ taskId: string, taskRunId: string }}
 */
export function acceptProposal(autopilotRunId, opts = {}) {
  if (!autopilotRunId || typeof autopilotRunId !== "string") {
    throw new Error("acceptProposal: autopilotRunId is required");
  }
  const db = opts.db || openDb(opts.dbPath);
  const ownsDb = !opts.db;

  try {
    const run = db
      .prepare(
        `SELECT id, autopilot_id, status, source, proposed_title, proposed_notes,
                task_id, task_run_id
           FROM autopilot_runs
          WHERE id = ?`,
      )
      .get(autopilotRunId);

    if (!run) {
      throw new Error(`acceptProposal: run ${autopilotRunId} not found`);
    }
    if (run.status !== "proposed") {
      throw new Error(
        `acceptProposal: run ${autopilotRunId} has status=${run.status}, can only accept status=proposed`,
      );
    }

    const autopilot = db
      .prepare(
        `SELECT id, name, agent_id, project_id, priority
           FROM autopilots
          WHERE id = ?`,
      )
      .get(run.autopilot_id);
    if (!autopilot) {
      throw new Error(
        `acceptProposal: autopilot ${run.autopilot_id} no longer exists`,
      );
    }

    const taskId = newTaskId();
    const sourcePath = `autopilot:${autopilot.id}`;

    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(
        `INSERT INTO para_tasks (
            id, title, status, priority, project_id, notes,
            source_path, created_at, updated_at, created_by, tags
          ) VALUES (?, ?, 'queued', ?, ?, ?, ?, datetime('now'), datetime('now'), ?, ?)`,
      ).run(
        taskId,
        String(run.proposed_title),
        autopilot.priority || 3,
        autopilot.project_id || null,
        run.proposed_notes
          ? String(run.proposed_notes)
          : `Accepted autopilot proposal: ${autopilot.name}`,
        sourcePath,
        `autopilot:${autopilot.id}`,
        JSON.stringify(["autopilot", `autopilot:${autopilot.id}`]),
      );

      const taskRunId = createRun(
        {
          taskId,
          agentId: String(autopilot.agent_id),
          source: "autopilot",
        },
        { db },
      );

      db.prepare(
        `UPDATE autopilot_runs
            SET status = 'accepted',
                decided_at = datetime('now'),
                task_id = ?,
                task_run_id = ?
          WHERE id = ?`,
      ).run(taskId, taskRunId, autopilotRunId);

      db.exec("COMMIT");

      _scheduleAutopilotDispatch(
        {
          taskRunId,
          taskId,
          autopilotId: String(run.autopilot_id),
          agentSlug: String(autopilot.agent_id),
          prompt: String(run.proposed_title),
          source: String(run.source || "manual"),
        },
        opts.dispatchOpts,
      );

      _publishSafe("autopilotRunAccepted", {
        autopilotRunId,
        autopilotId: String(run.autopilot_id),
        taskId,
        taskRunId,
      });

      return { taskId, taskRunId };
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        /* ignore */
      }
      throw err;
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

// ============================================================================
// dismissProposal
// ============================================================================

/**
 * Dismiss a 'proposed' autopilot_runs row. No para_tasks side-effects.
 *
 * Emits `autopilotRunDismissed` on success.
 *
 * @param {string} autopilotRunId
 * @param {object} [opts]
 * @param {string} [opts.reason] - free-form text persisted to autopilot_runs.error.
 * @param {string} [opts.dbPath]
 * @param {import('node:sqlite').DatabaseSync} [opts.db]
 */
export function dismissProposal(autopilotRunId, opts = {}) {
  if (!autopilotRunId || typeof autopilotRunId !== "string") {
    throw new Error("dismissProposal: autopilotRunId is required");
  }
  const db = opts.db || openDb(opts.dbPath);
  const ownsDb = !opts.db;

  try {
    const run = db
      .prepare(
        `SELECT id, autopilot_id, status FROM autopilot_runs WHERE id = ?`,
      )
      .get(autopilotRunId);
    if (!run) {
      throw new Error(`dismissProposal: run ${autopilotRunId} not found`);
    }
    if (run.status !== "proposed") {
      throw new Error(
        `dismissProposal: run ${autopilotRunId} has status=${run.status}, can only dismiss status=proposed`,
      );
    }

    db.prepare(
      `UPDATE autopilot_runs
          SET status = 'dismissed',
              decided_at = datetime('now'),
              error = ?
        WHERE id = ?`,
    ).run(opts.reason || null, autopilotRunId);

    _publishSafe("autopilotRunDismissed", {
      autopilotRunId,
      autopilotId: String(run.autopilot_id),
      reason: opts.reason || null,
    });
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

// ============================================================================
// Export helpers for tests
// ============================================================================

export const __TEST_ONLY__ = {
  LIVE_STATES,
  TERMINAL_STATES,
  getLiveRuns,
  newAutopilotRunId,
  newTaskId,
  _fireAutoPath,
  _scheduleAutopilotDispatch,
};
