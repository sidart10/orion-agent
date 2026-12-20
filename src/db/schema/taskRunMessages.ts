/**
 * Task run messages table — persistent event log.
 * Every streamed SDK event, partitioned by `task_run_id`.
 *
 * The fidelity enabler: without this, transcripts vanish on reload.
 * `seq` is monotonic per task_run, gap-free, enforced via UNIQUE constraint.
 *
 * Part of Multica backend port (IMPL-000, §4a).
 */

import {
  sqliteTable,
  text,
  integer,
  index,
  unique,
} from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
import { paraTaskRuns } from "./paraTaskRuns";

export const taskRunMessages = sqliteTable(
  "task_run_messages",
  {
    /** Primary key, format: `msg_<ulid>`. */
    id: text("id").primaryKey(),

    /** FK → para_task_runs(id), CASCADE on delete. */
    taskRunId: text("task_run_id")
      .notNull()
      .references(() => paraTaskRuns.id, { onDelete: "cascade" }),

    /** Monotonic sequence per task_run, gap-free. */
    seq: integer("seq").notNull(),

    /** Event type enum (5 values). */
    type: text("type")
      .notNull()
      .$type<"tool_use" | "tool_result" | "thinking" | "text" | "error">(),

    /** Tool name when type = tool_use/tool_result. */
    tool: text("tool"),

    /** Redacted JSON input (nullable). */
    inputJson: text("input_json"),

    /** Redacted JSON output (nullable). */
    outputJson: text("output_json"),

    /** Content for thinking/text/error events. */
    content: text("content"),

    /** Error flag (integer boolean: 0/1). */
    isError: integer("is_error").notNull().default(0),

    createdAt: text("created_at")
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (table) => [
    unique("task_run_messages_task_run_id_seq_unique").on(
      table.taskRunId,
      table.seq,
    ),
    index("idx_task_run_messages_run").on(table.taskRunId, table.seq),
  ],
);

export type TaskRunMessage = typeof taskRunMessages.$inferSelect;
export type NewTaskRunMessage = typeof taskRunMessages.$inferInsert;
