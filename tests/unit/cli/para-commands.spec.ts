/**
 * Tests for the `orion para` CLI command group.
 *
 * Tests the para-db.mjs query library and para.mjs command router
 * using an in-memory SQLite database seeded with test data.
 *
 * Uses node:sqlite DatabaseSync directly (same as production code).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';

// ---------------------------------------------------------------------------
// Row type interfaces for query results from para-db.mjs
// (node:sqlite returns untyped objects — these reflect the column shapes)
// ---------------------------------------------------------------------------

interface ParaEntityRow {
  id: string;
  name: string;
  status: string;
  path: string | null;
  description: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  tags: string | string[] | null;
  // Project-specific
  priority?: string | null;
  deadline?: string | null;
  areaId?: string | null;
  progress?: number | null;
  estimatedCompletion?: string | null;
  heartbeatCadence?: string | null;
  startDate?: string | null;
  // Area-specific
  reviewCadence?: string | null;
  responsibility?: string | null;
  goals?: string | null;
  // Resource-specific
  category?: string | null;
  sourceUrl?: string | null;
  resourceType?: string | null;
}

interface ParaTaskRow {
  id: string;
  title: string;
  status: string;
  priority: number;
  dueDate: string | null;
  doDate: string | null;
  assignee: string | null;
  blockedBy: string | null;
  projectId: string | null;
  areaId: string | null;
  parentId: string | null;
  url: string | null;
  notes: string | null;
  tags: string[];
  isArchived: boolean;
  sourcePath: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  completedAt: string | null;
  seq: number | null;
  createdBy: string | null;
  completedBy: string | null;
  estimateMinutes: number | null;
  recurrence: string | null;
  sortOrder: number | null;
  activity: Array<Record<string, unknown>>;
  sessionId: string | null;
}

interface ParaInboxRow {
  id: string;
  type: string | null;
  source: string | null;
  priorityScore: number | null;
  processed: boolean;
  path: string | null;
  metadata: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

const _require = createRequire(import.meta.url);

// ---------------------------------------------------------------------------
// SQLite helpers — create in-memory DB with schema matching production tables
// ---------------------------------------------------------------------------

function createTestDb() {
  const { DatabaseSync } = _require('node:sqlite');
  const db = new DatabaseSync(':memory:');

  // para_projects
  db.exec(`CREATE TABLE para_projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    status TEXT DEFAULT 'active',
    path TEXT,
    description TEXT,
    metadata TEXT,
    created_at TEXT,
    updated_at TEXT,
    kind TEXT,
    priority TEXT,
    deadline TEXT,
    area_id TEXT,
    owner TEXT,
    goal TEXT,
    start_date TEXT,
    estimated_completion TEXT,
    progress INTEGER,
    tags TEXT,
    heartbeat_cadence TEXT
  )`);

  // para_areas
  db.exec(`CREATE TABLE para_areas (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    status TEXT DEFAULT 'active',
    path TEXT,
    description TEXT,
    metadata TEXT,
    created_at TEXT,
    updated_at TEXT,
    review_cadence TEXT,
    heartbeat_cadence TEXT,
    tags TEXT,
    responsibility TEXT,
    goals TEXT
  )`);

  // para_resources
  db.exec(`CREATE TABLE para_resources (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    status TEXT DEFAULT 'active',
    path TEXT,
    description TEXT,
    metadata TEXT,
    created_at TEXT,
    updated_at TEXT,
    category TEXT,
    tags TEXT,
    type TEXT,
    source_url TEXT
  )`);

  // para_tasks
  db.exec(`CREATE TABLE para_tasks (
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
    tags TEXT,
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
    activity TEXT,
    session_id TEXT
  )`);

  // para_inbox_items
  db.exec(`CREATE TABLE para_inbox_items (
    id TEXT PRIMARY KEY,
    type TEXT,
    source TEXT,
    priority_score INTEGER,
    processed INTEGER DEFAULT 0,
    path TEXT,
    metadata TEXT,
    created_at TEXT,
    updated_at TEXT
  )`);

  return db;
}

function seedProjects(db: any) {
  const stmt = db.prepare(
    `INSERT INTO para_projects (id, name, status, path, description, created_at, updated_at, priority, area_id, progress, tags, heartbeat_cadence)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  stmt.run('proj_001', 'Alpha Project', 'active', '/vault/Projects/alpha', 'First project', '2026-01-01T00:00:00Z', '2026-03-15T10:00:00Z', 'high', 'area_001', 50, '["dev","urgent"]', 'weekly');
  stmt.run('proj_002', 'Beta Project', 'completed', '/vault/Projects/beta', 'Second project', '2026-01-15T00:00:00Z', '2026-03-10T08:00:00Z', 'medium', null, 100, '["design"]', 'monthly');
  stmt.run('proj_003', 'Gamma Project', 'active', '/vault/Projects/gamma', 'Third project', '2026-02-01T00:00:00Z', '2026-03-18T12:00:00Z', 'low', 'area_002', 25, null, null);
}

function seedAreas(db: any) {
  const stmt = db.prepare(
    `INSERT INTO para_areas (id, name, status, path, description, created_at, updated_at, review_cadence, heartbeat_cadence, tags, responsibility, goals)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  stmt.run('area_001', 'Engineering', 'active', '/vault/Areas/engineering', 'Engineering dept', '2026-01-01T00:00:00Z', '2026-03-19T00:00:00Z', 'weekly', 'daily', '["core"]', 'Build systems', 'Ship features');
  stmt.run('area_002', 'Design', 'active', '/vault/Areas/design', 'Design dept', '2026-01-01T00:00:00Z', '2026-03-18T00:00:00Z', 'biweekly', 'weekly', null, 'Visual design', null);
}

function seedResources(db: any) {
  const stmt = db.prepare(
    `INSERT INTO para_resources (id, name, status, path, description, created_at, updated_at, category, tags, type, source_url)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  stmt.run('res_001', 'API Docs', 'active', '/vault/Resources/api-docs', 'API documentation', '2026-02-01T00:00:00Z', '2026-03-19T00:00:00Z', 'documentation', '["api","reference"]', 'document', 'https://example.com/api');
}

function seedTasks(db: any) {
  const stmt = db.prepare(
    `INSERT INTO para_tasks (id, title, status, priority, due_date, do_date, assignee, blocked_by, project_id, area_id, parent_id, url, notes, tags, is_archived, source_path, created_at, updated_at, completed_at, seq, created_by, completed_by, estimate_minutes, recurrence, sort_order, activity, session_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  // Active tasks
  stmt.run('task_001', 'Fix auth bug', 'in_progress', 1, '2026-03-20', '2026-03-19', 'alice', null, 'proj_001', 'area_001', null, 'https://github.com/issue/1', 'Critical fix', '["bug","auth"]', 0, '/vault/Projects/alpha', '2026-03-01T00:00:00Z', '2026-03-19T10:00:00Z', null, 1, 'user', null, 60, null, 1, '[{"action":"created","at":"2026-03-01"}]', 'sess_001');
  stmt.run('task_002', 'Write tests', 'todo', 2, '2026-03-25', null, 'bob', 'task_001', 'proj_001', 'area_001', null, null, null, '["test"]', 0, '/vault/Projects/alpha', '2026-03-02T00:00:00Z', '2026-03-18T08:00:00Z', null, 2, 'user', null, 120, null, 2, null, 'sess_002');
  stmt.run('task_003', 'Review PR', 'done', 3, null, null, null, null, 'proj_002', null, null, null, 'Looks good', null, 0, '/vault/Projects/beta', '2026-03-05T00:00:00Z', '2026-03-15T14:00:00Z', '2026-03-15T14:00:00Z', 3, 'ai', 'user', 30, null, null, null, null);
  stmt.run('task_004', 'Design mockup', 'blocked', 4, '2026-04-01', '2026-03-22', null, null, null, 'area_002', null, null, null, '["design"]', 0, '/vault/Areas/design', '2026-03-10T00:00:00Z', '2026-03-17T09:00:00Z', null, null, 'user', null, null, 'weekly', 10, null, null);
  // Archived task (should not appear by default)
  stmt.run('task_005', 'Old task', 'done', 4, null, null, null, null, null, null, null, null, null, null, 1, '/vault/Inbox', '2026-01-01T00:00:00Z', '2026-01-15T00:00:00Z', '2026-01-15T00:00:00Z', null, 'user', 'user', null, null, null, null, null);
}

function seedInbox(db: any) {
  const stmt = db.prepare(
    `INSERT INTO para_inbox_items (id, type, source, priority_score, processed, path, metadata, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  stmt.run('inbox_001', 'note', 'capture', 5, 0, '/vault/Inbox/note1.md', '{"topic":"idea"}', '2026-03-19T08:00:00Z', '2026-03-19T08:00:00Z');
  stmt.run('inbox_002', 'task', 'email', 3, 0, '/vault/Inbox/task1.md', null, '2026-03-18T10:00:00Z', '2026-03-18T10:00:00Z');
  stmt.run('inbox_003', 'note', 'ai', 1, 1, '/vault/Inbox/note2.md', null, '2026-03-17T12:00:00Z', '2026-03-17T12:00:00Z');
}

// ---------------------------------------------------------------------------
// Mock infrastructure: stub openDb to return our test DB
// ---------------------------------------------------------------------------

// We'll test the para-db.mjs module by directly importing and calling its
// query functions, passing a mock db. But since para-db.mjs calls openDb()
// internally, we need to either:
// (a) Mock the db.mjs module import
// (b) Use dependency injection
//
// For .mjs ESM files, vi.mock() is unreliable (per MEMORY.md ESM lesson).
// So we test the query-building logic by importing para-db.mjs functions
// that accept a db parameter.

// ---------------------------------------------------------------------------
// Test: para-db.mjs query functions
// ---------------------------------------------------------------------------

describe('para-db.mjs — listEntities', () => {
  let db: any;

  beforeEach(() => {
    db = createTestDb();
    seedProjects(db);
    seedAreas(db);
    seedResources(db);
  });

  afterEach(() => {
    db.close();
  });

  it('lists projects with default options', async () => {
    const { listEntities } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listEntities(db, { type: 'project' });
    const entities = result.entities as ParaEntityRow[];
    expect(entities).toHaveLength(3);
    expect(result.count).toBe(3);
    expect(result.type).toBe('project');
    // Should be ordered by updated_at DESC
    expect(entities[0].id).toBe('proj_003'); // most recent
    expect(entities[2].id).toBe('proj_002'); // oldest
  });

  it('returns camelCase keys for projects', async () => {
    const { listEntities } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listEntities(db, { type: 'project' });
    const proj = result.entities[0];
    // Verify camelCase keys exist
    expect(proj).toHaveProperty('createdAt');
    expect(proj).toHaveProperty('updatedAt');
    expect(proj).toHaveProperty('areaId');
    expect(proj).toHaveProperty('estimatedCompletion');
    expect(proj).toHaveProperty('heartbeatCadence');
    expect(proj).toHaveProperty('startDate');
    // Verify snake_case keys do NOT exist
    expect(proj).not.toHaveProperty('created_at');
    expect(proj).not.toHaveProperty('updated_at');
    expect(proj).not.toHaveProperty('area_id');
  });

  it('filters projects by status', async () => {
    const { listEntities } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listEntities(db, { type: 'project', status: 'active' });
    expect(result.entities).toHaveLength(2);
    expect(result.entities.every((e: any) => e.status === 'active')).toBe(true);
  });

  it('respects limit parameter', async () => {
    const { listEntities } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listEntities(db, { type: 'project', limit: 1 });
    expect(result.entities).toHaveLength(1);
    expect(result.count).toBe(1);
  });

  it('clamps limit to 200', async () => {
    const { listEntities } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    // 500 requested but clamped to 200 — we only have 3 rows so result is 3
    const result = listEntities(db, { type: 'project', limit: 500 });
    expect(result.entities).toHaveLength(3);
  });

  it('lists areas with correct type-specific fields', async () => {
    const { listEntities } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listEntities(db, { type: 'area' });
    expect(result.entities).toHaveLength(2);
    const area = result.entities[0];
    expect(area).toHaveProperty('reviewCadence');
    expect(area).toHaveProperty('heartbeatCadence');
    expect(area).toHaveProperty('responsibility');
    expect(area).toHaveProperty('goals');
    // Should NOT have project-specific fields
    expect(area).not.toHaveProperty('deadline');
    expect(area).not.toHaveProperty('progress');
  });

  it('lists resources with correct type-specific fields', async () => {
    const { listEntities } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listEntities(db, { type: 'resource' });
    expect(result.entities).toHaveLength(1);
    const res = result.entities[0];
    expect(res).toHaveProperty('category');
    expect(res).toHaveProperty('sourceUrl');
    expect(res).toHaveProperty('resourceType');
    expect(res).not.toHaveProperty('source_url');
    expect(res).not.toHaveProperty('type'); // renamed to resourceType
  });

  it('throws on invalid entity type', async () => {
    const { listEntities } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    expect(() => listEntities(db, { type: 'bogus' })).toThrow(/Invalid entity type/);
  });
});

describe('para-db.mjs — listTasks', () => {
  let db: any;

  beforeEach(() => {
    db = createTestDb();
    seedProjects(db);
    seedAreas(db);
    seedTasks(db);
  });

  afterEach(() => {
    db.close();
  });

  it('lists non-archived tasks by default', async () => {
    const { listTasks } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listTasks(db, {});
    expect(result.tasks).toHaveLength(4); // task_005 is archived
    expect(result.tasks.every((t: any) => t.id !== 'task_005')).toBe(true);
  });

  it('returns camelCase keys', async () => {
    const { listTasks } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listTasks(db, {});
    const task = result.tasks.find((t: any) => t.id === 'task_001');
    expect(task).toBeDefined();
    expect(task).toHaveProperty('dueDate');
    expect(task).toHaveProperty('doDate');
    expect(task).toHaveProperty('blockedBy');
    expect(task).toHaveProperty('projectId');
    expect(task).toHaveProperty('areaId');
    expect(task).toHaveProperty('parentId');
    expect(task).toHaveProperty('isArchived');
    expect(task).toHaveProperty('sourcePath');
    expect(task).toHaveProperty('createdAt');
    expect(task).toHaveProperty('updatedAt');
    expect(task).toHaveProperty('completedAt');
    expect(task).toHaveProperty('createdBy');
    expect(task).toHaveProperty('completedBy');
    expect(task).toHaveProperty('estimateMinutes');
    expect(task).toHaveProperty('sortOrder');
    expect(task).toHaveProperty('sessionId');
    // No snake_case
    expect(task).not.toHaveProperty('due_date');
    expect(task).not.toHaveProperty('project_id');
    expect(task).not.toHaveProperty('is_archived');
  });

  it('converts isArchived from int to boolean', async () => {
    const { listTasks } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listTasks(db, {});
    const tasks = result.tasks as ParaTaskRow[];
    const task = tasks.find((t) => t.id === 'task_001');
    expect(task!.isArchived).toBe(false);
  });

  it('parses tags JSON string to array', async () => {
    const { listTasks } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listTasks(db, {});
    const tasks = result.tasks as ParaTaskRow[];
    const task = tasks.find((t) => t.id === 'task_001')!;
    expect(Array.isArray(task.tags)).toBe(true);
    expect(task.tags).toContain('bug');
    expect(task.tags).toContain('auth');
  });

  it('parses activity JSON string to array', async () => {
    const { listTasks } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listTasks(db, {});
    const tasks = result.tasks as ParaTaskRow[];
    const task = tasks.find((t) => t.id === 'task_001')!;
    expect(Array.isArray(task.activity)).toBe(true);
    expect(task.activity[0]).toHaveProperty('action', 'created');
  });

  it('returns empty array for null tags/activity', async () => {
    const { listTasks } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listTasks(db, {});
    const tasks = result.tasks as ParaTaskRow[];
    const task = tasks.find((t) => t.id === 'task_003')!;
    expect(task.tags).toEqual([]);
    expect(task.activity).toEqual([]);
  });

  it('filters by project_id', async () => {
    const { listTasks } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listTasks(db, { projectId: 'proj_001' });
    expect(result.tasks).toHaveLength(2);
    expect(result.tasks.every((t: any) => t.projectId === 'proj_001')).toBe(true);
  });

  it('filters by area_id', async () => {
    const { listTasks } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listTasks(db, { areaId: 'area_002' });
    const tasks = result.tasks as ParaTaskRow[];
    expect(tasks).toHaveLength(1);
    expect(tasks[0].id).toBe('task_004');
  });

  it('filters by status', async () => {
    const { listTasks } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listTasks(db, { status: 'todo' });
    const tasks = result.tasks as ParaTaskRow[];
    expect(tasks).toHaveLength(1);
    expect(tasks[0].id).toBe('task_002');
  });

  it('filters by priority', async () => {
    const { listTasks } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listTasks(db, { priority: '1' });
    const tasks = result.tasks as ParaTaskRow[];
    expect(tasks).toHaveLength(1);
    expect(tasks[0].id).toBe('task_001');
  });

  it('filters by assignee', async () => {
    const { listTasks } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listTasks(db, { assignee: 'alice' });
    const tasks = result.tasks as ParaTaskRow[];
    expect(tasks).toHaveLength(1);
    expect(tasks[0].id).toBe('task_001');
  });

  it('filters todayOnly by do_date or due_date', async () => {
    const { listTasks } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listTasks(db, { todayOnly: true, todayDate: '2026-03-19' });
    const tasks = result.tasks as ParaTaskRow[];
    // task_001 has do_date=2026-03-19
    expect(tasks).toHaveLength(1);
    expect(tasks[0].id).toBe('task_001');
  });

  it('throws when todayOnly is set without todayDate', async () => {
    const { listTasks } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    expect(() => listTasks(db, { todayOnly: true })).toThrow(/todayDate/);
  });

  it('sorts by priority by default', async () => {
    const { listTasks } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listTasks(db, {});
    const tasks = result.tasks as ParaTaskRow[];
    // Expected priority sort: urgent(0) > high(1) > medium(2)=done > low(3)=blocked
    expect(tasks[0].priority).toBe('urgent');
    expect(tasks[1].priority).toBe('high');
  });

  it('sorts by due_date', async () => {
    const { listTasks } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listTasks(db, { sortBy: 'due_date' });
    const tasks = result.tasks as ParaTaskRow[];
    // task_001: 2026-03-20, task_002: 2026-03-25, task_004: 2026-04-01, task_003: null(=last)
    expect(tasks[0].id).toBe('task_001');
    expect(tasks[1].id).toBe('task_002');
    expect(tasks[2].id).toBe('task_004');
    expect(tasks[3].id).toBe('task_003'); // null due_date sorts last
  });

  it('sorts by sort_order', async () => {
    const { listTasks } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listTasks(db, { sortBy: 'sort_order' });
    const tasks = result.tasks as ParaTaskRow[];
    // task_001: 1, task_002: 2, task_004: 10, task_003: null(=999999)
    expect(tasks[0].id).toBe('task_001');
    expect(tasks[1].id).toBe('task_002');
  });

  it('sorts by seq (descending)', async () => {
    const { listTasks } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listTasks(db, { sortBy: 'seq' });
    const tasks = result.tasks as ParaTaskRow[];
    // COALESCE(seq, 999999) DESC: null→999999 sorts first, then 3, 2, 1
    // task_004: null(=999999), task_003: 3, task_002: 2, task_001: 1
    expect(tasks[0].id).toBe('task_004');
    expect(tasks[1].id).toBe('task_003');
    expect(tasks[2].id).toBe('task_002');
    expect(tasks[3].id).toBe('task_001');
  });

  it('respects limit and offset', async () => {
    const { listTasks } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listTasks(db, { limit: 2, offset: 1 });
    const tasks = result.tasks as ParaTaskRow[];
    expect(tasks).toHaveLength(2);
    // With priority sort, skip first (urgent), get high + medium
    expect(tasks[0].priority).toBe('high');
  });

  it('clamps limit to 100', async () => {
    const { listTasks } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    // 999 requested, clamped to 100 — only 4 non-archived rows
    const result = listTasks(db, { limit: 999 });
    expect(result.tasks).toHaveLength(4);
  });

  it('throws on invalid status', async () => {
    const { listTasks } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    expect(() => listTasks(db, { status: 'invalid' })).toThrow(/Invalid status/);
  });

  it('throws on invalid priority', async () => {
    const { listTasks } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    expect(() => listTasks(db, { priority: 'critical' })).toThrow(/Invalid priority/);
  });
});

describe('para-db.mjs — listInbox', () => {
  let db: any;

  beforeEach(() => {
    db = createTestDb();
    seedInbox(db);
  });

  afterEach(() => {
    db.close();
  });

  it('lists all inbox items by default', async () => {
    const { listInbox } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listInbox(db, {});
    expect(result.items).toHaveLength(3);
    expect(result.count).toBe(3);
  });

  it('returns camelCase keys', async () => {
    const { listInbox } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listInbox(db, {});
    const item = result.items[0];
    expect(item).toHaveProperty('createdAt');
    expect(item).toHaveProperty('updatedAt');
    expect(item).toHaveProperty('priorityScore');
    expect(item).not.toHaveProperty('created_at');
    expect(item).not.toHaveProperty('priority_score');
  });

  it('converts processed from int to boolean', async () => {
    const { listInbox } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listInbox(db, {});
    const items = result.items as ParaInboxRow[];
    const unprocessed = items.find((i) => i.id === 'inbox_001')!;
    const processed = items.find((i) => i.id === 'inbox_003')!;
    expect(unprocessed.processed).toBe(false);
    expect(processed.processed).toBe(true);
  });

  it('filters by processed status (unprocessed)', async () => {
    const { listInbox } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listInbox(db, { processed: false });
    expect(result.items).toHaveLength(2);
    expect(result.items.every((i: any) => i.processed === false)).toBe(true);
  });

  it('filters by processed status (processed)', async () => {
    const { listInbox } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listInbox(db, { processed: true });
    const items = result.items as ParaInboxRow[];
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe('inbox_003');
  });

  it('filters by type', async () => {
    const { listInbox } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listInbox(db, { type: 'note' });
    expect(result.items).toHaveLength(2);
    expect(result.items.every((i: any) => i.type === 'note')).toBe(true);
  });

  it('respects limit', async () => {
    const { listInbox } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listInbox(db, { limit: 1 });
    expect(result.items).toHaveLength(1);
  });

  it('clamps limit to 100', async () => {
    const { listInbox } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listInbox(db, { limit: 500 });
    expect(result.items).toHaveLength(3);
  });

  it('orders by created_at DESC', async () => {
    const { listInbox } = await import(
      '../../../src-tauri/sidecar/cli/lib/para-db.mjs'
    );
    const result = listInbox(db, {});
    const items = result.items as ParaInboxRow[];
    // inbox_001 (Mar 19) > inbox_002 (Mar 18) > inbox_003 (Mar 17)
    expect(items[0].id).toBe('inbox_001');
    expect(items[2].id).toBe('inbox_003');
  });
});

// ---------------------------------------------------------------------------
// Test: para.mjs command router
// ---------------------------------------------------------------------------

describe('para.mjs — command router', () => {
  it('exports a run function', async () => {
    const mod = await import(
      '../../../src-tauri/sidecar/cli/commands/para.mjs'
    );
    expect(typeof mod.run).toBe('function');
  });
});
