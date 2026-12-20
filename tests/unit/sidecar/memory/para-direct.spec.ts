/**
 * para-direct.mjs — direct-SQL PARA reads (SID-121).
 *
 * Verifies the three read commands run in-process against a real SQLite file
 * (no IPC), and that every failure/other-command path falls back to invoke.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

// Vite cannot bundle node:sqlite — load it at runtime like tasks/runs.spec.ts.
const require_ = createRequire(import.meta.url);
const { DatabaseSync } = require_('node:sqlite');

// @ts-expect-error - .mjs sidecar module
import { createParaRead } from '../../../../src-tauri/sidecar/memory/para-direct.mjs';

let tmpDir: string;
let dbPath: string;
let savedDbPath: string | undefined;

function seedDb(path: string) {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE para_tasks (
      id TEXT PRIMARY KEY, title TEXT, status TEXT, priority INTEGER,
      due_date TEXT, do_date TEXT, assignee TEXT, blocked_by TEXT,
      project_id TEXT, area_id TEXT, parent_id TEXT, url TEXT, notes TEXT,
      tags TEXT, is_archived INTEGER DEFAULT 0, source_path TEXT,
      created_at TEXT, updated_at TEXT, completed_at TEXT, seq INTEGER,
      created_by TEXT, completed_by TEXT, estimate_minutes INTEGER,
      recurrence TEXT, sort_order INTEGER, activity TEXT, session_id TEXT
    );
    CREATE TABLE para_projects (
      id TEXT PRIMARY KEY, name TEXT, status TEXT, path TEXT, description TEXT,
      metadata TEXT, created_at TEXT, updated_at TEXT, kind TEXT,
      priority INTEGER, deadline TEXT, area_id TEXT, owner TEXT, goal TEXT,
      start_date TEXT, estimated_completion TEXT, progress INTEGER,
      tags TEXT, heartbeat_cadence TEXT
    );
    CREATE TABLE para_areas (
      id TEXT PRIMARY KEY, name TEXT, status TEXT, path TEXT, description TEXT,
      metadata TEXT, created_at TEXT, updated_at TEXT, review_cadence TEXT,
      heartbeat_cadence TEXT, tags TEXT, responsibility TEXT, goals TEXT
    );
    CREATE TABLE para_inbox_items (
      id TEXT PRIMARY KEY, type TEXT, source TEXT, priority_score REAL,
      processed INTEGER DEFAULT 0, path TEXT, metadata TEXT,
      created_at TEXT, updated_at TEXT
    );
  `);
  db.prepare(
    `INSERT INTO para_projects (id, name, status, path, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run('proj_alpha', 'Alpha', 'active', '/vault/Projects/alpha', '2026-01-01', '2026-01-02');
  db.prepare(
    `INSERT INTO para_tasks (id, title, status, priority, due_date, project_id, is_archived, created_at, updated_at, tags, activity)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, '[]', '[]')`,
  ).run(
    'task_1',
    'Ship the fix',
    'in_progress',
    2,
    '2026-07-02',
    'proj_alpha',
    '2026-01-01',
    '2026-01-02',
  );
  db.prepare(
    `INSERT INTO para_tasks (id, title, status, priority, due_date, project_id, is_archived, created_at, updated_at, tags, activity)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, '[]', '[]')`,
  ).run('task_2', 'Done thing', 'done', 3, null, 'proj_alpha', '2026-01-01', '2026-01-03');
  db.prepare(
    `INSERT INTO para_inbox_items (id, type, source, processed, created_at, updated_at)
     VALUES (?, ?, ?, 0, ?, ?)`,
  ).run('inbox_1', 'note', 'chat', '2026-01-01', '2026-01-01');
  db.close();
}

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'orion-test-para-direct-'));
  dbPath = join(tmpDir, 'orion.db');
  seedDb(dbPath);
  savedDbPath = process.env.ORION_DB_PATH;
  process.env.ORION_DB_PATH = dbPath;
});

afterEach(() => {
  if (savedDbPath === undefined) delete process.env.ORION_DB_PATH;
  else process.env.ORION_DB_PATH = savedDbPath;
  rmSync(tmpDir, { recursive: true, force: true });
});

describe('createParaRead', () => {
  it('task_list runs direct SQL without touching invoke', async () => {
    const invoke = vi.fn();
    const paraRead = createParaRead(invoke);
    const result = await paraRead('task_list', { limit: 10 });
    expect(invoke).not.toHaveBeenCalled();
    expect(result.tasks).toHaveLength(2);
    expect(result.tasks.map((t: any) => t.id)).toContain('task_1');
  });

  it('task_list with includeCounts returns statusCounts/openCount/overdueCount', async () => {
    const invoke = vi.fn();
    const paraRead = createParaRead(invoke);
    const result = await paraRead('task_list', {
      includeCounts: true,
      todayDate: '2026-07-02',
      limit: 10,
    });
    expect(invoke).not.toHaveBeenCalled();
    expect(result.statusCounts).toMatchObject({ in_progress: 1, done: 1 });
    expect(result.openCount).toBe(1);
  });

  it('task_list todayOnly filters to due/do today', async () => {
    const invoke = vi.fn();
    const paraRead = createParaRead(invoke);
    const result = await paraRead('task_list', {
      todayOnly: true,
      todayDate: '2026-07-02',
      limit: 10,
    });
    expect(result.tasks).toHaveLength(1);
    expect(result.tasks[0].id).toBe('task_1');
  });

  it('para_list_entities returns projects', async () => {
    const invoke = vi.fn();
    const paraRead = createParaRead(invoke);
    const result = await paraRead('para_list_entities', { type: 'project', limit: 10 });
    expect(invoke).not.toHaveBeenCalled();
    expect(result.entities).toHaveLength(1);
    expect(result.entities[0].id).toBe('proj_alpha');
  });

  it('para_list_inbox returns items', async () => {
    const invoke = vi.fn();
    const paraRead = createParaRead(invoke);
    const result = await paraRead('para_list_inbox', { limit: 10 });
    expect(invoke).not.toHaveBeenCalled();
    expect(result.items).toHaveLength(1);
    expect(result.items[0].id).toBe('inbox_1');
  });

  it('falls back to invoke when ORION_DB_PATH is unset', async () => {
    delete process.env.ORION_DB_PATH;
    const invoke = vi.fn().mockResolvedValue({ tasks: [], fromInvoke: true });
    const paraRead = createParaRead(invoke);
    const result = await paraRead('task_list', { limit: 5 });
    expect(invoke).toHaveBeenCalledWith('task_list', { limit: 5 });
    expect(result.fromInvoke).toBe(true);
  });

  it('falls back to invoke when the direct read throws (invalid filter)', async () => {
    const invoke = vi.fn().mockResolvedValue({ tasks: [], fromInvoke: true });
    const paraRead = createParaRead(invoke);
    // todayOnly without todayDate throws in para-db.mjs → must fall back
    const result = await paraRead('task_list', { todayOnly: true });
    expect(invoke).toHaveBeenCalled();
    expect(result.fromInvoke).toBe(true);
  });

  it('passes non-direct commands straight through to invoke', async () => {
    const invoke = vi.fn().mockResolvedValue({ ok: true });
    const paraRead = createParaRead(invoke);
    const result = await paraRead('memory_search', { query: 'x' });
    expect(invoke).toHaveBeenCalledWith('memory_search', { query: 'x' });
    expect(result.ok).toBe(true);
  });
});

describe('archived-project exclusion (task_list)', () => {
  // Regression guard: archiving a project must hide its still-open tasks from
  // unscoped task_list reads (agent parity with the Command Center fix,
  // 2026-07-04). Explicit projectId reads keep returning them.
  function seedArchivedProject() {
    const db = new DatabaseSync(dbPath);
    db.prepare(
      `INSERT INTO para_projects (id, name, status, path, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run('proj_cold', 'Cold Storage', 'archived', '/vault/Archive/Projects/2026-06/cold', '2026-01-01', '2026-06-29');
    db.prepare(
      `INSERT INTO para_tasks (id, title, status, priority, due_date, project_id, is_archived, created_at, updated_at, tags, activity)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, '[]', '[]')`,
    ).run('task_cold', 'Leftover open task', 'todo', 2, null, 'proj_cold', '2026-01-01', '2026-01-02');
    db.close();
  }

  it('unscoped task_list excludes open tasks under archived projects', async () => {
    seedArchivedProject();
    const paraRead = createParaRead(vi.fn());
    const result = await paraRead('task_list', { limit: 10 });
    const ids = result.tasks.map((t: any) => t.id);
    expect(ids).not.toContain('task_cold');
    expect(ids).toContain('task_1');
  });

  it('project-scoped task_list still returns the archived project tasks', async () => {
    seedArchivedProject();
    const paraRead = createParaRead(vi.fn());
    const result = await paraRead('task_list', { projectId: 'proj_cold', limit: 10 });
    expect(result.tasks.map((t: any) => t.id)).toContain('task_cold');
  });

  it('projectless tasks stay visible in unscoped reads', async () => {
    const db = new DatabaseSync(dbPath);
    db.prepare(
      `INSERT INTO para_tasks (id, title, status, priority, due_date, project_id, is_archived, created_at, updated_at, tags, activity)
       VALUES (?, ?, ?, ?, ?, NULL, 0, ?, ?, '[]', '[]')`,
    ).run('task_free', 'No project', 'todo', 3, null, '2026-01-01', '2026-01-02');
    db.close();
    const paraRead = createParaRead(vi.fn());
    const result = await paraRead('task_list', { limit: 10 });
    expect(result.tasks.map((t: any) => t.id)).toContain('task_free');
  });
});
