#!/usr/bin/env node
/**
 * Load test for task_run_messages write path
 * (WFS-multica-backend-port, IMPL-011 exit gate)
 *
 * Simulates N concurrent runs × M messages each via direct node:sqlite
 * writes mirroring `sidecar/tasks/message-log.mjs` semantics. Measures:
 *
 *   - per-run seq gap-free invariant (seq starts at 1, increments by 1)
 *   - total wall-clock to flush
 *   - CPU time (user + sys)
 *
 * This is an offline approximation — it does NOT exercise the 50ms
 * batch-flush logic in Rust or the Tauri IPC emit path. For an end-to-end
 * perf test, run the desktop app under the same load via a Playwright
 * harness; that's out of scope for IMPL-011.
 *
 * Usage:
 *   node scripts/load-test-task-run-messages.mjs [--runs=100] [--msgs=100]
 *
 * Defaults: 100 runs × 100 messages = 10_000 writes.
 */

import { createRequire } from "module";
import { mkdtempSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { randomBytes } from "crypto";

const require_ = createRequire(import.meta.url);
const { DatabaseSync } = require_("node:sqlite");

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .filter((a) => a.startsWith("--"))
    .map((a) => {
      const [k, v] = a.replace(/^--/, "").split("=");
      return [k, v ?? "true"];
    }),
);

const RUNS = Number(args.runs ?? 100);
const MSGS = Number(args.msgs ?? 100);
const TOTAL = RUNS * MSGS;

function newId(prefix) {
  return `${prefix}_${Date.now()}_${randomBytes(4).toString("hex")}`;
}

function setupSchema(db) {
  db.exec(`
    CREATE TABLE agents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      source_path TEXT NOT NULL
    );
    CREATE TABLE para_tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'todo'
    );
    CREATE TABLE para_task_runs (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES para_tasks(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL REFERENCES agents(id),
      status TEXT NOT NULL DEFAULT 'queued',
      source TEXT NOT NULL DEFAULT 'manual',
      started_at TEXT,
      completed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE task_run_messages (
      id TEXT PRIMARY KEY,
      task_run_id TEXT NOT NULL REFERENCES para_task_runs(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      type TEXT NOT NULL,
      tool TEXT,
      input_json TEXT,
      output_json TEXT,
      content TEXT,
      is_error INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (task_run_id, seq)
    );
    CREATE INDEX idx_trm_run_seq ON task_run_messages (task_run_id, seq);
  `);
}

function seedRuns(db, runsCount) {
  const agentId = newId("agent");
  db.prepare(
    `INSERT INTO agents (id, name, slug, source_path) VALUES (?, ?, ?, ?)`,
  ).run(agentId, "Load Test Agent", "loadtest", "/tmp/noop.md");

  const taskId = newId("task");
  db.prepare(
    `INSERT INTO para_tasks (id, title, status) VALUES (?, ?, 'queued')`,
  ).run(taskId, "Load test task");

  const runIds = [];
  const stmt = db.prepare(
    `INSERT INTO para_task_runs (id, task_id, agent_id, status, source) VALUES (?, ?, ?, 'running', 'manual')`,
  );
  for (let i = 0; i < runsCount; i++) {
    const runId = newId("run");
    stmt.run(runId, taskId, agentId);
    runIds.push(runId);
  }
  return runIds;
}

function runLoadTest() {
  const tmp = mkdtempSync(join(tmpdir(), "orion-load-test-"));
  const dbPath = join(tmp, "test.db");
  const db = new DatabaseSync(dbPath);
  setupSchema(db);

  const runIds = seedRuns(db, RUNS);

  const insert = db.prepare(
    `INSERT INTO task_run_messages
      (id, task_run_id, seq, type, tool, input_json, output_json, content, is_error, created_at)
     VALUES (?, ?, ?, 'text', NULL, NULL, NULL, ?, 0, datetime('now'))`,
  );

  const cpuStart = process.cpuUsage();
  const wallStart = process.hrtime.bigint();

  // Interleave writes across runs to mimic concurrent flushes.
  db.exec("BEGIN");
  for (let seq = 1; seq <= MSGS; seq++) {
    for (const runId of runIds) {
      const id = newId("msg");
      insert.run(id, runId, seq, `event ${seq}`);
    }
  }
  db.exec("COMMIT");

  const wallEnd = process.hrtime.bigint();
  const cpuEnd = process.cpuUsage(cpuStart);
  const wallMs = Number(wallEnd - wallStart) / 1_000_000;
  const cpuMs = (cpuEnd.user + cpuEnd.system) / 1000;

  // Integrity: seq must be contiguous 1..MSGS for each run.
  let gaps = 0;
  const gapStmt = db.prepare(
    `SELECT seq FROM task_run_messages WHERE task_run_id = ? ORDER BY seq ASC`,
  );
  for (const runId of runIds) {
    const rows = gapStmt.all(runId);
    for (let i = 0; i < rows.length; i++) {
      if (Number(rows[i].seq) !== i + 1) {
        gaps++;
        break;
      }
    }
  }

  const { total } = db
    .prepare(`SELECT COUNT(*) AS total FROM task_run_messages`)
    .get();

  db.close();
  rmSync(tmp, { recursive: true, force: true });

  return {
    runs: RUNS,
    msgsPerRun: MSGS,
    totalWrites: TOTAL,
    actualWrites: Number(total),
    wallMs: Number(wallMs.toFixed(2)),
    cpuMs: Number(cpuMs.toFixed(2)),
    writesPerSec: Math.round(TOTAL / (wallMs / 1000)),
    gapsDetected: gaps,
  };
}

const report = runLoadTest();
process.stdout.write(JSON.stringify(report, null, 2) + "\n");

const failed = report.gapsDetected > 0 || report.actualWrites !== TOTAL;
process.exit(failed ? 1 : 0);
