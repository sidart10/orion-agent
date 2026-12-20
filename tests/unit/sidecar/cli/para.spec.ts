/**
 * CLI PARA Command Tests
 *
 * Tests the `orion para` CLI command group via subprocess execution:
 * - para list-entities: List projects, areas, or resources with filters
 * - para list-tasks: List tasks with status/priority/today filters
 * - para list-inbox: List inbox items with processed/type filters
 *
 * Each test runs the CLI binary against a pre-seeded SQLite database
 * to verify end-to-end correctness including camelCase conversion.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { join } from 'path';
import { existsSync, readFileSync } from 'fs';
import {
  createTestDir,
  createTestDb,
  writeConfig,
  runCliJson,
  cleanupTestDir,
} from './helpers';

let testDir: string;
let dbPath: string;
let configPath: string;

const SEED_DATA = `
  -- Projects
  INSERT INTO para_projects (id, name, status, path, description, created_at, updated_at, priority, progress)
    VALUES ('proj_alpha', 'Alpha Project', 'active', '/test/alpha', 'First project', '2026-03-19T10:00:00Z', '2026-03-19T10:00:00Z', 'high', 50);
  INSERT INTO para_projects (id, name, status, path, description, created_at, updated_at, priority, progress)
    VALUES ('proj_beta', 'Beta Project', 'done', '/test/beta', 'Second project', '2026-03-18T10:00:00Z', '2026-03-18T10:00:00Z', 'medium', 100);
  INSERT INTO para_projects (id, name, status, path, description, created_at, updated_at, priority, progress)
    VALUES ('proj_gamma', 'Gamma Project', 'active', '/test/gamma', 'Third project', '2026-03-17T10:00:00Z', '2026-03-17T10:00:00Z', 'low', 25);

  -- Areas
  INSERT INTO para_areas (id, name, status, path, description, created_at, updated_at, review_cadence)
    VALUES ('area_health', 'Health', 'active', '/test/area/health', 'Health and fitness', '2026-03-19T10:00:00Z', '2026-03-19T10:00:00Z', 'weekly');
  INSERT INTO para_areas (id, name, status, path, description, created_at, updated_at, review_cadence)
    VALUES ('area_finance', 'Finances', 'active', '/test/area/finance', 'Financial management', '2026-03-18T10:00:00Z', '2026-03-18T10:00:00Z', 'monthly');

  -- Resources
  INSERT INTO para_resources (id, name, status, path, description, created_at, updated_at, category, type)
    VALUES ('res_notes', 'Dev Notes', 'active', '/test/resource/notes', 'Development notes', '2026-03-19T10:00:00Z', '2026-03-19T10:00:00Z', 'reference', 'document');

  -- Tasks
  INSERT INTO para_tasks (id, title, status, priority, due_date, do_date, project_id, source_path, created_at, updated_at, seq, is_archived, tags, activity)
    VALUES ('task_1', 'Write unit tests', 'todo', 2, '2026-03-20', '2026-03-19', 'proj_alpha', '/test/path', '2026-03-19T10:00:00Z', '2026-03-19T10:00:00Z', 1, 0, '["testing","dev"]', '[]');
  INSERT INTO para_tasks (id, title, status, priority, due_date, do_date, project_id, source_path, created_at, updated_at, seq, is_archived, tags, activity)
    VALUES ('task_2', 'Fix bug #42', 'in_progress', 1, '2026-03-19', '2026-03-19', 'proj_alpha', '/test/path', '2026-03-19T09:00:00Z', '2026-03-19T09:00:00Z', 2, 0, '[]', '[]');
  INSERT INTO para_tasks (id, title, status, priority, due_date, project_id, source_path, created_at, updated_at, seq, is_archived, tags, activity)
    VALUES ('task_3', 'Review PR', 'done', 3, '2026-03-18', 'proj_beta', '/test/path', '2026-03-18T10:00:00Z', '2026-03-18T10:00:00Z', 3, 0, '[]', '[]');
  INSERT INTO para_tasks (id, title, status, priority, project_id, source_path, created_at, updated_at, seq, is_archived, tags, activity)
    VALUES ('task_4', 'Archived task', 'done', 4, 'proj_alpha', '/test/path', '2026-03-17T10:00:00Z', '2026-03-17T10:00:00Z', 4, 1, '[]', '[]');
  INSERT INTO para_tasks (id, title, status, priority, due_date, do_date, project_id, area_id, source_path, created_at, updated_at, seq, is_archived, tags, activity)
    VALUES ('task_5', 'Morning workout', 'todo', 4, '2026-03-19', '2026-03-19', NULL, 'area_health', '/test/path', '2026-03-19T08:00:00Z', '2026-03-19T08:00:00Z', 5, 0, '[]', '[]');

  -- Inbox items
  INSERT INTO para_inbox_items (id, type, source, priority_score, processed, path, created_at, updated_at)
    VALUES ('inbox_1', 'task', 'chat', 50, 0, '/test/inbox/1', '2026-03-19T10:00:00Z', '2026-03-19T10:00:00Z');
  INSERT INTO para_inbox_items (id, type, source, priority_score, processed, path, created_at, updated_at)
    VALUES ('inbox_2', 'note', 'capture', 30, 1, '/test/inbox/2', '2026-03-19T09:00:00Z', '2026-03-19T09:00:00Z');
  INSERT INTO para_inbox_items (id, type, source, priority_score, processed, path, created_at, updated_at)
    VALUES ('inbox_3', 'task', 'cron', 70, 0, '/test/inbox/3', '2026-03-19T08:00:00Z', '2026-03-19T08:00:00Z');
`;

beforeAll(() => {
  testDir = createTestDir('para');
  dbPath = join(testDir, 'orion.db');
  createTestDb(dbPath, SEED_DATA);
  configPath = writeConfig(testDir, dbPath);
});

afterAll(() => {
  cleanupTestDir(testDir);
});

// =========================================================================
// list-entities
// =========================================================================

describe('orion para list-entities', () => {
  it('returns projects as an array with camelCase keys', () => {
    const { data, code } = runCliJson(['para', 'list-entities', '--type', 'project'], configPath);
    expect(code).toBe(0);

    const result = data as { entities: Array<Record<string, unknown>>; count: number; type: string };
    expect(result.type).toBe('project');
    expect(result.entities).toBeInstanceOf(Array);
    expect(result.count).toBe(3);

    const first = result.entities[0];
    // camelCase keys
    expect(first).toHaveProperty('id');
    expect(first).toHaveProperty('name');
    expect(first).toHaveProperty('createdAt');
    expect(first).toHaveProperty('updatedAt');
    // Should NOT have snake_case
    expect(first).not.toHaveProperty('created_at');
    expect(first).not.toHaveProperty('updated_at');
  });

  it('returns areas with area-specific fields', () => {
    const { data, code } = runCliJson(['para', 'list-entities', '--type', 'area'], configPath);
    expect(code).toBe(0);

    const result = data as { entities: Array<Record<string, unknown>>; count: number };
    expect(result.count).toBe(2);

    const first = result.entities[0];
    expect(first).toHaveProperty('reviewCadence');
    expect(first).toHaveProperty('heartbeatCadence');
  });

  it('returns resources with resource-specific fields', () => {
    const { data, code } = runCliJson(['para', 'list-entities', '--type', 'resource'], configPath);
    expect(code).toBe(0);

    const result = data as { entities: Array<Record<string, unknown>>; count: number };
    expect(result.count).toBe(1);

    const first = result.entities[0];
    expect(first).toHaveProperty('category');
    expect(first).toHaveProperty('resourceType');
    expect(first).toHaveProperty('sourceUrl');
  });

  it('filters entities by --status', () => {
    const { data, code } = runCliJson(
      ['para', 'list-entities', '--type', 'project', '--status', 'active'],
      configPath,
    );
    expect(code).toBe(0);

    const result = data as { entities: Array<{ status: string }> };
    expect(result.entities.length).toBe(2);
    for (const entity of result.entities) {
      expect(entity.status).toBe('active');
    }
  });

  it('returns error when --type is missing', () => {
    const { data, code } = runCliJson(['para', 'list-entities'], configPath);
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('Invalid usage');
  });

  it('returns error for invalid entity type', () => {
    const { data, code } = runCliJson(
      ['para', 'list-entities', '--type', 'bogus'],
      configPath,
    );
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('Invalid entity type');
  });
});

describe('orion para write queue integration', () => {
  it('enqueues vault-index maintenance after successful entity creation', () => {
    const { data, code } = runCliJson(
      ['para', 'create-entity', '--type', 'resource', '--name', 'Queue Probe'],
      configPath,
    );
    expect(code).toBe(0);
    expect((data as any).path).toContain(join('Resources', 'queue-probe'));

    const queuePath = join(testDir, 'vault', '.orion', 'vault-index-maintenance', 'queue', 'pending.json');
    expect(existsSync(queuePath)).toBe(true);
    const queue = JSON.parse(readFileSync(queuePath, 'utf-8'));
    expect(queue.items).toContainEqual(expect.objectContaining({
      bundlePath: 'Resources/queue-probe',
      action: 'mark-stale',
    }));
  });
});

// =========================================================================
// list-tasks
// =========================================================================

describe('orion para list-tasks', () => {
  it('returns non-archived tasks as an array', () => {
    const { data, code } = runCliJson(['para', 'list-tasks'], configPath);
    expect(code).toBe(0);

    const result = data as { tasks: Array<Record<string, unknown>> };
    expect(result.tasks).toBeInstanceOf(Array);
    // task_4 is archived, so only 4 tasks
    expect(result.tasks.length).toBe(4);
    // None should be archived
    for (const task of result.tasks) {
      expect(task.isArchived).toBe(false);
    }
  });

  it('uses camelCase keys including dueDate and projectId', () => {
    const { data } = runCliJson(['para', 'list-tasks'], configPath);
    const result = data as { tasks: Array<Record<string, unknown>> };
    const task = result.tasks[0];

    expect(task).toHaveProperty('dueDate');
    expect(task).toHaveProperty('doDate');
    expect(task).toHaveProperty('projectId');
    expect(task).toHaveProperty('areaId');
    expect(task).toHaveProperty('isArchived');
    expect(task).toHaveProperty('createdAt');
    expect(task).toHaveProperty('sortOrder');
    // snake_case should not be present
    expect(task).not.toHaveProperty('due_date');
    expect(task).not.toHaveProperty('project_id');
    expect(task).not.toHaveProperty('is_archived');
  });

  it('returns isArchived as boolean (not integer)', () => {
    const { data } = runCliJson(['para', 'list-tasks'], configPath);
    const result = data as { tasks: Array<{ isArchived: boolean }> };
    for (const task of result.tasks) {
      expect(typeof task.isArchived).toBe('boolean');
    }
  });

  it('parses tags from JSON string to array', () => {
    const { data } = runCliJson(['para', 'list-tasks'], configPath);
    const result = data as { tasks: Array<{ id: string; tags: string[] }> };
    const task1 = result.tasks.find(t => t.id === 'task_1');
    expect(task1).toBeDefined();
    expect(Array.isArray(task1!.tags)).toBe(true);
    expect(task1!.tags).toContain('testing');
    expect(task1!.tags).toContain('dev');
  });

  it('filters by --status todo', () => {
    const { data, code } = runCliJson(
      ['para', 'list-tasks', '--status', 'todo'],
      configPath,
    );
    expect(code).toBe(0);

    const result = data as { tasks: Array<{ status: string }> };
    for (const task of result.tasks) {
      expect(task.status).toBe('todo');
    }
    // task_1 and task_5 are todo
    expect(result.tasks.length).toBe(2);
  });

  it('filters by --today with --today-date', () => {
    const { data, code } = runCliJson(
      ['para', 'list-tasks', '--today', '--today-date', '2026-03-19'],
      configPath,
    );
    expect(code).toBe(0);

    const result = data as { tasks: Array<{ id: string; dueDate: string | null; doDate: string | null }> };
    // Tasks with due_date or do_date = 2026-03-19:
    // task_2: due_date=2026-03-19, do_date=2026-03-19
    // task_5: due_date=2026-03-19, do_date=2026-03-19
    // task_1 has do_date=2026-03-19 (qualifies too)
    for (const task of result.tasks) {
      const isToday =
        task.dueDate === '2026-03-19' || task.doDate === '2026-03-19';
      expect(isToday).toBe(true);
    }
  });

  it('filters by --project-id', () => {
    const { data, code } = runCliJson(
      ['para', 'list-tasks', '--project-id', 'proj_alpha'],
      configPath,
    );
    expect(code).toBe(0);

    const result = data as { tasks: Array<{ projectId: string }> };
    for (const task of result.tasks) {
      expect(task.projectId).toBe('proj_alpha');
    }
  });

  it('returns error for invalid status value', () => {
    const { data, code } = runCliJson(
      ['para', 'list-tasks', '--status', 'invalid'],
      configPath,
    );
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('Invalid status');
  });
});

// =========================================================================
// list-inbox
// =========================================================================

describe('orion para list-inbox', () => {
  it('returns inbox items as an array', () => {
    const { data, code } = runCliJson(['para', 'list-inbox'], configPath);
    expect(code).toBe(0);

    const result = data as { items: Array<Record<string, unknown>>; count: number };
    expect(result.items).toBeInstanceOf(Array);
    expect(result.count).toBe(3);
  });

  it('uses camelCase keys including priorityScore and createdAt', () => {
    const { data } = runCliJson(['para', 'list-inbox'], configPath);
    const result = data as { items: Array<Record<string, unknown>> };
    const item = result.items[0];

    expect(item).toHaveProperty('priorityScore');
    expect(item).toHaveProperty('createdAt');
    expect(item).toHaveProperty('updatedAt');
    expect(item).not.toHaveProperty('priority_score');
    expect(item).not.toHaveProperty('created_at');
  });

  it('returns processed as boolean (not integer)', () => {
    const { data } = runCliJson(['para', 'list-inbox'], configPath);
    const result = data as { items: Array<{ processed: boolean }> };
    for (const item of result.items) {
      expect(typeof item.processed).toBe('boolean');
    }
  });

  it('filters by --type task', () => {
    const { data, code } = runCliJson(
      ['para', 'list-inbox', '--type', 'task'],
      configPath,
    );
    expect(code).toBe(0);

    const result = data as { items: Array<{ type: string }> };
    for (const item of result.items) {
      expect(item.type).toBe('task');
    }
    expect(result.items.length).toBe(2);
  });

  it('filters unprocessed items by default when --processed is false', () => {
    const { data, code } = runCliJson(
      ['para', 'list-inbox', '--processed', 'false'],
      configPath,
    );
    expect(code).toBe(0);

    const result = data as { items: Array<{ processed: boolean }> };
    for (const item of result.items) {
      expect(item.processed).toBe(false);
    }
    // inbox_1 and inbox_3 are unprocessed
    expect(result.items.length).toBe(2);
  });
});

// =========================================================================
// Router
// =========================================================================

describe('orion para router', () => {
  it('returns error for unknown para subcommand', () => {
    const { data, code } = runCliJson(['para', 'bogus'], configPath);
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('Unknown para command');
  });

  it('returns usage error when no subcommand is given', () => {
    const { data, code } = runCliJson(['para'], configPath);
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('Invalid usage');
  });
});
