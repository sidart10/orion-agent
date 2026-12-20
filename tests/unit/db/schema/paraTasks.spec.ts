/**
 * Tests for para_tasks Database Schema (Drizzle ORM)
 *
 * Phase 0: Command Center Task Infrastructure
 *
 * Table: para_tasks — 32 columns, 13 indexes
 */
import { describe, it, expect } from 'vitest';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';

import {
  paraTasks,
  type ParaTask,
  type NewParaTask,
} from '@/db/schema';

// Helper to read the SQL column name from a Drizzle column definition
function getColumnName(column: SQLiteColumn): string {
  return column.name;
}

// =============================================================================
// paraTasks table (32 columns)
// =============================================================================

describe('paraTasks table', () => {
  describe('table definition', () => {
    it('exports table with correct SQL name', () => {
      const tableName = (paraTasks as any)[Symbol.for('drizzle:Name')];
      expect(tableName).toBe('para_tasks');
    });

    it('has exactly 32 columns', () => {
      const columns = Object.keys(paraTasks).filter(
        (key) => !key.startsWith('_') && typeof key === 'string'
      );
      expect(columns.length).toBe(32);
    });
  });

  describe('identity columns', () => {
    it('has id column as primary key', () => {
      expect(paraTasks.id).toBeDefined();
      expect(getColumnName(paraTasks.id)).toBe('id');
      expect(paraTasks.id.primary).toBe(true);
    });

    it('has title column (text, not null)', () => {
      expect(paraTasks.title).toBeDefined();
      expect(getColumnName(paraTasks.title)).toBe('title');
      expect(paraTasks.title.notNull).toBe(true);
    });
  });

  describe('status and priority columns', () => {
    it('has status column (text, not null)', () => {
      expect(paraTasks.status).toBeDefined();
      expect(getColumnName(paraTasks.status)).toBe('status');
      expect(paraTasks.status.notNull).toBe(true);
    });

    it('has priority column (integer, not null, default 3)', () => {
      expect(paraTasks.priority).toBeDefined();
      expect(getColumnName(paraTasks.priority)).toBe('priority');
      expect(paraTasks.priority.notNull).toBe(true);
    });
  });

  describe('date columns', () => {
    it('has dueDate column mapped to due_date', () => {
      expect(paraTasks.dueDate).toBeDefined();
      expect(getColumnName(paraTasks.dueDate)).toBe('due_date');
      expect(paraTasks.dueDate.notNull).toBe(false);
    });

    it('has doDate column mapped to do_date', () => {
      expect(paraTasks.doDate).toBeDefined();
      expect(getColumnName(paraTasks.doDate)).toBe('do_date');
      expect(paraTasks.doDate.notNull).toBe(false);
    });
  });

  describe('assignment columns', () => {
    it('has assignee column (text, optional)', () => {
      expect(paraTasks.assignee).toBeDefined();
      expect(getColumnName(paraTasks.assignee)).toBe('assignee');
      expect(paraTasks.assignee.notNull).toBe(false);
    });

    it('has blockedBy column mapped to blocked_by', () => {
      expect(paraTasks.blockedBy).toBeDefined();
      expect(getColumnName(paraTasks.blockedBy)).toBe('blocked_by');
      expect(paraTasks.blockedBy.notNull).toBe(false);
    });
  });

  describe('PARA linkage columns', () => {
    it('has projectId column mapped to project_id', () => {
      expect(paraTasks.projectId).toBeDefined();
      expect(getColumnName(paraTasks.projectId)).toBe('project_id');
      expect(paraTasks.projectId.notNull).toBe(false);
    });

    it('has areaId column mapped to area_id', () => {
      expect(paraTasks.areaId).toBeDefined();
      expect(getColumnName(paraTasks.areaId)).toBe('area_id');
      expect(paraTasks.areaId.notNull).toBe(false);
    });

    it('has parentId column mapped to parent_id', () => {
      expect(paraTasks.parentId).toBeDefined();
      expect(getColumnName(paraTasks.parentId)).toBe('parent_id');
      expect(paraTasks.parentId.notNull).toBe(false);
    });
  });

  describe('content columns', () => {
    it('has url column (text, optional)', () => {
      expect(paraTasks.url).toBeDefined();
      expect(getColumnName(paraTasks.url)).toBe('url');
      expect(paraTasks.url.notNull).toBe(false);
    });

    it('has notes column (text, optional)', () => {
      expect(paraTasks.notes).toBeDefined();
      expect(getColumnName(paraTasks.notes)).toBe('notes');
      expect(paraTasks.notes.notNull).toBe(false);
    });

    it('has tags column (text, JSON-serialized)', () => {
      expect(paraTasks.tags).toBeDefined();
      expect(getColumnName(paraTasks.tags)).toBe('tags');
      expect(paraTasks.tags.notNull).toBe(false);
    });
  });

  describe('archive and source columns', () => {
    it('has isArchived column mapped to is_archived (integer, not null, default 0)', () => {
      expect(paraTasks.isArchived).toBeDefined();
      expect(getColumnName(paraTasks.isArchived)).toBe('is_archived');
      expect(paraTasks.isArchived.notNull).toBe(true);
    });

    it('has sourcePath column mapped to source_path (text, not null)', () => {
      expect(paraTasks.sourcePath).toBeDefined();
      expect(getColumnName(paraTasks.sourcePath)).toBe('source_path');
      expect(paraTasks.sourcePath.notNull).toBe(true);
    });
  });

  describe('timestamp columns', () => {
    it('has createdAt column mapped to created_at (text, not null)', () => {
      expect(paraTasks.createdAt).toBeDefined();
      expect(getColumnName(paraTasks.createdAt)).toBe('created_at');
      expect(paraTasks.createdAt.notNull).toBe(true);
    });

    it('has updatedAt column mapped to updated_at (text, not null)', () => {
      expect(paraTasks.updatedAt).toBeDefined();
      expect(getColumnName(paraTasks.updatedAt)).toBe('updated_at');
      expect(paraTasks.updatedAt.notNull).toBe(true);
    });

    it('has completedAt column mapped to completed_at (text, optional)', () => {
      expect(paraTasks.completedAt).toBeDefined();
      expect(getColumnName(paraTasks.completedAt)).toBe('completed_at');
      expect(paraTasks.completedAt.notNull).toBe(false);
    });
  });

  describe('solution lifecycle columns', () => {
    it('has boundSolutionId column mapped to bound_solution_id (text, optional)', () => {
      expect(paraTasks.boundSolutionId).toBeDefined();
      expect(getColumnName(paraTasks.boundSolutionId)).toBe('bound_solution_id');
      expect(paraTasks.boundSolutionId.notNull).toBe(false);
    });
  });

  describe('type inference', () => {
    it('ParaTask type includes all required fields', () => {
      // Type-level check: compile-time validation
      const task: ParaTask = {
        id: 'task_abc123def456',
        title: 'Test task',
        status: 'todo',
        priority: 3,
        dueDate: null,
        doDate: null,
        assignee: null,
        blockedBy: null,
        projectId: null,
        areaId: null,
        parentId: null,
        url: null,
        notes: null,
        tags: null,
        isArchived: 0,
        sourcePath: '/path/to/tasks.yaml',
        createdAt: '2026-02-19T00:00:00Z',
        updatedAt: '2026-02-19T00:00:00Z',
        completedAt: null,
        seq: null,
        createdBy: null,
        completedBy: null,
        estimateMinutes: null,
        recurrence: null,
        sortOrder: null,
        activity: null,
        sessionId: null,
        boundSolutionId: null,
        entity_seq: null,
        assigneeType: null,
        assigneeId: null,
        identifier: null,
      };
      expect(task.id).toBe('task_abc123def456');
      expect(task.status).toBe('todo');
    });

    it('NewParaTask type allows omitting optional fields', () => {
      // Type-level check: compile-time validation
      const newTask: NewParaTask = {
        id: 'task_new123456789',
        title: 'New test task',
        status: 'in_progress',
        priority: 2,
        sourcePath: '/path/to/tasks.yaml',
        createdAt: '2026-02-19T00:00:00Z',
        updatedAt: '2026-02-19T00:00:00Z',
      };
      expect(newTask.id).toBe('task_new123456789');
      expect(newTask.status).toBe('in_progress');
    });
  });
});
