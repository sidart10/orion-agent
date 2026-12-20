/**
 * PARA Tasks Database Schema (Drizzle ORM)
 *
 * Defines SQLite table for PARA tasks:
 * - Statuses: todo, queued, in_progress, done, blocked
 * - Priority: 1-5 (integer, 1=highest, 5=lowest)
 * - PARA linkage: project_id, area_id
 * - Subtask hierarchy: parent_id
 * - Scheduling: due_date, do_date
 */
import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";

// =============================================================================
// PARA Tasks Table (20 columns, 8 indexes)
// =============================================================================

/**
 * Tasks table — PARA task model
 *
 * Tasks have:
 * - Status: todo, queued, in_progress, done, blocked
 * - Priority: 1-5 (integer, 1=highest, 3=default)
 * - Scheduling: due_date (hard deadline), do_date (planned work date)
 * - PARA linkage: project_id, area_id
 * - Hierarchy: parent_id for subtasks
 * - Source tracking: source_path points to the PARA entity directory
 * - Tags: JSON-serialized string[] for flexible categorization
 */
export const paraTasks = sqliteTable(
  "para_tasks",
  {
    // Primary key with prefix format: task_xxx
    id: text("id").primaryKey(),

    // Display title
    title: text("title").notNull(),

    // Status: todo, queued, in_progress, done, blocked
    status: text("status")
      .notNull()
      .$type<"todo" | "queued" | "in_progress" | "done" | "blocked">(),

    // Priority: 1-5 (integer, 1=highest, 5=lowest, default=3)
    priority: integer("priority").notNull().default(3),

    // Optional hard deadline (YYYY-MM-DD)
    dueDate: text("due_date"),

    // Optional planned work date (YYYY-MM-DD)
    doDate: text("do_date"),

    // Optional assignee name
    assignee: text("assignee"),

    // Optional blocker reference (task ID or description)
    blockedBy: text("blocked_by"),

    // Optional FK to PARA project (weak reference — no constraint)
    projectId: text("project_id"),

    // Optional FK to PARA area (weak reference — no constraint)
    areaId: text("area_id"),

    // Optional parent task ID for subtask hierarchy
    parentId: text("parent_id"),

    // Optional external URL (issue tracker, PR, etc.)
    url: text("url"),

    // Optional notes / description
    notes: text("notes"),

    // JSON-serialized string[] for tags
    tags: text("tags"),

    // Archive flag (integer boolean: 0 = false, 1 = true)
    isArchived: integer("is_archived").notNull().default(0),

    // Filesystem path to the source entity directory
    sourcePath: text("source_path").notNull(),

    // Timestamps (ISO format)
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),

    // Completion timestamp (ISO format, set when status → completed)
    completedAt: text("completed_at"),

    // --- Task Enrichment Phase 1 ---

    /**
     * Sequential ID per entity (human-friendly: 1, 2, 3...).
     *
     * Migration 0045 (Multica backend port, 2026-04-22) RENAMED the original
     * `seq` DB column to `entity_seq` to free the `seq` name for the global
     * monotonic counter. This column stays per-entity (indexed on
     * (source_path, entity_seq)) and is consumed by `src/lib/para/onboarding.ts`.
     */
    entity_seq: integer("entity_seq"),

    // Attribution: who created/completed
    createdBy: text("created_by"),
    completedBy: text("completed_by"),

    // Effort estimate in minutes
    estimateMinutes: integer("estimate_minutes"),

    // Recurrence rule (e.g., "every monday", "daily", cron expression)
    recurrence: text("recurrence"),

    // Manual sort order within entity
    sortOrder: integer("sort_order"),

    // Activity log: JSON array [{at, action, by, detail?}]
    activity: text("activity"),

    // Phase 4: Link to execution session (conversation_id from createSession)
    sessionId: text("session_id"),

    // Solution lifecycle: bound solution ID (sol_xxx)
    boundSolutionId: text("bound_solution_id"),

    // --- Multica Backend Port (Migration 0045, 2026-04-22) ---

    /**
     * Global monotonic task counter, allocated by SQLite trigger
     * `para_tasks_allocate_seq` on insert. Rendered to `identifier` as `T-{seq}`.
     * Locked decision #3 (2026-04-21).
     */
    seq: integer("seq"),

    /** Polymorphic assignee kind (co-exists with legacy `assignee` TEXT column). */
    assigneeType: text("assignee_type").$type<"user" | "agent">(),

    /** Polymorphic assignee id (user id or agent id). */
    assigneeId: text("assignee_id"),

    /** Human-facing identifier, trigger-rendered as `T-{seq}`. */
    identifier: text("identifier"),

    // Note: `position` TEXT column was removed in migration 0046.
    // Use `sortOrder` (INTEGER) above as the canonical drag-reorder field.
  },
  (table) => [
    index("idx_para_tasks_status").on(table.status),
    index("idx_para_tasks_project").on(table.projectId),
    index("idx_para_tasks_area").on(table.areaId),
    index("idx_para_tasks_due").on(table.dueDate),
    index("idx_para_tasks_do").on(table.doDate),
    index("idx_para_tasks_parent").on(table.parentId),
    index("idx_para_tasks_source").on(table.sourcePath),
    index("idx_para_tasks_archived").on(table.isArchived),
    // Per-entity seq: now indexes entity_seq (renamed from seq in migration 0045)
    index("idx_para_tasks_entity_seq").on(table.sourcePath, table.entity_seq),
    // Legacy assignee TEXT index — left intact per Opus A3 re-audit (2026-04-22)
    index("idx_para_tasks_assignee").on(table.assignee),
    index("idx_para_tasks_recurrence").on(table.recurrence),
    // Multica backend port additions (migration 0045)
    index("idx_tasks_assignee_polymorphic").on(
      table.assigneeType,
      table.assigneeId,
    ),
    index("idx_tasks_identifier").on(table.identifier),
  ],
);

// =============================================================================
// Type Exports
// =============================================================================

/** Full task row from the database */
export type ParaTask = typeof paraTasks.$inferSelect;

/** Insert payload (optional fields can be omitted) */
export type NewParaTask = typeof paraTasks.$inferInsert;
