/**
 * Tests for JSON output mode in para-db.mjs
 *
 * Validates that listTasks, listEntities, listInbox return properly
 * structured JSON data (camelCase objects, not markdown).
 *
 * Uses an in-memory SQLite database (node:sqlite DatabaseSync).
 */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { createRequire } from 'module';

const _require = createRequire(import.meta.url);
const { DatabaseSync } = _require('node:sqlite');

// Dynamic import of .mjs module
let mod: any;

beforeAll(async () => {
  mod = await import('../../../../src-tauri/sidecar/cli/lib/para-db.mjs');
});

// ---------------------------------------------------------------------------
// Schema setup
// ---------------------------------------------------------------------------

const CREATE_TASKS_TABLE = `
  CREATE TABLE IF NOT EXISTS para_tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    status TEXT DEFAULT 'todo',
    priority INTEGER DEFAULT 3,
    due_date TEXT,
    do_date TEXT,
    assignee TEXT,
    blocked_by TEXT,
    project_id TEXT,
    area_id TEXT,
    parent_id TEXT,
    url TEXT,
    notes TEXT,
    tags TEXT DEFAULT '[]',
    is_archived INTEGER DEFAULT 0,
    source_path TEXT,
    created_at TEXT,
    updated_at TEXT,
    completed_at TEXT,
    seq INTEGER,
    created_by TEXT,
    completed_by TEXT,
    estimate_minutes INTEGER,
    recurrence TEXT,
    sort_order INTEGER,
    activity TEXT DEFAULT '[]',
    session_id TEXT
  )
`;

const CREATE_PROJECTS_TABLE = `
  CREATE TABLE IF NOT EXISTS para_projects (
    id TEXT PRIMARY KEY, name TEXT, status TEXT DEFAULT 'active',
    path TEXT, description TEXT, metadata TEXT,
    created_at TEXT, updated_at TEXT,
    kind TEXT,
    priority TEXT, deadline TEXT, area_id TEXT, owner TEXT, goal TEXT,
    start_date TEXT, estimated_completion TEXT, progress INTEGER,
    tags TEXT, heartbeat_cadence TEXT
  )
`;

const CREATE_AREAS_TABLE = `
  CREATE TABLE IF NOT EXISTS para_areas (
    id TEXT PRIMARY KEY, name TEXT, status TEXT DEFAULT 'active',
    path TEXT, description TEXT, metadata TEXT,
    created_at TEXT, updated_at TEXT,
    review_cadence TEXT, heartbeat_cadence TEXT, tags TEXT,
    responsibility TEXT, goals TEXT
  )
`;

const CREATE_RESOURCES_TABLE = `
  CREATE TABLE IF NOT EXISTS para_resources (
    id TEXT PRIMARY KEY, name TEXT, status TEXT DEFAULT 'active',
    path TEXT, description TEXT, metadata TEXT,
    created_at TEXT, updated_at TEXT,
    category TEXT, tags TEXT, type TEXT, source_url TEXT
  )
`;

const CREATE_INBOX_TABLE = `
  CREATE TABLE IF NOT EXISTS para_inbox_items (
    id TEXT PRIMARY KEY, type TEXT, source TEXT,
    priority_score INTEGER, processed INTEGER DEFAULT 0,
    path TEXT, metadata TEXT,
    created_at TEXT, updated_at TEXT
  )
`;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createDb(): any {
  const db = new DatabaseSync(':memory:');
  db.exec(CREATE_TASKS_TABLE);
  db.exec(CREATE_PROJECTS_TABLE);
  db.exec(CREATE_AREAS_TABLE);
  db.exec(CREATE_RESOURCES_TABLE);
  db.exec(CREATE_INBOX_TABLE);
  return db;
}

function insertTask(db: any, overrides: Record<string, any> = {}) {
  const defaults = {
    id: `task_test${Date.now()}${Math.random().toString(36).slice(2, 6)}`,
    title: 'Test task',
    status: 'todo',
    priority: 3,
    is_archived: 0,
    tags: '[]',
    activity: '[]',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    seq: 1,
    created_by: 'test',
    project_id: null as string | null,
    area_id: null as string | null,
    due_date: null as string | null,
    do_date: null as string | null,
    assignee: null as string | null,
    blocked_by: null as string | null,
    parent_id: null as string | null,
    url: null as string | null,
    notes: null as string | null,
    source_path: null as string | null,
    completed_at: null as string | null,
    completed_by: null as string | null,
    estimate_minutes: null as number | null,
    recurrence: null as string | null,
    sort_order: null as number | null,
    session_id: null as string | null,
  };
  const row = { ...defaults, ...overrides };
  db.prepare(`
    INSERT INTO para_tasks (id, title, status, priority, is_archived, tags, activity,
      created_at, updated_at, seq, created_by, project_id, area_id, due_date, do_date,
      assignee, blocked_by, parent_id, url, notes, source_path, completed_at,
      completed_by, estimate_minutes, recurrence, sort_order, session_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    row.id, row.title, row.status, row.priority, row.is_archived,
    row.tags, row.activity, row.created_at, row.updated_at, row.seq,
    row.created_by, row.project_id ?? null, row.area_id ?? null,
    row.due_date ?? null, row.do_date ?? null,
    row.assignee ?? null, row.blocked_by ?? null,
    row.parent_id ?? null, row.url ?? null, row.notes ?? null,
    row.source_path ?? null, row.completed_at ?? null,
    row.completed_by ?? null, row.estimate_minutes ?? null,
    row.recurrence ?? null, row.sort_order ?? null, row.session_id ?? null,
  );
  return row;
}

function insertProject(db: any, overrides: Record<string, any> = {}) {
  const defaults = {
    id: `proj_test${Date.now()}`,
    name: 'Test Project',
    status: 'active',
    path: '/tmp/Projects/test-project',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  const row = { ...defaults, ...overrides };
  db.prepare(`
    INSERT INTO para_projects (id, name, status, path, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(row.id, row.name, row.status, row.path, row.created_at, row.updated_at);
  return row;
}

function insertInboxItem(db: any, overrides: Record<string, any> = {}) {
  const defaults = {
    id: `inbox_test${Date.now()}`,
    type: 'capture',
    source: 'chat',
    priority_score: 50,
    processed: 0,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  const row = { ...defaults, ...overrides };
  db.prepare(`
    INSERT INTO para_inbox_items (id, type, source, priority_score, processed, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(row.id, row.type, row.source, row.priority_score, row.processed, row.created_at, row.updated_at);
  return row;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('para-db.mjs JSON output', () => {
  let db: any;

  beforeEach(() => {
    db = createDb();
  });

  // ── listTasks ───────────────────────────────────────────────────────

  describe('listTasks', () => {
    it('returns {tasks: [], count: 0} for empty database', () => {
      const result = mod.listTasks(db, {});
      expect(result).toEqual({ tasks: [], count: 0 });
    });

    it('returns array of camelCase task objects', () => {
      insertTask(db, {
        id: 'task_cameltest001',
        title: 'CamelCase test',
        due_date: '2026-04-01',
        project_id: 'proj_abc',
      });

      const result = mod.listTasks(db, {});
      expect(result.tasks).toHaveLength(1);

      const task = result.tasks[0];
      // Verify camelCase field names
      expect(task.id).toBe('task_cameltest001');
      expect(task.title).toBe('CamelCase test');
      expect(task.dueDate).toBe('2026-04-01');
      expect(task.projectId).toBe('proj_abc');
      // Verify snake_case fields do NOT appear
      expect(task.due_date).toBeUndefined();
      expect(task.project_id).toBeUndefined();
    });

    it('filters by status', () => {
      insertTask(db, { id: 'task_doing_001', status: 'in_progress', title: 'In progress' });
      insertTask(db, { id: 'task_todo_001', status: 'todo', title: 'Pending' });

      const result = mod.listTasks(db, { status: 'in_progress' });
      expect(result.tasks).toHaveLength(1);
      expect(result.tasks[0].status).toBe('in_progress');
    });

    it('filters canonical statuses across legacy rows and returns canonical statuses', () => {
      insertTask(db, { id: 'task_registered', status: 'registered', title: 'Registered legacy' });
      insertTask(db, { id: 'task_planned', status: 'planned', title: 'Planned legacy' });
      insertTask(db, { id: 'task_executing', status: 'executing', title: 'Executing legacy' });
      insertTask(db, { id: 'task_completed', status: 'completed', title: 'Completed legacy' });
      insertTask(db, { id: 'task_paused', status: 'paused', title: 'Paused legacy' });

      const todo = mod.listTasks(db, { status: 'todo', sortBy: 'seq' });
      expect(todo.count).toBe(2);
      expect(todo.tasks.map((task: any) => task.status)).toEqual(['todo', 'todo']);

      const inProgress = mod.listTasks(db, { status: 'in_progress' });
      expect(inProgress.count).toBe(1);
      expect(inProgress.tasks[0].status).toBe('in_progress');

      const done = mod.listTasks(db, { status: 'done' });
      expect(done.count).toBe(1);
      expect(done.tasks[0].status).toBe('done');

      const blocked = mod.listTasks(db, { status: 'blocked' });
      expect(blocked.count).toBe(1);
      expect(blocked.tasks[0].status).toBe('blocked');
    });

    it('filters by projectId', () => {
      insertTask(db, { id: 'task_proj_a1', project_id: 'proj_a', title: 'A1' });
      insertTask(db, { id: 'task_proj_b1', project_id: 'proj_b', title: 'B1' });

      const result = mod.listTasks(db, { projectId: 'proj_a' });
      expect(result.tasks).toHaveLength(1);
      expect(result.tasks[0].title).toBe('A1');
    });

    it('excludes archived tasks', () => {
      insertTask(db, { id: 'task_active_01', title: 'Active', is_archived: 0 });
      insertTask(db, { id: 'task_archived01', title: 'Archived', is_archived: 1 });

      const result = mod.listTasks(db, {});
      expect(result.tasks).toHaveLength(1);
      expect(result.tasks[0].title).toBe('Active');
    });

    it('returns exact count instead of sampled task length', () => {
      insertTask(db, { id: 'task_count_1', title: 'Count 1' });
      insertTask(db, { id: 'task_count_2', title: 'Count 2' });
      insertTask(db, { id: 'task_count_3', title: 'Count 3' });

      const result = mod.listTasks(db, { limit: 1 });
      expect(result.tasks).toHaveLength(1);
      expect(result.count).toBe(3);
    });

    it('todayOnly uses canonical open predicates and excludes archived rows', () => {
      insertTask(db, {
        id: 'task_today_open',
        title: 'Today open',
        status: 'registered',
        do_date: '2026-06-23',
      });
      insertTask(db, {
        id: 'task_today_done',
        title: 'Today done',
        status: 'completed',
        do_date: '2026-06-23',
      });
      insertTask(db, {
        id: 'task_today_archived',
        title: 'Today archived',
        status: 'todo',
        do_date: '2026-06-23',
        is_archived: 1,
      });

      const result = mod.listTasks(db, { todayOnly: true, todayDate: '2026-06-23' });
      expect(result.count).toBe(1);
      expect(result.tasks[0].id).toBe('task_today_open');
      expect(result.tasks[0].status).toBe('todo');
    });

    it('overdueOnly does not count legacy completed rows as overdue', () => {
      insertTask(db, {
        id: 'task_overdue_open',
        title: 'Overdue open',
        status: 'planned',
        due_date: '2026-06-20',
      });
      insertTask(db, {
        id: 'task_overdue_done',
        title: 'Overdue done',
        status: 'completed',
        due_date: '2026-06-20',
      });

      const result = mod.listTasks(db, { overdueOnly: true, todayDate: '2026-06-23' });
      expect(result.count).toBe(1);
      expect(result.tasks[0].id).toBe('task_overdue_open');
      expect(result.tasks[0].status).toBe('todo');
    });

    it('includeCounts returns exact canonical aggregates', () => {
      insertTask(db, { id: 'task_agg_registered', status: 'registered', title: 'Registered' });
      insertTask(db, { id: 'task_agg_planned', status: 'planned', title: 'Planned' });
      insertTask(db, { id: 'task_agg_executing', status: 'executing', title: 'Executing' });
      insertTask(db, { id: 'task_agg_paused', status: 'paused', title: 'Paused' });
      insertTask(db, {
        id: 'task_agg_completed',
        status: 'completed',
        title: 'Completed',
        due_date: '2026-06-20',
      });

      const result = mod.listTasks(db, { limit: 2, includeCounts: true, todayDate: '2026-06-23' });
      expect(result.tasks).toHaveLength(2);
      expect(result.count).toBe(5);
      expect(result.statusCounts).toEqual({
        blocked: 1,
        done: 1,
        in_progress: 1,
        todo: 2,
      });
      expect(result.openCount).toBe(4);
      expect(result.overdueCount).toBe(0);
    });

    it('parses tags JSON into array', () => {
      insertTask(db, {
        id: 'task_tagparse01',
        title: 'Tagged',
        tags: '["bug","p1"]',
      });

      const result = mod.listTasks(db, {});
      expect(result.tasks[0].tags).toEqual(['bug', 'p1']);
    });

    it('parses activity JSON into array', () => {
      insertTask(db, {
        id: 'task_actparse01',
        title: 'Active',
        activity: '[{"at":"2026-03-01","action":"created","by":"user"}]',
      });

      const result = mod.listTasks(db, {});
      expect(result.tasks[0].activity).toEqual([
        { at: '2026-03-01', action: 'created', by: 'user' },
      ]);
    });

    it('throws on invalid status', () => {
      expect(() => mod.listTasks(db, { status: 'invalid' })).toThrow('Invalid status');
    });

    it('throws on invalid priority', () => {
      expect(() => mod.listTasks(db, { priority: 'critical' })).toThrow('Invalid priority');
    });
  });

  // ── listEntities ────────────────────────────────────────────────────

  describe('listEntities', () => {
    it('returns {entities, count, type} for projects', () => {
      insertProject(db, { id: 'proj_list_01', name: 'Project One' });
      insertProject(db, { id: 'proj_list_02', name: 'Project Two' });

      const result = mod.listEntities(db, { type: 'project' });
      expect(result.type).toBe('project');
      expect(result.count).toBe(2);
      expect(result.entities).toHaveLength(2);
    });

    it('returns camelCase entity fields', () => {
      insertProject(db, {
        id: 'proj_camel_01',
        name: 'CamelTest',
        area_id: 'area_x',
        start_date: '2026-01-01',
      });
      // Need to add area_id and start_date columns for this insert
      db.prepare(
        'UPDATE para_projects SET area_id = ?, start_date = ? WHERE id = ?',
      ).run('area_x', '2026-01-01', 'proj_camel_01');

      const result = mod.listEntities(db, { type: 'project' });
      const entity = result.entities[0];
      expect(entity.id).toBe('proj_camel_01');
      expect(entity.name).toBe('CamelTest');
      expect(entity.areaId).toBe('area_x');
      expect(entity.startDate).toBe('2026-01-01');
      // snake_case should NOT be present
      expect(entity.area_id).toBeUndefined();
      expect(entity.start_date).toBeUndefined();
    });

    it('returns empty entities array for empty table', () => {
      const result = mod.listEntities(db, { type: 'project' });
      expect(result).toEqual({ entities: [], count: 0, type: 'project' });
    });

    it('filters by status', () => {
      insertProject(db, { id: 'proj_active_01', name: 'Active', status: 'active' });
      insertProject(db, { id: 'proj_paused_01', name: 'Paused', status: 'paused' });

      const result = mod.listEntities(db, { type: 'project', status: 'active' });
      expect(result.count).toBe(1);
      expect(result.entities[0].name).toBe('Active');
    });

    it('throws on invalid entity type', () => {
      expect(() => mod.listEntities(db, { type: 'invalid' })).toThrow('Invalid entity type');
    });
  });

  // ── listInbox ───────────────────────────────────────────────────────

  describe('listInbox', () => {
    it('returns {items: [], count: 0} for empty database', () => {
      const result = mod.listInbox(db, {});
      expect(result).toEqual({ items: [], count: 0 });
    });

    it('returns camelCase inbox item fields', () => {
      insertInboxItem(db, {
        id: 'inbox_camel_01',
        type: 'capture',
        source: 'chat',
        priority_score: 80,
        processed: 0,
      });

      const result = mod.listInbox(db, {});
      expect(result.count).toBe(1);
      const item = result.items[0];
      expect(item.id).toBe('inbox_camel_01');
      expect(item.type).toBe('capture');
      expect(item.source).toBe('chat');
      expect(item.priorityScore).toBe(80);
      expect(item.processed).toBe(false);
      // snake_case NOT present
      expect(item.priority_score).toBeUndefined();
    });

    it('filters by processed status', () => {
      insertInboxItem(db, { id: 'inbox_unproc01', processed: 0 });
      insertInboxItem(db, { id: 'inbox_proc_01', processed: 1 });

      const unprocessed = mod.listInbox(db, { processed: false });
      expect(unprocessed.count).toBe(1);
      expect(unprocessed.items[0].processed).toBe(false);

      const processed = mod.listInbox(db, { processed: true });
      expect(processed.count).toBe(1);
      expect(processed.items[0].processed).toBe(true);
    });

    it('filters by type', () => {
      insertInboxItem(db, { id: 'inbox_cap_001', type: 'capture' });
      insertInboxItem(db, { id: 'inbox_email01', type: 'email' });

      const result = mod.listInbox(db, { type: 'capture' });
      expect(result.count).toBe(1);
      expect(result.items[0].type).toBe('capture');
    });

    it('respects limit parameter', () => {
      for (let i = 0; i < 5; i++) {
        insertInboxItem(db, { id: `inbox_lim_${i}` });
      }

      const result = mod.listInbox(db, { limit: 2 });
      expect(result.items).toHaveLength(2);
      expect(result.count).toBe(2);
    });
  });
});
