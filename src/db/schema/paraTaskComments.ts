/**
 * Task comments table — comments on tasks.
 *
 * v1: UI stays flat (no threaded rendering).
 * Schema: `parent_id` column added in migration 0046 to prepare for threading
 * without a future ALTER TABLE. NULL for top-level comments; self-FK cascades.
 *
 * Part of Multica backend port (IMPL-000, §4a; migration 0046 M2).
 */

import {
  sqliteTable,
  text,
  index,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
import { paraTasks } from "./paraTasks";
import { paraTaskRuns } from "./paraTaskRuns";

export const paraTaskComments = sqliteTable(
  "para_task_comments",
  {
    /** Primary key, format: `cmt_<ulid>`. */
    id: text("id").primaryKey(),

    /** FK → para_tasks(id), CASCADE on delete. */
    taskId: text("task_id")
      .notNull()
      .references(() => paraTasks.id, { onDelete: "cascade" }),

    /** Author kind: user / agent / system. */
    authorType: text("author_type")
      .notNull()
      .$type<"user" | "agent" | "system">(),

    /** Author id (nullable for single-user vault). */
    authorId: text("author_id"),

    /** Markdown body. */
    bodyMd: text("body_md").notNull(),

    /** Comment kind (comment / status_change / run_summary / system). */
    kind: text("kind")
      .notNull()
      .default("comment")
      .$type<"comment" | "status_change" | "run_summary" | "system">(),

    /** Optional FK → para_task_runs(id), SET NULL on delete. */
    taskRunId: text("task_run_id").references(() => paraTaskRuns.id, {
      onDelete: "set null",
    }),

    /**
     * Optional parent comment id for threading (migration 0046 M2).
     * NULL for top-level comments. Self-FK with ON DELETE CASCADE: deleting a
     * parent cascades to replies. UI stays flat in v1 — column is schema-ready
     * for threaded rendering without a future ALTER TABLE.
     */
    parentId: text("parent_id").references(
      (): AnySQLiteColumn => paraTaskComments.id,
      { onDelete: "cascade" },
    ),

    createdAt: text("created_at")
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (table) => [
    index("idx_task_comments_task").on(table.taskId, table.createdAt),
    // Migration 0046 M2: parent_id index for thread traversal.
    index("idx_task_comments_parent").on(table.parentId),
  ],
);

export type ParaTaskComment = typeof paraTaskComments.$inferSelect;
export type NewParaTaskComment = typeof paraTaskComments.$inferInsert;
