/**
 * Tests for Phase 3 · 3f — getRecentAgentActivity() in memory-recall.mjs.
 *
 * The "Recent PARA agent activity" context block was rebuilt to source from the
 * first-class `para_task_runs` table (joined with `agents` for the display name
 * and `para_tasks` for the task title), replacing the retired
 * `.orion/agent-states/*.md` regex-scrape.
 *
 * Covers:
 *  1. ORION_DB_PATH unset            → null (no throw)
 *  2. para_task_runs table absent    → null (no throw)
 *  3. empty / no-recent runs         → null
 *  4. a recent run                   → formatted line (name + status + title + "Nh ago")
 *  5. runs older than 24h            → excluded
 *  6. ordering newest-first, cap 5
 *
 * Uses node:sqlite via an out-of-process seed script (same pattern as
 * memory-recall-vector.spec.ts). vi.resetModules() per test gives each case a
 * fresh module instance so the 30s in-module cache cannot leak across tests.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, writeFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { execSync } from 'child_process';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function runNodeScript(script: string, tmpDir: string): void {
  const scriptPath = join(tmpDir, `_seed_${Date.now()}_${Math.random().toString(36).slice(2)}.cjs`);
  writeFileSync(scriptPath, script);
  try {
    execSync(`node ${scriptPath}`, { encoding: 'utf-8', timeout: 5000 });
  } finally {
    try { rmSync(scriptPath); } catch { /* ignore */ }
  }
}

interface SeedRun {
  id: string;
  agentId: string;       // e.g. 'agent_architect'
  agentName: string;     // e.g. 'architect'
  taskId: string;
  taskTitle: string;
  status: string;        // e.g. 'completed'
  /** SQL expression for completed_at, e.g. "datetime('now','-2 hours')" */
  completedAtExpr: string;
}

/** Create a seeded DB with agents + para_tasks + para_task_runs (no-FK test schema). */
function seedDb(dbPath: string, tmpDir: string, runs: SeedRun[]): void {
  const agents = new Map<string, string>();
  const tasks = new Map<string, string>();
  for (const r of runs) {
    agents.set(r.agentId, r.agentName);
    tasks.set(r.taskId, r.taskTitle);
  }

  const agentInserts = [...agents.entries()]
    .map(([id, name]) =>
      `db.prepare("INSERT OR IGNORE INTO agents (id, name) VALUES (?, ?)").run(${JSON.stringify(id)}, ${JSON.stringify(name)});`)
    .join('\n');
  const taskInserts = [...tasks.entries()]
    .map(([id, title]) =>
      `db.prepare("INSERT OR IGNORE INTO para_tasks (id, title) VALUES (?, ?)").run(${JSON.stringify(id)}, ${JSON.stringify(title)});`)
    .join('\n');
  // completed_at is the first COALESCE branch, so it alone controls the recency
  // window + the displayed age. created_at defaults to now (unused here).
  const runInserts = runs
    .map((r) =>
      `db.prepare("INSERT INTO para_task_runs (id, task_id, agent_id, status, completed_at) VALUES (?, ?, ?, ?, ${r.completedAtExpr})")` +
      `.run(${JSON.stringify(r.id)}, ${JSON.stringify(r.taskId)}, ${JSON.stringify(r.agentId)}, ${JSON.stringify(r.status)});`)
    .join('\n');

  const script = `
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(${JSON.stringify(dbPath)});
db.exec(\`
  CREATE TABLE IF NOT EXISTS agents (id TEXT PRIMARY KEY, name TEXT);
  CREATE TABLE IF NOT EXISTS para_tasks (id TEXT PRIMARY KEY, title TEXT);
  CREATE TABLE IF NOT EXISTS para_task_runs (
    id TEXT PRIMARY KEY,
    task_id TEXT,
    agent_id TEXT NOT NULL,
    status TEXT,
    dispatched_at TEXT,
    started_at TEXT,
    completed_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
\`);
${agentInserts}
${taskInserts}
${runInserts}
db.close();
`;
  runNodeScript(script, tmpDir);
}

// ---------------------------------------------------------------------------
// Module under test (fresh per test → fresh in-module cache)
// ---------------------------------------------------------------------------

let getRecentAgentActivity: () => string | null;

beforeEach(async () => {
  vi.resetModules();
  const mod = await import('../../../src-tauri/sidecar/hooks/context/memory-recall.mjs');
  getRecentAgentActivity = mod.getRecentAgentActivity;
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('getRecentAgentActivity (Phase 3 · 3f)', () => {
  const testDir = join(tmpdir(), `orion-agent-activity-test-${process.pid}`);
  let dbPath: string;

  beforeEach(() => {
    mkdirSync(testDir, { recursive: true });
    dbPath = join(testDir, `runs-${Math.random().toString(36).slice(2)}.db`);
  });

  afterEach(() => {
    rmSync(testDir, { recursive: true, force: true });
    delete process.env.ORION_DB_PATH;
  });

  it('returns null when ORION_DB_PATH is unset', () => {
    delete process.env.ORION_DB_PATH;
    expect(getRecentAgentActivity()).toBeNull();
  });

  it('returns null when the para_task_runs table is absent', () => {
    runNodeScript(
      `const { DatabaseSync } = require('node:sqlite'); new DatabaseSync(${JSON.stringify(dbPath)}).close();`,
      testDir,
    );
    process.env.ORION_DB_PATH = dbPath;
    expect(getRecentAgentActivity()).toBeNull();
  });

  it('returns null when there are no recent runs', () => {
    seedDb(dbPath, testDir, []);
    process.env.ORION_DB_PATH = dbPath;
    expect(getRecentAgentActivity()).toBeNull();
  });

  it('formats a recent run with agent name, status, and task title', () => {
    seedDb(dbPath, testDir, [
      {
        id: 'run-1',
        agentId: 'agent_architect',
        agentName: 'architect',
        taskId: 'task-1',
        taskTitle: 'Draft the auth design',
        status: 'completed',
        completedAtExpr: "datetime('now','-2 hours')",
      },
    ]);
    process.env.ORION_DB_PATH = dbPath;

    const out = getRecentAgentActivity();
    expect(out).not.toBeNull();
    expect(out).toContain('Recent PARA agent activity:');
    expect(out).toMatch(/- architect: \d+h ago/);
    expect(out).toContain('completed');
    expect(out).toContain('Draft the auth design');
  });

  it('excludes runs older than 24h', () => {
    seedDb(dbPath, testDir, [
      {
        id: 'run-old',
        agentId: 'agent_seeker',
        agentName: 'seeker',
        taskId: 'task-2',
        taskTitle: 'Stale task',
        status: 'completed',
        completedAtExpr: "datetime('now','-2 days')",
      },
    ]);
    process.env.ORION_DB_PATH = dbPath;
    expect(getRecentAgentActivity()).toBeNull();
  });

  it('orders newest-first and caps at 5 runs', () => {
    const runs: SeedRun[] = [];
    for (let i = 0; i < 6; i++) {
      runs.push({
        id: `run-${i}`,
        agentId: `agent_a${i}`,
        agentName: `a${i}`,
        taskId: `task-${i}`,
        taskTitle: `Task ${i}`,
        status: 'completed',
        // a0 = 1h ago (newest) … a5 = 6h ago (oldest, dropped by LIMIT 5)
        completedAtExpr: `datetime('now','-${i + 1} hours')`,
      });
    }
    seedDb(dbPath, testDir, runs);
    process.env.ORION_DB_PATH = dbPath;

    const out = getRecentAgentActivity();
    expect(out).not.toBeNull();
    const lines = out!.split('\n').filter((l) => l.startsWith('- '));
    expect(lines.length).toBe(5);
    // newest first → a0 leads, a5 (oldest) dropped
    expect(lines[0]).toContain('a0:');
    expect(out).not.toContain('a5:');
  });
});
