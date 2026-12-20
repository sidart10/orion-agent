/**
 * Tests for enriched TaskSchema (canonical lifecycle)
 *
 * Phase 0: Command Center Task Infrastructure
 * Updated: Phase 4 PARA Schema Alignment
 *
 * Validates the updated TaskSchema with:
 * - Canonical 5-state lifecycle with legacy status normalization
 * - Priority: integer 1-5 (1=highest, 5=lowest)
 * - Fields: do_date, assignee, blocked_by, url, tags
 * - Removed GTD fields: waiting_for, context
 */
import { describe, it, expect } from 'vitest';
import { TaskSchema } from '@/lib/para/schemas/task';
import {
  getTaskStatusDiagnostics,
  isActionableTaskStatus,
  isDoneTaskStatus,
  isOpenTaskStatus,
  normalizeTaskStatus,
} from '@/lib/para/task-constants';

describe('TaskSchema (canonical task lifecycle)', () => {
  const validTask = {
    id: 'task_abc123def456',
    title: 'Review PR #123',
    status: 'registered',
    priority: 3,
    due_date: '2026-02-20',
    do_date: '2026-02-19',
    assignee: 'Sid',
    blocked_by: null,
    project_id: 'proj_abc123456789',
    area_id: 'area_xyz987654321',
    parent_id: null,
    url: 'https://github.com/org/repo/pull/123',
    notes: 'Need to check the auth changes',
    tags: ['frontend', 'urgent'],
    created_at: '2026-02-19T00:00:00Z',
    updated_at: '2026-02-19T00:00:00Z',
    completed_at: null,
  };

  describe('valid tasks', () => {
    it('accepts a fully-specified task', () => {
      const result = TaskSchema.safeParse(validTask);
      expect(result.success).toBe(true);
    });

    it('accepts a minimal task (only required fields)', () => {
      const minimal = {
        id: 'task_abc123',
        title: 'Do something',
        status: 'registered',
        created_at: '2026-02-19T00:00:00Z',
        updated_at: '2026-02-19T00:00:00Z',
      };
      const result = TaskSchema.safeParse(minimal);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.priority).toBe(3); // default
        expect(result.data.tags).toEqual([]); // default
      }
    });
  });

  describe('canonical and legacy lifecycle statuses', () => {
    it.each(['todo', 'queued', 'in_progress', 'done', 'blocked'] as const)(
      'accepts canonical status "%s"',
      (status) => {
        const result = TaskSchema.safeParse({ ...validTask, status });
        expect(result.success).toBe(true);
        if (result.success) {
          expect(result.data.status).toBe(status);
        }
      }
    );

    it.each([
      ['registered', 'todo'],
      ['planned', 'todo'],
      ['executing', 'in_progress'],
      ['paused', 'blocked'],
      ['completed', 'done'],
      ['failed', 'blocked'],
    ] as const)(
      'normalizes legacy status "%s" to "%s"',
      (status, normalizedStatus) => {
        const result = TaskSchema.safeParse({ ...validTask, status });
        expect(result.success).toBe(true);
        if (result.success) {
          expect(result.data.status).toBe(normalizedStatus);
        }
      }
    );

    it('rejects unknown old Kanban statuses', () => {
      for (const oldStatus of ['doing']) {
        const result = TaskSchema.safeParse({ ...validTask, status: oldStatus });
        expect(result.success).toBe(false);
      }
    });

    it('rejects old GTD statuses', () => {
      for (const oldStatus of ['next', 'waiting', 'someday', 'cancelled']) {
        const result = TaskSchema.safeParse({ ...validTask, status: oldStatus });
        expect(result.success).toBe(false);
      }
    });
  });

  describe('shared status contract helpers', () => {
    it.each([
      ['registered', 'todo'],
      ['planned', 'todo'],
      ['executing', 'in_progress'],
      ['paused', 'blocked'],
      ['failed', 'blocked'],
      ['completed', 'done'],
    ] as const)(
      'normalizes legacy status "%s" to "%s" using the 0034/0057 mapping',
      (status, normalizedStatus) => {
        expect(normalizeTaskStatus(status)).toBe(normalizedStatus);
      }
    );

    it.each(['todo', 'queued', 'in_progress', 'done', 'blocked'] as const)(
      'passes canonical status "%s" through unchanged',
      (status) => {
        expect(normalizeTaskStatus(status)).toBe(status);
      }
    );

    it('treats blocked work as open but not actionable', () => {
      expect(isOpenTaskStatus('blocked')).toBe(true);
      expect(isActionableTaskStatus('blocked')).toBe(false);
      expect(isOpenTaskStatus('paused')).toBe(true);
      expect(isActionableTaskStatus('paused')).toBe(false);
      expect(isOpenTaskStatus('failed')).toBe(true);
      expect(isActionableTaskStatus('failed')).toBe(false);
    });

    it('treats legacy completed as done, not open', () => {
      expect(isDoneTaskStatus('completed')).toBe(true);
      expect(isOpenTaskStatus('completed')).toBe(false);
      expect(isActionableTaskStatus('completed')).toBe(false);
    });

    it('reports unknown statuses and keeps them out of all count predicates', () => {
      const diagnostics = getTaskStatusDiagnostics([
        'todo',
        'completed',
        'mystery',
        'mystery',
        'doing',
      ]);

      expect(diagnostics).toEqual({
        hasUnknownStatuses: true,
        unknownStatuses: {
          mystery: 2,
          doing: 1,
        },
      });
      expect(normalizeTaskStatus('mystery')).toBeNull();
      expect(isOpenTaskStatus('mystery')).toBe(false);
      expect(isActionableTaskStatus('mystery')).toBe(false);
      expect(isDoneTaskStatus('mystery')).toBe(false);
    });
  });

  describe('priority (integer 1-5)', () => {
    it.each([1, 2, 3, 4, 5])(
      'accepts priority %d',
      (priority) => {
        const result = TaskSchema.safeParse({ ...validTask, priority });
        expect(result.success).toBe(true);
      }
    );

    it('defaults to 3 (medium) when omitted', () => {
      const { priority: _omit, ...withoutPriority } = validTask;
      const result = TaskSchema.safeParse(withoutPriority);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.priority).toBe(3);
      }
    });

    it('rejects old string priorities', () => {
      for (const oldPriority of ['urgent', 'high', 'medium', 'low']) {
        const result = TaskSchema.safeParse({ ...validTask, priority: oldPriority });
        expect(result.success).toBe(false);
      }
    });

    it('rejects out-of-range integers', () => {
      expect(TaskSchema.safeParse({ ...validTask, priority: 0 }).success).toBe(false);
      expect(TaskSchema.safeParse({ ...validTask, priority: 6 }).success).toBe(false);
    });
  });

  describe('enriched fields', () => {
    it('accepts do_date as YYYY-MM-DD', () => {
      const result = TaskSchema.safeParse({ ...validTask, do_date: '2026-03-01' });
      expect(result.success).toBe(true);
    });

    it('rejects invalid do_date format', () => {
      const result = TaskSchema.safeParse({ ...validTask, do_date: 'tomorrow' });
      expect(result.success).toBe(false);
    });

    it('accepts assignee string', () => {
      const result = TaskSchema.safeParse({ ...validTask, assignee: 'Claude' });
      expect(result.success).toBe(true);
    });

    it('accepts blocked_by as task ID or null', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        blocked_by: 'task_blocker123',
      });
      expect(result.success).toBe(true);
    });

    it('accepts parent_id as task ID', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        parent_id: 'task_parent12345',
      });
      expect(result.success).toBe(true);
    });

    it('accepts url as valid URL or null', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        url: 'https://example.com/issue/42',
      });
      expect(result.success).toBe(true);
    });

    it('rejects url that is not a valid URL', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        url: 'not a url',
      });
      expect(result.success).toBe(false);
    });

    it('accepts tags as array of strings', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        tags: ['frontend', 'p0', 'auth'],
      });
      expect(result.success).toBe(true);
    });

    it('defaults tags to empty array', () => {
      const { tags: _omit, ...withoutTags } = validTask;
      const result = TaskSchema.safeParse(withoutTags);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.tags).toEqual([]);
      }
    });
  });

  describe('removed GTD fields', () => {
    it('does not accept waiting_for field', () => {
      const withWaitingFor = { ...validTask, waiting_for: 'someone' };
      const result = TaskSchema.safeParse(withWaitingFor);
      expect(result.success).toBe(true);
      if (result.success) {
        expect('waiting_for' in result.data).toBe(false);
      }
    });

    it('does not accept context field', () => {
      const withContext = { ...validTask, context: ['@office'] };
      const result = TaskSchema.safeParse(withContext);
      expect(result.success).toBe(true);
      if (result.success) {
        expect('context' in result.data).toBe(false);
      }
    });
  });

  describe('ID validation', () => {
    it('requires id to start with task_', () => {
      const result = TaskSchema.safeParse({ ...validTask, id: 'proj_123456' });
      expect(result.success).toBe(false);
    });

    it('requires id to be at least 6 characters', () => {
      const result = TaskSchema.safeParse({ ...validTask, id: 'task' });
      expect(result.success).toBe(false);
    });

    it('requires project_id to start with proj_', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        project_id: 'area_wrong123',
      });
      expect(result.success).toBe(false);
    });

    it('requires area_id to start with area_', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        area_id: 'proj_wrong123',
      });
      expect(result.success).toBe(false);
    });

    it('requires parent_id to start with task_', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        parent_id: 'proj_wrong123',
      });
      expect(result.success).toBe(false);
    });
  });

  describe('timestamp validation', () => {
    it('requires created_at as ISO 8601 with offset', () => {
      const result = TaskSchema.safeParse({ ...validTask, created_at: '2026-02-19' });
      expect(result.success).toBe(false);
    });

    it('requires updated_at as ISO 8601 with offset', () => {
      const result = TaskSchema.safeParse({ ...validTask, updated_at: 'yesterday' });
      expect(result.success).toBe(false);
    });

    it('accepts completed_at as ISO 8601 with offset', () => {
      const result = TaskSchema.safeParse({
        ...validTask,
        completed_at: '2026-02-19T12:00:00+05:30',
      });
      expect(result.success).toBe(true);
    });
  });
});

// TaskListSchema tests removed — tasks.yaml format is no longer used (Phase 3F)
