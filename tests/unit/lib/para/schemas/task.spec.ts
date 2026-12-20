/**
 * Tests for Task Zod Schema
 * Updated for Kanban model (Phase 0: Command Center)
 *
 * Originally: Epic 4, Plan 2 (GTD schema)
 * Now: Kanban statuses (todo, doing, done, blocked) + enriched fields
 */
import { describe, it, expect } from 'vitest';

// Import schemas
import {
  TaskSchema,
  type Task,
} from '@/lib/para/schemas/task';

describe('TaskSchema (Kanban)', () => {
  const validTask = {
    id: 'task_abc123def456',
    title: 'Review PR #123',
    status: 'todo',
    created_at: '2026-01-27T00:00:00Z',
    updated_at: '2026-01-27T00:00:00Z',
  };

  describe('id validation', () => {
    it('should accept id starting with task_', () => {
      const result = TaskSchema.safeParse(validTask);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.id).toBe('task_abc123def456');
      }
    });

    it('should reject id not starting with task_', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        id: 'proj_abc123456789',
      });
      expect(result.success).toBe(false);
    });

    it('should reject id starting with area_', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        id: 'area_abc123456789',
      });
      expect(result.success).toBe(false);
    });

    it('should reject empty id', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        id: '',
      });
      expect(result.success).toBe(false);
    });

    it('should reject missing id', () => {
      const { id, ...withoutId } = validTask;
      const result = TaskSchema.safeParse(withoutId);
      expect(result.success).toBe(false);
    });
  });

  describe('title validation', () => {
    it('should accept non-empty title', () => {
      const result = TaskSchema.safeParse(validTask);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.title).toBe('Review PR #123');
      }
    });

    it('should accept single character title', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        title: 'X',
      });
      expect(result.success).toBe(true);
    });

    it('should reject empty title', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        title: '',
      });
      expect(result.success).toBe(false);
    });

    it('should reject missing title', () => {
      const { title, ...withoutTitle } = validTask;
      const result = TaskSchema.safeParse(withoutTitle);
      expect(result.success).toBe(false);
    });
  });

  describe('status validation (canonical 5-state lifecycle)', () => {
    // Canonical values parse to themselves.
    for (const s of ['todo', 'queued', 'in_progress', 'done', 'blocked'] as const) {
      it(`should accept canonical "${s}" status`, () => {
        const result = TaskSchema.safeParse({ ...validTask, status: s });
        expect(result.success).toBe(true);
        if (result.success) {
          expect(result.data.status).toBe(s);
        }
      });
    }

    // Legacy values are accepted and normalized to canonical on parse
    // (normalizeStatus self-heal — mirrors migration 0034/0056's mapping).
    const LEGACY_TO_CANONICAL: Record<string, string> = {
      registered: 'todo',
      planned: 'todo',
      executing: 'in_progress',
      paused: 'blocked',
      failed: 'blocked',
      completed: 'done',
    };
    for (const [legacy, canonical] of Object.entries(LEGACY_TO_CANONICAL)) {
      it(`should normalize legacy "${legacy}" -> "${canonical}"`, () => {
        const result = TaskSchema.safeParse({ ...validTask, status: legacy });
        expect(result.success).toBe(true);
        if (result.success) {
          expect(result.data.status).toBe(canonical);
        }
      });
    }

    // Genuine garbage (not canonical, not a known legacy value) still fails.
    for (const bad of ['planning', 'doing', 'next', 'waiting', 'active']) {
      it(`should reject invalid status "${bad}"`, () => {
        const result = TaskSchema.safeParse({ ...validTask, status: bad });
        expect(result.success).toBe(false);
      });
    }

    it('should reject missing status', () => {
      const { status, ...withoutStatus } = validTask;
      void status;
      const result = TaskSchema.safeParse(withoutStatus);
      expect(result.success).toBe(false);
    });
  });

  describe('priority validation (integer 1-5)', () => {
    it('should default to 3 (medium) when omitted', () => {
      const result = TaskSchema.safeParse(validTask);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.priority).toBe(3);
      }
    });

    it('should accept priority 1 (critical)', () => {
      const result = TaskSchema.safeParse({ ...validTask, priority: 1 });
      expect(result.success).toBe(true);
    });

    it('should accept priority 2 (high)', () => {
      const result = TaskSchema.safeParse({ ...validTask, priority: 2 });
      expect(result.success).toBe(true);
    });

    it('should accept priority 4 (low)', () => {
      const result = TaskSchema.safeParse({ ...validTask, priority: 4 });
      expect(result.success).toBe(true);
    });

    it('should accept priority 5 (wishlist)', () => {
      const result = TaskSchema.safeParse({ ...validTask, priority: 5 });
      expect(result.success).toBe(true);
    });

    it('should reject priority 0 (out of range)', () => {
      const result = TaskSchema.safeParse({ ...validTask, priority: 0 });
      expect(result.success).toBe(false);
    });

    it('should reject priority 6 (out of range)', () => {
      const result = TaskSchema.safeParse({ ...validTask, priority: 6 });
      expect(result.success).toBe(false);
    });

    it('should reject old string priority', () => {
      const result = TaskSchema.safeParse({ ...validTask, priority: 'high' });
      expect(result.success).toBe(false);
    });
  });

  describe('optional project_id validation', () => {
    it('should accept valid project_id starting with proj_', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        project_id: 'proj_abc123456789',
      });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.project_id).toBe('proj_abc123456789');
      }
    });

    it('should reject project_id not starting with proj_', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        project_id: 'task_abc123456789',
      });
      expect(result.success).toBe(false);
    });

    it('should accept missing project_id (optional)', () => {
      const result = TaskSchema.safeParse(validTask);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.project_id).toBeUndefined();
      }
    });
  });

  describe('optional area_id validation', () => {
    it('should accept valid area_id starting with area_', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        area_id: 'area_abc123456789',
      });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.area_id).toBe('area_abc123456789');
      }
    });

    it('should reject area_id not starting with area_', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        area_id: 'proj_abc123456789',
      });
      expect(result.success).toBe(false);
    });

    it('should accept missing area_id (optional)', () => {
      const result = TaskSchema.safeParse(validTask);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.area_id).toBeUndefined();
      }
    });
  });

  describe('optional due_date validation', () => {
    it('should accept valid YYYY-MM-DD date format', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        due_date: '2026-02-01',
      });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.due_date).toBe('2026-02-01');
      }
    });

    it('should accept end-of-year date', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        due_date: '2026-12-31',
      });
      expect(result.success).toBe(true);
    });

    it('should reject invalid date format (DD-MM-YYYY)', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        due_date: '01-02-2026',
      });
      expect(result.success).toBe(false);
    });

    it('should reject invalid date format (MM/DD/YYYY)', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        due_date: '02/01/2026',
      });
      expect(result.success).toBe(false);
    });

    it('should reject non-date string', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        due_date: 'tomorrow',
      });
      expect(result.success).toBe(false);
    });

    it('should accept missing due_date (optional)', () => {
      const result = TaskSchema.safeParse(validTask);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.due_date).toBeUndefined();
      }
    });
  });

  describe('new Kanban fields', () => {
    it('should accept do_date as YYYY-MM-DD', () => {
      const result = TaskSchema.safeParse({ ...validTask, do_date: '2026-03-01' });
      expect(result.success).toBe(true);
    });

    it('should accept assignee string', () => {
      const result = TaskSchema.safeParse({ ...validTask, assignee: 'Claude' });
      expect(result.success).toBe(true);
    });

    it('should accept blocked_by as string', () => {
      const result = TaskSchema.safeParse({ ...validTask, blocked_by: 'task_blocker' });
      expect(result.success).toBe(true);
    });

    it('should accept parent_id starting with task_', () => {
      const result = TaskSchema.safeParse({ ...validTask, parent_id: 'task_parent123' });
      expect(result.success).toBe(true);
    });

    it('should reject parent_id not starting with task_', () => {
      const result = TaskSchema.safeParse({ ...validTask, parent_id: 'proj_wrong' });
      expect(result.success).toBe(false);
    });

    it('should accept url as valid URL', () => {
      const result = TaskSchema.safeParse({ ...validTask, url: 'https://github.com/org/repo/issues/1' });
      expect(result.success).toBe(true);
    });

    it('should reject url that is not valid', () => {
      const result = TaskSchema.safeParse({ ...validTask, url: 'not a url' });
      expect(result.success).toBe(false);
    });

    it('should accept tags as array of strings', () => {
      const result = TaskSchema.safeParse({ ...validTask, tags: ['frontend', 'auth'] });
      expect(result.success).toBe(true);
    });

    it('should default tags to empty array', () => {
      const result = TaskSchema.safeParse(validTask);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.tags).toEqual([]);
      }
    });
  });

  describe('optional notes validation', () => {
    it('should accept notes string', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        notes: 'Need to check the auth changes',
      });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.notes).toBe('Need to check the auth changes');
      }
    });

    it('should accept multi-line notes', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        notes: 'Line 1\nLine 2\nLine 3',
      });
      expect(result.success).toBe(true);
    });

    it('should accept missing notes (optional)', () => {
      const result = TaskSchema.safeParse(validTask);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.notes).toBeUndefined();
      }
    });
  });

  describe('timestamp validation', () => {
    it('should accept valid ISO datetime for created_at', () => {
      const result = TaskSchema.safeParse(validTask);
      expect(result.success).toBe(true);
    });

    it('should accept datetime with timezone offset', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        created_at: '2026-01-27T12:00:00+05:30',
      });
      expect(result.success).toBe(true);
    });

    it('should reject invalid datetime format', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        created_at: 'not-a-date',
      });
      expect(result.success).toBe(false);
    });

    it('should reject missing created_at', () => {
      const { created_at, ...withoutCreatedAt } = validTask;
      const result = TaskSchema.safeParse(withoutCreatedAt);
      expect(result.success).toBe(false);
    });

    it('should require updated_at', () => {
      const { updated_at, ...withoutUpdatedAt } = validTask;
      const result = TaskSchema.safeParse(withoutUpdatedAt);
      expect(result.success).toBe(false);
    });

    it('should accept valid updated_at', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        updated_at: '2026-01-27T00:00:00Z',
      });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.updated_at).toBe('2026-01-27T00:00:00Z');
      }
    });

    it('should accept optional completed_at', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        status: 'completed',
        completed_at: '2026-01-28T12:00:00Z',
      });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.completed_at).toBe('2026-01-28T12:00:00Z');
      }
    });

    it('should reject invalid completed_at format', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        completed_at: 'yesterday',
      });
      expect(result.success).toBe(false);
    });
  });

  describe('full task validation', () => {
    it('should accept complete valid task with all optional fields', () => {
      const fullTask = {
        id: 'task_abc123def456',
        title: 'Review PR #123',
        status: 'registered',
        priority: 2,
        project_id: 'proj_abc123456789',
        area_id: 'area_xyz987654321',
        due_date: '2026-02-01',
        do_date: '2026-02-01',
        assignee: 'Sid',
        blocked_by: null,
        parent_id: null,
        url: 'https://github.com/org/repo/pull/123',
        notes: 'Need to check the auth changes',
        tags: ['frontend', 'auth'],
        created_at: '2026-01-27T00:00:00Z',
        updated_at: '2026-01-27T00:00:00Z',
      };
      const result = TaskSchema.safeParse(fullTask);
      expect(result.success).toBe(true);
    });

    it('should accept paused task with blocked_by field', () => {
      const blockedTask = {
        id: 'task_block123456',
        title: 'Implement feature X',
        status: 'paused',
        blocked_by: 'task_dep123456',
        created_at: '2026-01-27T00:00:00Z',
        updated_at: '2026-01-27T00:00:00Z',
      };
      const result = TaskSchema.safeParse(blockedTask);
      expect(result.success).toBe(true);
    });

    it('should accept completed task with completed_at', () => {
      const doneTask = {
        id: 'task_done123456',
        title: 'Completed task',
        status: 'completed',
        created_at: '2026-01-27T00:00:00Z',
        updated_at: '2026-01-28T15:30:00Z',
        completed_at: '2026-01-28T15:30:00Z',
      };
      const result = TaskSchema.safeParse(doneTask);
      expect(result.success).toBe(true);
    });
  });
});

// TaskListSchema tests removed — tasks.yaml format is no longer used (Phase 3F)

describe('Type exports (canonical 5-state lifecycle)', () => {
  it('should export Task type', () => {
    const task: Task = {
      id: 'task_test123456',
      title: 'Test Task',
      status: 'todo',
      priority: 3,
      tags: [],
      created_at: '2026-01-27T00:00:00Z',
      updated_at: '2026-01-27T00:00:00Z',
    };
    expect(task.title).toBe('Test Task');
    expect(task.status).toBe('todo');
  });

  it('should export Task type with optional fields', () => {
    const task: Task = {
      id: 'task_test123456',
      title: 'Test Task',
      status: 'in_progress',
      priority: 2,
      project_id: 'proj_abc123456789',
      area_id: 'area_xyz987654321',
      due_date: '2026-02-01',
      do_date: '2026-02-01',
      assignee: 'Sid',
      blocked_by: null,
      parent_id: null,
      url: 'https://example.com',
      notes: 'Some notes',
      tags: ['frontend'],
      created_at: '2026-01-27T00:00:00Z',
      updated_at: '2026-01-27T00:00:00Z',
      completed_at: '2026-01-28T00:00:00Z',
    };
    expect(task.project_id).toBe('proj_abc123456789');
    expect(task.assignee).toBe('Sid');
  });

  // TaskList type tests removed — tasks.yaml format is no longer used (Phase 3F)
});
