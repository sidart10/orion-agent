/**
 * Task Zod Schema
 *
 * Zod schemas for validating Task data structures.
 * Tasks use the canonical 5-state lifecycle with integer priority.
 *
 * @example
 * ```yaml
 * id: task_abc123def456
 * title: "Review PR #123"
 * status: todo
 * priority: 2
 * project_id: proj_abc123456789
 * area_id: area_xyz987654321
 * due_date: "2026-02-20"
 * do_date: "2026-02-19"
 * assignee: "Sid"
 * tags:
 *   - "frontend"
 *   - "auth"
 * notes: "Need to check the auth changes"
 * created_at: "2026-02-19T00:00:00Z"
 * updated_at: "2026-02-19T00:00:00Z"
 * ```
 */

import { z } from 'zod';
import {
  TASK_STATUSES,
  normalizeTaskStatusForSchema,
  type TaskStatus,
} from '@/lib/para/task-constants';

// =============================================================================
// Canonical task status (migration 0034/0057)
// =============================================================================

export { TASK_STATUSES, type TaskStatus };

/**
 * Normalize a legacy status string to canonical. Canonical values and unknown
 * strings pass through unchanged — so genuine garbage still fails the enum,
 * while known legacy values self-heal.
 */
export function normalizeStatus(status: string): string {
  return normalizeTaskStatusForSchema(status);
}

// =============================================================================
// Task Schema
// =============================================================================

/**
 * Schema for task data (canonical 5-state lifecycle)
 *
 * Statuses (canonical — migration 0034/0057):
 * - todo: Captured / not yet started
 * - queued: In the work queue
 * - in_progress: Actively being worked on
 * - done: Completed
 * - blocked: On hold / blocked
 *
 * Legacy values (registered/planned/executing/paused/completed/failed) are
 * accepted on parse and normalized via `normalizeStatus` so stray on-disk YAML
 * self-heals to canonical.
 *
 * Priority: 1-5 (1=highest, 5=lowest, default=3)
 *
 * @example
 * ```yaml
 * id: task_abc123def456
 * title: "Review PR #123"
 * status: todo
 * priority: 2
 * project_id: proj_abc123456789
 * due_date: "2026-02-20"
 * do_date: "2026-02-19"
 * tags:
 *   - "frontend"
 * created_at: "2026-02-19T00:00:00Z"
 * updated_at: "2026-02-19T00:00:00Z"
 * ```
 */
export const TaskSchema = z.object({
  /** Task ID - must start with 'task_' */
  id: z.string().startsWith('task_').min(6),

  /** Task title */
  title: z.string().min(1),

  /** Task status (canonical 5-state lifecycle; legacy values normalized on parse) */
  status: z.preprocess(
    (v) => (typeof v === 'string' ? normalizeStatus(v) : v),
    z.enum(TASK_STATUSES),
  ),

  /** Priority: 1-5 (1=highest, 5=lowest, defaults to 3) */
  priority: z.number().int().min(1).max(5).default(3),

  /** Optional hard deadline (YYYY-MM-DD format) */
  due_date: z.string().date().optional(),

  /** Optional planned work date (YYYY-MM-DD format) */
  do_date: z.string().date().optional(),

  /** Optional assignee name */
  assignee: z.string().optional(),

  /** Optional blocker reference (task ID or description) */
  blocked_by: z.string().nullable().optional(),

  /** Optional project reference (proj_xxx format) */
  project_id: z.string().startsWith('proj_').optional(),

  /** Optional area reference (area_xxx format) */
  area_id: z.string().startsWith('area_').optional(),

  /** Optional parent task ID for subtask hierarchy (task_xxx format) */
  parent_id: z.string().startsWith('task_').nullable().optional(),

  /** Optional external URL (issue tracker, PR, etc.) */
  url: z.string().url().nullable().optional(),

  /** Optional notes / description */
  notes: z.string().optional(),

  /** Tags for categorization (defaults to empty array) */
  tags: z.array(z.string()).default([]),

  /** Creation timestamp (ISO 8601 with offset) */
  created_at: z.string().datetime({ offset: true }),

  /** Last update timestamp (ISO 8601 with offset) */
  updated_at: z.string().datetime({ offset: true }),

  /** Optional completion timestamp (ISO 8601 with offset) */
  completed_at: z.string().datetime({ offset: true }).nullable().optional(),
});

/** TypeScript type for task */
export type Task = z.infer<typeof TaskSchema>;
