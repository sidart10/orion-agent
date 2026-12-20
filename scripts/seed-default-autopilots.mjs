#!/usr/bin/env node
/**
 * Seed default autopilots (WFS-multica-backend-port, IMPL-004).
 *
 * Idempotent: safe to run on every sidecar startup. Uses deterministic IDs
 * so repeat calls upsert rather than duplicate.
 *
 * Ships one default: "Daily morning brief".
 *   • schedule trigger fires at 08:00 local (cron `0 8 * * *`)
 *   • acceptance_mode = 'suggest' — AI-WITH-YOU rule #2 (no silent push)
 *   • first fire produces a PROPOSAL in the inbox; user accepts to dispatch
 *
 * The seed refuses to run if no agent exists that could own the autopilot.
 * We look up by slug `planner` first, then fall back to any single 'active'
 * agent; if neither is present we log and exit cleanly (a later run
 * tries again once agents have been backfilled).
 *
 * Usage:
 *   node scripts/seed-default-autopilots.mjs
 *
 * Exits 0 on success or graceful no-op, non-zero only on unexpected error.
 */

import { createRequire } from "module";

const _require = createRequire(import.meta.url);

const DEFAULT_AUTOPILOTS = [
  {
    id: "auto_seed_daily_morning_brief",
    triggerId: "atrig_seed_daily_morning_brief",
    name: "Daily morning brief",
    description:
      "Every weekday morning, the planner agent proposes a brief with yesterday's wins, today's top 3, and blockers. AI-WITH-YOU: proposes only; you click Accept to dispatch.",
    taskTitleTemplate: "Morning brief — {{date}}",
    priority: 2,
    acceptanceMode: "suggest",
    concurrencyPolicy: "skip",
    agentSlugCandidates: ["planner", "chronicler", "scribe"],
    trigger: {
      kind: "schedule",
      cronExpression: "0 8 * * 1-5", // weekdays at 08:00 local
      timezone: "UTC",
      label: "Weekdays 08:00 UTC",
    },
  },
];

function openDb(dbPath) {
  const { DatabaseSync } = _require("node:sqlite");
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA foreign_keys = ON");
  } catch {
    /* non-fatal */
  }
  return db;
}

function resolveAgent(db, slugs) {
  for (const slug of slugs) {
    const row = db
      .prepare(`SELECT id FROM agents WHERE slug = ? AND is_archived = 0`)
      .get(slug);
    if (row) return String(row.id);
  }
  // Fallback: any non-archived agent.
  const anyAgent = db
    .prepare(
      `SELECT id FROM agents WHERE is_archived = 0 ORDER BY created_at ASC LIMIT 1`,
    )
    .get();
  return anyAgent ? String(anyAgent.id) : null;
}

function tablesExist(db) {
  const tables = db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type='table' AND name IN ('agents', 'autopilots', 'autopilot_triggers')`,
    )
    .all()
    .map((r) => String(r.name));
  return (
    tables.includes("agents") &&
    tables.includes("autopilots") &&
    tables.includes("autopilot_triggers")
  );
}

function seedOne(db, seed) {
  const agentId = resolveAgent(db, seed.agentSlugCandidates);
  if (!agentId) {
    return { seeded: false, reason: "no_agent_available" };
  }

  // Upsert autopilot row (deterministic id).
  db.prepare(
    `INSERT INTO autopilots (
        id, name, description, agent_id, task_title_template, priority,
        status, acceptance_mode, concurrency_policy,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, datetime('now'), datetime('now'))
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        description = excluded.description,
        task_title_template = excluded.task_title_template,
        priority = excluded.priority,
        updated_at = datetime('now')`,
  ).run(
    seed.id,
    seed.name,
    seed.description,
    agentId,
    seed.taskTitleTemplate,
    seed.priority,
    seed.acceptanceMode,
    seed.concurrencyPolicy,
  );

  // Upsert trigger row (deterministic id).
  db.prepare(
    `INSERT INTO autopilot_triggers (
        id, autopilot_id, kind, enabled, cron_expression, timezone,
        label, created_at, updated_at
      ) VALUES (?, ?, ?, 1, ?, ?, ?, datetime('now'), datetime('now'))
      ON CONFLICT(id) DO UPDATE SET
        kind = excluded.kind,
        cron_expression = excluded.cron_expression,
        timezone = excluded.timezone,
        label = excluded.label,
        updated_at = datetime('now')`,
  ).run(
    seed.triggerId,
    seed.id,
    seed.trigger.kind,
    seed.trigger.cronExpression,
    seed.trigger.timezone,
    seed.trigger.label,
  );

  return { seeded: true, autopilotId: seed.id, agentId };
}

/**
 * Public entry point for direct invocation (bottom of this file) and for
 * tests/integration/autopilot-lifecycle.spec.ts. No sidecar code calls it.
 *
 * @param {object} [opts]
 * @param {string} [opts.dbPath] - vault DB path; default ORION_DB_PATH env.
 * @returns {{ ran: boolean, results: Array<object> }}
 */
export function seedDefaultAutopilots(opts = {}) {
  const dbPath = opts.dbPath || process.env.ORION_DB_PATH;
  if (!dbPath) {
    return {
      ran: false,
      reason: "no_db_path",
      results: [],
    };
  }
  const db = openDb(dbPath);
  try {
    if (!tablesExist(db)) {
      return { ran: false, reason: "tables_missing", results: [] };
    }
    const results = DEFAULT_AUTOPILOTS.map((seed) => ({
      id: seed.id,
      ...seedOne(db, seed),
    }));
    return { ran: true, results };
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
}

// Allow direct invocation: `node scripts/seed-default-autopilots.mjs`.
if (import.meta.url === `file://${process.argv[1]}`) {
  const report = seedDefaultAutopilots();
  // Deliberately write to stdout so the user / CI can see what happened.
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  process.exit(0);
}
