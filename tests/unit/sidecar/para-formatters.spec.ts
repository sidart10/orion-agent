/**
 * PARA Smart Formatters — Unit Tests
 *
 * Tests for src-tauri/sidecar/memory/para-formatters.mjs
 * Covers: relativeDate, formatTaskSummary, formatTasks, formatProjectSummary,
 *         formatEntities, formatInbox, formatOverview, formatNotFound,
 *         STATUS_LABELS, PRIORITY_LABELS
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Import all public exports from para-formatters
import {
  relativeDate,
  formatTaskSummary,
  formatTasks,
  formatProjectSummary,
  formatEntities,
  formatInbox,
  formatOverview,
  formatNotFound,
  STATUS_LABELS,
  PRIORITY_LABELS,
} from '../../../src-tauri/sidecar/memory/para-formatters.mjs';

// =============================================================================
// Label maps
// =============================================================================

describe('PARA Formatters — Label Maps', () => {
  it('STATUS_LABELS contains all 5 simplified statuses', () => {
    expect(STATUS_LABELS).toEqual({
      todo: 'TODO',
      queued: 'QUEUED',
      in_progress: 'IN PROGRESS',
      done: 'DONE',
      blocked: 'BLOCKED',
    });
  });

  it('STATUS_LABELS does NOT contain old statuses', () => {
    const keys = Object.keys(STATUS_LABELS);
    expect(keys).not.toContain('registered');
    expect(keys).not.toContain('planned');
    expect(keys).not.toContain('executing');
    expect(keys).not.toContain('completed');
    expect(keys).not.toContain('failed');
    expect(keys).not.toContain('paused');
  });

  it('PRIORITY_LABELS maps integers 1-5', () => {
    expect(PRIORITY_LABELS[1]).toBe('P1/urgent');
    expect(PRIORITY_LABELS[2]).toBe('P2/high');
    expect(PRIORITY_LABELS[3]).toBe('P3/medium');
    expect(PRIORITY_LABELS[4]).toBe('P4/low');
    expect(PRIORITY_LABELS[5]).toBe('P5/lowest');
    expect(Object.keys(PRIORITY_LABELS)).toHaveLength(5);
  });
});

// =============================================================================
// relativeDate
// =============================================================================

describe('PARA Formatters — relativeDate', () => {
  let realDateNow: typeof Date.now;

  beforeEach(() => {
    // Fix "now" to 2026-04-16 12:00:00 UTC for deterministic tests
    realDateNow = Date.now;
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-16T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns empty string for null/undefined', () => {
    expect(relativeDate(null)).toBe('');
    expect(relativeDate(undefined)).toBe('');
  });

  it('returns original string for invalid date', () => {
    expect(relativeDate('not-a-date')).toBe('not-a-date');
  });

  it('returns "today" for current date', () => {
    expect(relativeDate('2026-04-16')).toBe('today');
    expect(relativeDate('2026-04-16T08:30:00Z')).toBe('today');
  });

  it('returns "tomorrow" for next day', () => {
    expect(relativeDate('2026-04-17')).toBe('tomorrow');
  });

  it('returns "yesterday" for previous day', () => {
    expect(relativeDate('2026-04-15')).toBe('yesterday');
  });

  it('returns "in N days" for 2-7 days ahead', () => {
    expect(relativeDate('2026-04-18')).toBe('in 2 days');
    expect(relativeDate('2026-04-23')).toBe('in 7 days');
  });

  it('returns "N days ago" for 2-7 days behind', () => {
    expect(relativeDate('2026-04-14')).toBe('2 days ago');
    expect(relativeDate('2026-04-09')).toBe('7 days ago');
  });

  it('returns "Mon DD" format for dates beyond a week', () => {
    // Use dates far enough from "now" (2026-04-16) to be beyond 7 days
    const result1 = relativeDate('2026-03-01');
    const result2 = relativeDate('2026-06-15');
    // Should be in "Mon DD" format (e.g., "Mar 1", "Jun 15")
    // Exact day may shift due to timezone, so just check format
    expect(result1).toMatch(/^[A-Z][a-z]{2} \d{1,2}$/);
    expect(result2).toMatch(/^[A-Z][a-z]{2} \d{1,2}$/);
  });
});

// =============================================================================
// formatTaskSummary
// =============================================================================

describe('PARA Formatters — formatTaskSummary', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-16T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('formats task with status and title', () => {
    const result = formatTaskSummary({ status: 'todo', title: 'Set up CI' });
    expect(result).toBe('[TODO] Set up CI');
  });

  it('includes priority when present', () => {
    const result = formatTaskSummary({ status: 'in_progress', title: 'Fix auth', priority: 2 });
    expect(result).toContain('[IN PROGRESS] Fix auth');
    expect(result).toContain('P2/high');
  });

  it('includes due date as relative', () => {
    const result = formatTaskSummary({
      status: 'todo',
      title: 'Submit report',
      dueDate: '2026-04-17',
    });
    expect(result).toContain('due tomorrow');
  });

  it('includes assignee', () => {
    const result = formatTaskSummary({
      status: 'queued',
      title: 'Deploy service',
      assignee: 'orion',
    });
    expect(result).toContain('assigned: orion');
  });

  it('includes blocked-by info', () => {
    const result = formatTaskSummary({
      status: 'blocked',
      title: 'Integrate API',
      blockedBy: 'TSK-001',
    });
    expect(result).toContain('blocked by: TSK-001');
  });

  it('falls back to task.id when title is missing', () => {
    const result = formatTaskSummary({ status: 'todo', id: 'task_abc123' });
    expect(result).toContain('task_abc123');
  });

  it('handles unknown status gracefully (shows raw value)', () => {
    const result = formatTaskSummary({ status: 'mystery', title: 'Weird task' });
    expect(result).toContain('[mystery] Weird task');
  });

  it('supports snake_case field names (due_date, blocked_by)', () => {
    const result = formatTaskSummary({
      status: 'blocked',
      title: 'Waiting on upstream',
      due_date: '2026-04-16',
      blocked_by: 'DEP-002',
    });
    expect(result).toContain('due today');
    expect(result).toContain('blocked by: DEP-002');
  });
});

// =============================================================================
// formatTasks (list formatting at different detail levels)
// =============================================================================

describe('PARA Formatters — formatTasks', () => {
  const sampleTasks = [
    { status: 'todo', title: 'Task A', priority: 1 },
    { status: 'in_progress', title: 'Task B', priority: 3 },
    { status: 'done', title: 'Task C', priority: 4 },
  ];

  it('returns "No tasks found." for empty array', () => {
    expect(formatTasks([], 'summary')).toBe('No tasks found.');
    expect(formatTasks(null, 'summary')).toBe('No tasks found.');
  });

  it('counts detail level shows status breakdown', () => {
    const result = formatTasks(sampleTasks, 'counts');
    expect(result).toContain('3 tasks');
    expect(result).toContain('1 todo');
    expect(result).toContain('1 in progress');
    expect(result).toContain('1 done');
  });

  it('summary detail level shows numbered list', () => {
    const result = formatTasks(sampleTasks, 'summary');
    expect(result).toContain('1. [TODO] Task A');
    expect(result).toContain('2. [IN PROGRESS] Task B');
    expect(result).toContain('3. [DONE] Task C');
  });

  it('full detail level shows notes, tags, and IDs', () => {
    const tasks = [{
      status: 'todo',
      title: 'Deep task',
      id: 'task_deep',
      notes: 'Important context',
      tags: ['backend', 'p0'],
      doDate: '2026-04-18',
      projectId: 'proj_alpha',
    }];
    const result = formatTasks(tasks, 'full');
    expect(result).toContain('[TODO] Deep task');
    expect(result).toContain('ID: task_deep');
    expect(result).toContain('Notes: Important context');
    expect(result).toContain('Tags: backend, p0');
    expect(result).toContain('Project: proj_alpha');
  });
});

// =============================================================================
// formatProjectSummary
// =============================================================================

describe('PARA Formatters — formatProjectSummary', () => {
  it('formats project with task counts and area', () => {
    const project = { name: 'Alpha Project', status: 'active', priority: 2 };
    const taskCounts = { todo: 3, in_progress: 2, done: 5 };
    const linkedResources = ['Design Docs', 'API Spec'];
    const areaName = 'Engineering';

    const result = formatProjectSummary(project, taskCounts, linkedResources, areaName);
    expect(result).toContain('Alpha Project');
    expect(result).toContain('active');
    expect(result).toContain('P2/high');
    expect(result).toContain('area: Engineering');
    expect(result).toContain('3 todo');
    expect(result).toContain('2 in progress');
    expect(result).toContain('5 done');
    expect(result).toContain('Resources: Design Docs, API Spec');
  });

  it('handles minimal project (no task counts, no area)', () => {
    const project = { slug: 'beta' };
    const result = formatProjectSummary(project, {}, [], null);
    expect(result).toContain('beta');
    expect(result).not.toContain('area:');
    expect(result).not.toContain('Resources:');
  });
});

// =============================================================================
// formatEntities
// =============================================================================

describe('PARA Formatters — formatEntities', () => {
  const sampleEntities = [
    { name: 'Entity A', status: 'active', description: 'First entity' },
    { name: 'Entity B', status: 'archived' },
  ];

  it('returns "No Xs found." for empty list', () => {
    expect(formatEntities([], 'project', 'summary')).toBe('No projects found.');
    expect(formatEntities([], 'area', 'counts')).toBe('No areas found.');
    expect(formatEntities(null, 'resource', 'summary')).toBe('No resources found.');
  });

  it('counts detail level shows count with pluralization', () => {
    expect(formatEntities(sampleEntities, 'project', 'counts')).toBe('2 projects.');
    expect(formatEntities([sampleEntities[0]], 'area', 'counts')).toBe('1 area.');
  });

  it('summary detail level shows name+status with description', () => {
    const result = formatEntities(sampleEntities, 'project', 'summary');
    expect(result).toContain('1. Entity A (active)');
    expect(result).toContain('-- First entity');
    expect(result).toContain('2. Entity B (archived)');
  });

  it('full detail level shows all fields', () => {
    const entities = [{
      name: 'Full Entity',
      id: 'proj_full',
      status: 'active',
      description: 'A complete entity',
      path: '/vault/Projects/full-entity',
      priority: 1,
      kind: 'software',
      deadline: '2026-05-01',
    }];
    const result = formatEntities(entities, 'project', 'full');
    expect(result).toContain('## Full Entity');
    expect(result).toContain('ID: proj_full');
    expect(result).toContain('Status: active');
    expect(result).toContain('Description: A complete entity');
    expect(result).toContain('P1/urgent');
    expect(result).toContain('Kind: software');
  });
});

// =============================================================================
// formatInbox
// =============================================================================

describe('PARA Formatters — formatInbox', () => {
  it('returns "Inbox is empty." for empty array', () => {
    expect(formatInbox([], 'summary')).toBe('Inbox is empty.');
    expect(formatInbox(null, 'counts')).toBe('Inbox is empty.');
  });

  it('counts detail level shows count with pluralization', () => {
    const items = [
      { id: 'inbox_1', type: 'task' },
      { id: 'inbox_2', type: 'idea' },
    ];
    expect(formatInbox(items, 'counts')).toBe('2 inbox items.');
    expect(formatInbox([items[0]], 'counts')).toBe('1 inbox item.');
  });

  it('summary detail level shows type and title from metadata', () => {
    const items = [
      { id: 'inbox_1', type: 'task', metadata: { title: 'Buy groceries' } },
      { id: 'inbox_2', type: 'idea', metadata: JSON.stringify({ title: 'New feature' }) },
    ];
    const result = formatInbox(items, 'summary');
    expect(result).toContain('[TASK] Buy groceries');
    expect(result).toContain('[IDEA] New feature');
  });

  it('full detail level shows all fields', () => {
    const items = [{
      id: 'inbox_full',
      type: 'reference',
      metadata: { title: 'API docs' },
      source: 'conversation',
      priorityScore: 0.8,
      processed: false,
    }];
    const result = formatInbox(items, 'full');
    expect(result).toContain('[REFERENCE] API docs');
    expect(result).toContain('ID: inbox_full');
    expect(result).toContain('Source: conversation');
    expect(result).toContain('Priority: 0.8');
    expect(result).toContain('Processed: no');
  });
});

// =============================================================================
// formatOverview
// =============================================================================

describe('PARA Formatters — formatOverview', () => {
  it('formats combined dashboard with active projects, open tasks, inbox', () => {
    const data = {
      projects: {
        entities: [
          { name: 'Proj A', status: 'active' },
          { name: 'Proj B', status: 'archived' },
          { name: 'Proj C', status: 'active' },
        ],
      },
      tasks: {
        tasks: [
          { status: 'todo', title: 'T1' },
          { status: 'in_progress', title: 'T2' },
          { status: 'done', title: 'T3' },
          { status: 'todo', title: 'T4', dueDate: '2020-01-01' }, // overdue
        ],
      },
      inbox: {
        items: [
          { id: 'i1', processed: false },
          { id: 'i2', processed: true },
          { id: 'i3', processed: false },
        ],
      },
    };

    const result = formatOverview(data);
    expect(result).toContain('Projects: 2 active');
    expect(result).toContain('Proj A');
    expect(result).toContain('Proj C');
    // 3 open tasks (todo, in_progress, overdue-todo) — done is excluded
    expect(result).toContain('Tasks: 3 open');
    expect(result).toContain('1 overdue');
    expect(result).toContain('Inbox: 2 unprocessed');
  });

  it('handles empty data gracefully', () => {
    const result = formatOverview({ projects: {}, tasks: {}, inbox: {} });
    expect(result).toContain('Projects: 0 active');
    expect(result).toContain('Tasks: 0 open');
    expect(result).toContain('Inbox: 0 unprocessed');
  });
});

// =============================================================================
// formatNotFound
// =============================================================================

describe('PARA Formatters — formatNotFound', () => {
  it('returns error message with type and id', () => {
    expect(formatNotFound('task', 'TSK-999', [])).toBe("No task 'TSK-999' found.");
  });

  it('includes suggestions when provided', () => {
    const result = formatNotFound('project', 'alpha', ['alpha-v2', 'alpha-beta']);
    expect(result).toContain("No project 'alpha' found.");
    expect(result).toContain('Did you mean: alpha-v2, alpha-beta?');
  });

  it('handles null suggestions', () => {
    const result = formatNotFound('area', 'xyz', null);
    expect(result).toBe("No area 'xyz' found.");
  });
});
