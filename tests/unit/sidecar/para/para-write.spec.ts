/**
 * Tests for cli/lib/para-write.mjs
 *
 * Validates PARA task write operations:
 * - generateTaskId
 * - inferEntityIds
 * - createTask / updateTask / completeTask / deleteTask
 * - addNote / addActivity
 * - getTaskStatus
 *
 * Uses an in-memory SQLite database (node:sqlite DatabaseSync).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'module';
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

const _require = createRequire(import.meta.url);
const { DatabaseSync } = _require('node:sqlite');

// Dynamic import of .mjs module
let mod: any;
let origVaultRoot: string | undefined;

beforeAll(async () => {
  // Set ORION_VAULT_ROOT to / so test tmpdir paths pass the vault containment check
  origVaultRoot = process.env.ORION_VAULT_ROOT;
  process.env.ORION_VAULT_ROOT = '/';
  mod = await import('../../../../src-tauri/sidecar/cli/lib/para-write.mjs');
});

afterAll(() => {
  // Restore original env
  if (origVaultRoot !== undefined) process.env.ORION_VAULT_ROOT = origVaultRoot;
  else delete process.env.ORION_VAULT_ROOT;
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
    session_id TEXT,
    bound_solution_id TEXT
  )
`;

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

function createDb(): any {
  const db = new DatabaseSync(':memory:');
  db.exec(CREATE_TASKS_TABLE);
  return db;
}

/** Create a minimal task for tests that need a pre-existing row. */
function seedTask(db: any, overrides: Record<string, any> = {}): any {
  // Use a temp dir that does NOT have _meta.yaml (so inferEntityIds returns nulls)
  const defaults = {
    title: 'Seed task',
    entityPath: tmpdir(),
    createdBy: 'test',
  };
  return mod.createTask(db, { ...defaults, ...overrides });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('para-write.mjs', () => {
  let db: any;

  beforeEach(() => {
    db = createDb();
  });

  // ── generateTaskId ──────────────────────────────────────────────────

  describe('generateTaskId', () => {
    it('returns a string starting with "task_"', () => {
      const id = mod.generateTaskId();
      expect(id).toMatch(/^task_/);
    });

    it('returns a string of length 17 (task_ + 12 chars)', () => {
      const id = mod.generateTaskId();
      expect(id).toHaveLength(17);
    });

    it('suffix contains only alphanumeric characters', () => {
      const id = mod.generateTaskId();
      const suffix = id.slice(5);
      expect(suffix).toMatch(/^[A-Za-z0-9]{12}$/);
    });

    it('generates unique IDs across calls', () => {
      const ids = new Set(Array.from({ length: 50 }, () => mod.generateTaskId()));
      expect(ids.size).toBe(50);
    });
  });

  // ── inferEntityIds ──────────────────────────────────────────────────

  describe('inferEntityIds', () => {
    let entityDir: string;

    beforeEach(() => {
      entityDir = join(
        tmpdir(),
        `orion-infer-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      );
      mkdirSync(entityDir, { recursive: true });
    });

    afterEach(() => {
      if (existsSync(entityDir)) {
        rmSync(entityDir, { recursive: true, force: true });
      }
    });

    it('returns nulls when _meta.yaml does not exist', () => {
      const result = mod.inferEntityIds(entityDir);
      expect(result).toEqual({ projectId: null, areaId: null });
    });

    it('extracts projectId from _meta.yaml with proj_ prefix', () => {
      writeFileSync(join(entityDir, '_meta.yaml'), 'id: proj_abc123\nname: Test\n');
      const result = mod.inferEntityIds(entityDir);
      expect(result.projectId).toBe('proj_abc123');
      expect(result.areaId).toBeNull();
    });

    it('extracts areaId from _meta.yaml with area_ prefix', () => {
      writeFileSync(join(entityDir, '_meta.yaml'), 'id: area_xyz789\nname: Area\n');
      const result = mod.inferEntityIds(entityDir);
      expect(result.areaId).toBe('area_xyz789');
      expect(result.projectId).toBeNull();
    });

    it('returns nulls for ID without known prefix', () => {
      writeFileSync(join(entityDir, '_meta.yaml'), 'id: res_unknown\nname: Res\n');
      const result = mod.inferEntityIds(entityDir);
      expect(result).toEqual({ projectId: null, areaId: null });
    });

    it('normalizes paths ending in /_meta.yaml (DB path format)', () => {
      writeFileSync(join(entityDir, '_meta.yaml'), 'id: proj_db_path\nname: DB Path\n');
      // Simulate DB path format: directory + /_meta.yaml
      const dbPath = join(entityDir, '_meta.yaml');
      const result = mod.inferEntityIds(dbPath);
      expect(result.projectId).toBe('proj_db_path');
    });

    // ── both-format invariant (VAL-1B-HOOKS): index.md frontmatter fence ──

    it('extracts projectId from an index.md frontmatter fence', () => {
      writeFileSync(
        join(entityDir, 'index.md'),
        '---\nid: proj_indexmd\nname: New Format\n---\n\n## Body\n',
      );
      const result = mod.inferEntityIds(entityDir);
      expect(result.projectId).toBe('proj_indexmd');
      expect(result.areaId).toBeNull();
    });

    it('NEVER surfaces an id from the markdown body of an index.md', () => {
      // Real id in the fence is a project; a body line says `id: area_fake`.
      // Only the fence value must be surfaced — the body must be ignored.
      writeFileSync(
        join(entityDir, 'index.md'),
        '---\nid: proj_real\nname: Real\n---\n\nNotes follow.\nid: area_fake\n',
      );
      const result = mod.inferEntityIds(entityDir);
      expect(result.projectId).toBe('proj_real');
      expect(result.areaId).toBeNull();
    });

    it('prefers index.md over a legacy _meta.yaml when both exist', () => {
      writeFileSync(join(entityDir, '_meta.yaml'), 'id: proj_legacy\nname: Legacy\n');
      writeFileSync(
        join(entityDir, 'index.md'),
        '---\nid: proj_new\nname: New\n---\n\nbody\n',
      );
      const result = mod.inferEntityIds(entityDir);
      expect(result.projectId).toBe('proj_new');
    });

    it('normalizes paths ending in /index.md (DB path format)', () => {
      writeFileSync(
        join(entityDir, 'index.md'),
        '---\nid: proj_idx_db\nname: Idx DB\n---\n\nbody\n',
      );
      const dbPath = join(entityDir, 'index.md');
      const result = mod.inferEntityIds(dbPath);
      expect(result.projectId).toBe('proj_idx_db');
    });
  });

  // ── createTask ──────────────────────────────────────────────────────

  describe('createTask', () => {
    it('returns a full task object with correct fields', () => {
      const task = seedTask(db, { title: 'My task' });
      expect(task.id).toMatch(/^task_/);
      expect(task.title).toBe('My task');
      expect(task.status).toBe('todo');
      expect(task.priority).toBe(3);
      expect(task.createdBy).toBe('test');
      expect(task.createdAt).toBeTruthy();
      expect(task.updatedAt).toBeTruthy();
      expect(task.completedAt).toBeNull();
      expect(task.isArchived).toBe(false);
      expect(task.seq).toBe(1);
    });

    it('initial activity has a "created" entry', () => {
      const task = seedTask(db);
      expect(task.activity).toHaveLength(1);
      expect(task.activity[0].action).toBe('created');
      expect(task.activity[0].by).toBe('test');
      expect(task.activity[0].at).toBeTruthy();
    });

    it('assigns sequential seq values', () => {
      const t1 = seedTask(db, { title: 'First' });
      const t2 = seedTask(db, { title: 'Second' });
      expect(t2.seq).toBe(t1.seq + 1);
    });

    it('throws when title is missing', () => {
      expect(() => mod.createTask(db, { entityPath: tmpdir() })).toThrow('title required');
    });

    it('throws when entityPath is missing', () => {
      expect(() => mod.createTask(db, { title: 'x' })).toThrow('entityPath required');
    });

    it('stores tags as parsed array', () => {
      const task = seedTask(db, { title: 'Tagged', tags: ['bug', 'urgent'] });
      expect(task.tags).toEqual(['bug', 'urgent']);
    });

    it('marks isArchived=true when entityPath contains /Archive/', () => {
      const archivePath = join(tmpdir(), 'Archive', 'old-project');
      mkdirSync(archivePath, { recursive: true });
      const task = mod.createTask(db, { title: 'Archived', entityPath: archivePath });
      expect(task.isArchived).toBe(true);
    });

    it('stores optional fields (dueDate, notes, url, assignee)', () => {
      const task = seedTask(db, {
        title: 'Full',
        dueDate: '2026-04-01',
        notes: 'Some notes',
        url: 'https://example.com',
        assignee: 'alice',
      });
      expect(task.dueDate).toBe('2026-04-01');
      expect(task.notes).toBe('Some notes');
      expect(task.url).toBe('https://example.com');
      expect(task.assignee).toBe('alice');
    });
  });

  // ── updateTask ──────────────────────────────────────────────────────

  describe('updateTask', () => {
    it('changes status and appends "updated" activity entry', () => {
      const task = seedTask(db);
      const updated = mod.updateTask(db, task.id, { status: 'in_progress' });
      expect(updated.status).toBe('in_progress');
      expect(updated.activity.length).toBe(2);
      const lastEntry = updated.activity[updated.activity.length - 1];
      expect(lastEntry.action).toBe('updated');
      expect(lastEntry.detail).toContain('status');
    });

    it('changes title correctly', () => {
      const task = seedTask(db);
      const updated = mod.updateTask(db, task.id, { title: 'New title' });
      expect(updated.title).toBe('New title');
    });

    it('throws when taskId is missing', () => {
      expect(() => mod.updateTask(db, '', { title: 'x' })).toThrow('taskId required');
    });

    it('throws when task does not exist', () => {
      expect(() => mod.updateTask(db, 'task_nonexistent', { title: 'x' })).toThrow(
        'Task not found',
      );
    });

    it('throws when no fields to update', () => {
      const task = seedTask(db);
      expect(() => mod.updateTask(db, task.id, {})).toThrow('No fields to update');
    });

    it('updates tags correctly (array to JSON)', () => {
      const task = seedTask(db);
      const updated = mod.updateTask(db, task.id, { tags: ['refactor', 'p1'] });
      expect(updated.tags).toEqual(['refactor', 'p1']);
    });

    it('records multiple changed fields in activity detail', () => {
      const task = seedTask(db);
      const updated = mod.updateTask(db, task.id, {
        status: 'in_progress',
        priority: 2,
      });
      const lastEntry = updated.activity[updated.activity.length - 1];
      expect(lastEntry.detail).toContain('status');
      expect(lastEntry.detail).toContain('priority');
    });
  });

  // ── completeTask ────────────────────────────────────────────────────

  describe('completeTask', () => {
    it('sets status to done', () => {
      const task = seedTask(db);
      const completed = mod.completeTask(db, task.id, 'orion');
      expect(completed.status).toBe('done');
    });

    it('sets completedAt timestamp', () => {
      const task = seedTask(db);
      const completed = mod.completeTask(db, task.id);
      expect(completed.completedAt).toBeTruthy();
    });

    it('sets completedBy', () => {
      const task = seedTask(db);
      const completed = mod.completeTask(db, task.id, 'agent-x');
      expect(completed.completedBy).toBe('agent-x');
    });

    it('appends "completed" activity entry', () => {
      const task = seedTask(db);
      const completed = mod.completeTask(db, task.id);
      const lastEntry = completed.activity[completed.activity.length - 1];
      expect(lastEntry.action).toBe('completed');
    });
  });

  // ── deleteTask ──────────────────────────────────────────────────────

  describe('deleteTask', () => {
    it('removes task from database and returns deletion summary', () => {
      const task = seedTask(db, { title: 'To delete' });
      const result = mod.deleteTask(db, task.id);
      expect(result.deleted).toBe(true);
      expect(result.id).toBe(task.id);
      expect(result.title).toBe('To delete');
    });

    it('task is no longer queryable after deletion', () => {
      const task = seedTask(db);
      mod.deleteTask(db, task.id);
      expect(() => mod.getTaskStatus(db, task.id)).toThrow('Task not found');
    });

    it('throws when taskId is missing', () => {
      expect(() => mod.deleteTask(db, '')).toThrow('taskId required');
    });

    it('throws when task does not exist', () => {
      expect(() => mod.deleteTask(db, 'task_nonexistent')).toThrow('Task not found');
    });

    it('Phase-2 2f: prunes the deleted task’s memory_edges (both directions), spares others', () => {
      db.exec(`
        CREATE TABLE memory_edges (
          from_id TEXT NOT NULL, to_id TEXT NOT NULL, edge_type TEXT NOT NULL,
          strength REAL NOT NULL DEFAULT 0.5, source TEXT NOT NULL DEFAULT 'user',
          conversation_id TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          PRIMARY KEY (from_id, to_id, edge_type)
        )`);
      const task = seedTask(db, { title: 'Has edges' });
      // Edge where the task is from_id, one where it is to_id, and an unrelated one.
      db.prepare(
        "INSERT INTO memory_edges (from_id, to_id, edge_type) VALUES (?, 'proj_x', 'belongs_to'), ('res_y', ?, 'references'), ('proj_a', 'area_b', 'belongs_to')",
      ).run(task.id, task.id);

      mod.deleteTask(db, task.id);

      const remaining = db
        .prepare('SELECT from_id, to_id FROM memory_edges')
        .all();
      // Only the unrelated edge survives; both task-incident edges are gone.
      expect(remaining).toEqual([{ from_id: 'proj_a', to_id: 'area_b' }]);
    });

    it('Phase-2 2f: deleteTask still works when memory_edges table is absent (try/catch)', () => {
      // createDb() has no memory_edges table — the guarded prune must not throw.
      const task = seedTask(db, { title: 'No edges table' });
      expect(() => mod.deleteTask(db, task.id)).not.toThrow();
    });
  });

  // ── addNote ─────────────────────────────────────────────────────────

  describe('addNote', () => {
    it('appends a "note" activity entry with message as detail', () => {
      const task = seedTask(db);
      const result = mod.addNote(db, task.id, 'Remember to check tests', 'user');
      expect(result.id).toBe(task.id);
      expect(result.message).toBe('Remember to check tests');
      expect(result.by).toBe('user');
      expect(result.at).toBeTruthy();

      // Verify stored activity
      const status = mod.getTaskStatus(db, task.id);
      const noteEntry = status.task.activity.find((e: any) => e.action === 'note');
      expect(noteEntry).toBeTruthy();
      expect(noteEntry.detail).toBe('Remember to check tests');
    });

    it('throws when message is missing', () => {
      const task = seedTask(db);
      expect(() => mod.addNote(db, task.id, '')).toThrow('message required');
    });

    it('defaults by to "user"', () => {
      const task = seedTask(db);
      const result = mod.addNote(db, task.id, 'A note');
      expect(result.by).toBe('user');
    });
  });

  // ── addActivity ─────────────────────────────────────────────────────

  describe('addActivity', () => {
    it('appends a typed activity entry with structured detail', () => {
      const task = seedTask(db);
      const detail = { problem: 'Widget renders incorrectly', affected_files: ['Widget.tsx'] };
      const result = mod.addActivity(db, task.id, 'context', 'scout', detail);

      expect(result.id).toBe(task.id);
      expect(result.action).toBe('context');
      expect(result.by).toBe('scout');

      // Verify stored
      const status = mod.getTaskStatus(db, task.id);
      const contextEntry = status.task.activity.find((e: any) => e.action === 'context');
      expect(contextEntry.detail).toEqual(detail);
    });

    it('creates entry without detail when detail is null', () => {
      const task = seedTask(db);
      mod.addActivity(db, task.id, 'queued', 'orion');

      const status = mod.getTaskStatus(db, task.id);
      const queuedEntry = status.task.activity.find((e: any) => e.action === 'queued');
      expect(queuedEntry).toBeTruthy();
      expect(queuedEntry.detail).toBeUndefined();
    });

    it('throws when action is missing', () => {
      const task = seedTask(db);
      expect(() => mod.addActivity(db, task.id, '', 'orion')).toThrow('action required');
    });

    it('defaults by to "orion"', () => {
      const task = seedTask(db);
      const result = mod.addActivity(db, task.id, 'progress');
      expect(result.by).toBe('orion');
    });
  });

  // ── getTaskStatus ───────────────────────────────────────────────────

  describe('getTaskStatus', () => {
    it('returns enriched envelope with task and pipeline_stage', () => {
      const task = seedTask(db);
      const envelope = mod.getTaskStatus(db, task.id);
      expect(envelope.task).toBeTruthy();
      expect(envelope.task.id).toBe(task.id);
      expect(envelope.pipeline_stage).toBe('todo');
      expect(envelope.context).toBeNull();
      expect(envelope.solution).toBeNull();
      expect(envelope.review).toBeNull();
      expect(envelope.subtasks).toEqual([]);
      expect(envelope.progress).toEqual([]);
    });

    it('extracts context detail from activity', () => {
      const task = seedTask(db);
      const detail = { problem: 'Bug in parser' };
      mod.addActivity(db, task.id, 'context', 'orion', detail);

      const envelope = mod.getTaskStatus(db, task.id);
      expect(envelope.context).toEqual(detail);
      // derivePipelineStage() deleted — pipeline_stage is now raw task.status
      expect(envelope.pipeline_stage).toBe('todo');
    });

    it('extracts solution detail from activity', () => {
      const task = seedTask(db);
      mod.addActivity(db, task.id, 'solution', 'architect', {
        approach: 'Refactor parser module',
      });

      const envelope = mod.getTaskStatus(db, task.id);
      expect(envelope.solution).toEqual({ approach: 'Refactor parser module' });
    });

    it('extracts review detail from activity', () => {
      const task = seedTask(db);
      mod.addActivity(db, task.id, 'review', 'reviewer', {
        score: 85,
        verdict: 'approved',
      });

      const envelope = mod.getTaskStatus(db, task.id);
      expect(envelope.review).toEqual({ score: 85, verdict: 'approved' });
    });

    it('populates subtasks array for parent tasks', () => {
      const parent = seedTask(db, { title: 'Parent' });
      seedTask(db, { title: 'Child 1', parentId: parent.id });
      seedTask(db, { title: 'Child 2', parentId: parent.id });

      const envelope = mod.getTaskStatus(db, parent.id);
      expect(envelope.subtasks).toHaveLength(2);
      const subtaskTitles = envelope.subtasks.map((s: any) => s.title);
      expect(subtaskTitles).toContain('Child 1');
      expect(subtaskTitles).toContain('Child 2');
    });

    it('excludes archived subtasks', () => {
      const parent = seedTask(db, { title: 'Parent' });
      seedTask(db, { title: 'Active child', parentId: parent.id });

      // Manually archive one child
      const archivedChild = seedTask(db, { title: 'Archived child', parentId: parent.id });
      db.prepare('UPDATE para_tasks SET is_archived = 1 WHERE id = ?').run(archivedChild.id);

      const envelope = mod.getTaskStatus(db, parent.id);
      expect(envelope.subtasks).toHaveLength(1);
      expect(envelope.subtasks[0].title).toBe('Active child');
    });

    it('collects all progress entries', () => {
      const task = seedTask(db);
      mod.addActivity(db, task.id, 'progress', 'kraken', { message: 'Step 1 done' });
      mod.addActivity(db, task.id, 'progress', 'kraken', { message: 'Step 2 done' });

      const envelope = mod.getTaskStatus(db, task.id);
      expect(envelope.progress).toHaveLength(2);
    });

    it('throws when taskId is missing', () => {
      expect(() => mod.getTaskStatus(db, '')).toThrow('taskId required');
    });

    it('throws when task does not exist', () => {
      expect(() => mod.getTaskStatus(db, 'task_nonexistent')).toThrow('Task not found');
    });

    it('includes boundSolutionId in result', () => {
      const task = seedTask(db);
      const envelope = mod.getTaskStatus(db, task.id);
      expect(envelope.boundSolutionId).toBeNull();
    });

    it('returns boundSolutionId when a solution is bound', () => {
      const task = seedTask(db);
      const { solutionId } = mod.addSolution(db, task.id, { approach: 'Test' }, 'orion');
      mod.bindSolution(db, task.id, solutionId);

      const envelope = mod.getTaskStatus(db, task.id);
      expect(envelope.boundSolutionId).toBe(solutionId);
    });
  });

  // ── generateSolutionId ────────────────────────────────────────────────

  describe('generateSolutionId', () => {
    it('returns a string starting with "sol_"', () => {
      const id = mod.generateSolutionId();
      expect(id).toMatch(/^sol_/);
    });

    it('returns a string of length 16 (sol_ + 12 chars)', () => {
      const id = mod.generateSolutionId();
      expect(id).toHaveLength(16);
    });

    it('suffix contains only alphanumeric characters', () => {
      const id = mod.generateSolutionId();
      const suffix = id.slice(4);
      expect(suffix).toMatch(/^[A-Za-z0-9]{12}$/);
    });

    it('generates unique IDs across calls', () => {
      const ids = new Set(Array.from({ length: 50 }, () => mod.generateSolutionId()));
      expect(ids.size).toBe(50);
    });
  });

  // ── addSolution ───────────────────────────────────────────────────────

  describe('addSolution', () => {
    it('creates activity entry with sol_ prefixed ID', () => {
      const task = seedTask(db);
      const result = mod.addSolution(db, task.id, { approach: 'Use dependency injection' }, 'architect');
      expect(result.solutionId).toMatch(/^sol_/);
      expect(result.taskId).toBe(task.id);
      expect(result.title).toBe('Seed task');
      expect(result.at).toBeTruthy();
    });

    it('does NOT change task status (stays at current status)', () => {
      const task = seedTask(db);
      expect(task.status).toBe('todo');

      mod.addSolution(db, task.id, { approach: 'Test approach' }, 'orion');

      const updated = mod.getTaskStatus(db, task.id);
      expect(updated.task.status).toBe('todo');
    });

    it('appends to existing activity array', () => {
      const task = seedTask(db);
      // Task starts with 1 activity entry (created)
      expect(task.activity).toHaveLength(1);

      mod.addSolution(db, task.id, { approach: 'First approach' }, 'orion');
      mod.addSolution(db, task.id, { approach: 'Second approach' }, 'orion');

      const status = mod.getTaskStatus(db, task.id);
      // 1 (created) + 2 (solutions) = 3
      expect(status.task.activity).toHaveLength(3);
    });

    it('stores solution detail in activity entry', () => {
      const task = seedTask(db);
      const detail = { approach: 'Refactor module', files: ['a.ts', 'b.ts'] };
      mod.addSolution(db, task.id, detail, 'architect');

      const status = mod.getTaskStatus(db, task.id);
      const solutionEntry = status.task.activity.find((e: any) => e.action === 'solution');
      expect(solutionEntry.detail).toEqual(detail);
      expect(solutionEntry.id).toMatch(/^sol_/);
    });

    it('throws when taskId is missing', () => {
      expect(() => mod.addSolution(db, '', { approach: 'x' })).toThrow('taskId required');
    });

    it('throws when solutionDetail is missing', () => {
      const task = seedTask(db);
      expect(() => mod.addSolution(db, task.id, null)).toThrow('solutionDetail required');
    });

    it('throws when solutionDetail is empty string', () => {
      const task = seedTask(db);
      expect(() => mod.addSolution(db, task.id, '')).toThrow('solutionDetail required');
    });

    it('returns structured result with taskId, solutionId, title, at', () => {
      const task = seedTask(db);
      const result = mod.addSolution(db, task.id, 'Simple text approach', 'orion');
      expect(result).toEqual({
        taskId: task.id,
        solutionId: expect.stringMatching(/^sol_/),
        title: task.title,
        at: expect.any(String),
      });
    });
  });

  // ── listSolutions ─────────────────────────────────────────────────────

  describe('listSolutions', () => {
    it('returns empty solutions array when no solutions exist', () => {
      const task = seedTask(db);
      const result = mod.listSolutions(db, task.id);
      expect(result.solutions).toEqual([]);
      expect(result.count).toBe(0);
      expect(result.boundSolutionId).toBeNull();
    });

    it('filters activity entries correctly (only action==="solution")', () => {
      const task = seedTask(db);
      mod.addActivity(db, task.id, 'context', 'scout', { problem: 'Bug' });
      mod.addSolution(db, task.id, { approach: 'Fix the bug' }, 'architect');
      mod.addActivity(db, task.id, 'progress', 'kraken', { message: 'Step 1' });

      const result = mod.listSolutions(db, task.id);
      expect(result.count).toBe(1);
      expect(result.solutions[0].detail).toEqual({ approach: 'Fix the bug' });
    });

    it('marks bound solution with isBound: true', () => {
      const task = seedTask(db);
      const { solutionId: sol1 } = mod.addSolution(db, task.id, { approach: 'First' }, 'orion');
      mod.addSolution(db, task.id, { approach: 'Second' }, 'orion');
      mod.bindSolution(db, task.id, sol1);

      const result = mod.listSolutions(db, task.id);
      expect(result.count).toBe(2);
      expect(result.boundSolutionId).toBe(sol1);

      const boundSol = result.solutions.find((s: any) => s.id === sol1);
      const unboundSol = result.solutions.find((s: any) => s.id !== sol1);
      expect(boundSol.isBound).toBe(true);
      expect(unboundSol.isBound).toBe(false);
    });

    it('handles legacy entries without id field (uses legacy_N synthetic ID)', () => {
      const task = seedTask(db);
      // Manually insert a legacy solution entry without id
      const status = mod.getTaskStatus(db, task.id);
      const activityArr = [...status.task.activity];
      activityArr.push({ at: new Date().toISOString(), action: 'solution', by: 'orion', detail: { approach: 'Legacy' } });
      db.prepare('UPDATE para_tasks SET activity = ? WHERE id = ?')
        .run(JSON.stringify(activityArr), task.id);

      const result = mod.listSolutions(db, task.id);
      expect(result.count).toBe(1);
      expect(result.solutions[0].id).toMatch(/^legacy_/);
    });

    it('returns multiple solutions in order', () => {
      const task = seedTask(db);
      mod.addSolution(db, task.id, { approach: 'Alpha' }, 'orion');
      mod.addSolution(db, task.id, { approach: 'Beta' }, 'orion');
      mod.addSolution(db, task.id, { approach: 'Gamma' }, 'orion');

      const result = mod.listSolutions(db, task.id);
      expect(result.count).toBe(3);
      expect(result.solutions.map((s: any) => s.detail.approach)).toEqual(['Alpha', 'Beta', 'Gamma']);
    });

    it('throws when taskId is missing', () => {
      expect(() => mod.listSolutions(db, '')).toThrow('taskId required');
    });
  });

  // ── bindSolution ──────────────────────────────────────────────────────

  describe('bindSolution', () => {
    it('sets bound_solution_id column', () => {
      const task = seedTask(db);
      const { solutionId } = mod.addSolution(db, task.id, { approach: 'Test' }, 'orion');

      mod.bindSolution(db, task.id, solutionId);

      const status = mod.getTaskStatus(db, task.id);
      expect(status.task.boundSolutionId).toBe(solutionId);
    });

    it('changes status to queued', () => {
      const task = seedTask(db);
      expect(task.status).toBe('todo');

      const { solutionId } = mod.addSolution(db, task.id, { approach: 'Test' }, 'orion');
      mod.bindSolution(db, task.id, solutionId);

      const status = mod.getTaskStatus(db, task.id);
      expect(status.task.status).toBe('queued');
    });

    it('adds "bound" activity entry', () => {
      const task = seedTask(db);
      const { solutionId } = mod.addSolution(db, task.id, { approach: 'Test' }, 'orion');
      mod.bindSolution(db, task.id, solutionId);

      const status = mod.getTaskStatus(db, task.id);
      const boundEntry = status.task.activity.find((e: any) => e.action === 'bound');
      expect(boundEntry).toBeTruthy();
      expect(boundEntry.detail).toEqual({ solutionId });
    });

    it('throws on unknown solutionId', () => {
      const task = seedTask(db);
      expect(() => mod.bindSolution(db, task.id, 'sol_nonexistent')).toThrow('Solution not found');
    });

    it('returns structured result with taskId, solutionId, status, title', () => {
      const task = seedTask(db);
      const { solutionId } = mod.addSolution(db, task.id, { approach: 'Test' }, 'orion');

      const result = mod.bindSolution(db, task.id, solutionId);
      expect(result).toEqual({
        taskId: task.id,
        solutionId,
        status: 'queued',
        title: task.title,
      });
    });

    it('throws when taskId is missing', () => {
      expect(() => mod.bindSolution(db, '', 'sol_xxx')).toThrow('taskId required');
    });

    it('throws when solutionId is missing', () => {
      const task = seedTask(db);
      expect(() => mod.bindSolution(db, task.id, '')).toThrow('solutionId required');
    });
  });

  // ── getTaskSolution ───────────────────────────────────────────────────

  describe('getTaskSolution', () => {
    it('returns solutionId: null when no solution is bound', () => {
      const task = seedTask(db);
      const result = mod.getTaskSolution(db, task.id);
      expect(result).toEqual({
        taskId: task.id,
        solutionId: null,
        solution: null,
        boundAt: null,
      });
    });

    it('returns bound solution detail when bound', () => {
      const task = seedTask(db);
      const detail = { approach: 'Use DI pattern', files: ['src/app.ts'] };
      const { solutionId } = mod.addSolution(db, task.id, detail, 'architect');
      mod.bindSolution(db, task.id, solutionId);

      const result = mod.getTaskSolution(db, task.id);
      expect(result.taskId).toBe(task.id);
      expect(result.solutionId).toBe(solutionId);
      expect(result.solution).toEqual(detail);
      expect(result.boundAt).toBeTruthy();
    });

    it('handles null boundSolutionId gracefully', () => {
      const task = seedTask(db);
      // Verify no crash with a fresh task
      const result = mod.getTaskSolution(db, task.id);
      expect(result.solutionId).toBeNull();
      expect(result.solution).toBeNull();
      expect(result.boundAt).toBeNull();
    });

    it('throws when taskId is missing', () => {
      expect(() => mod.getTaskSolution(db, '')).toThrow('taskId required');
    });

    it('throws when task does not exist', () => {
      expect(() => mod.getTaskSolution(db, 'task_nonexistent')).toThrow('Task not found');
    });
  });
});
