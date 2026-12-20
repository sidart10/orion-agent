/**
 * Task runs table — one row per (task × agent × invocation).
 * Persists across sessions. Part of Multica backend port (IMPL-000, §4a).
 *
 * Lifecycle: queued → dispatched → running → {completed, failed, cancelled}.
 * Linked to a `conversations.id` (session) via `conversationId` and a Claude
 * SDK session id via `sdkSessionId` for `--resume`.
 */

import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
import { paraTasks } from "./paraTasks";
import { agents } from "./agents";
import { conversations } from "./conversations";

export const paraTaskRuns = sqliteTable(
  "para_task_runs",
  {
    /** Primary key, format: `run_<ulid>`. */
    id: text("id").primaryKey(),

    /** FK → para_tasks(id), CASCADE on delete. */
    taskId: text("task_id")
      .notNull()
      .references(() => paraTasks.id, { onDelete: "cascade" }),

    /** FK → agents(id), RESTRICT on delete (can't drop an agent with runs). */
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "restrict" }),

    /** FK → conversations(id), SET NULL on delete. */
    conversationId: text("conversation_id").references(() => conversations.id, {
      onDelete: "set null",
    }),

    /** Claude SDK session id for `--resume`. */
    sdkSessionId: text("sdk_session_id"),

    /** Working directory at launch. */
    workDir: text("work_dir"),

    /** Run status enum (6 values). */
    status: text("status")
      .notNull()
      .default("queued")
      .$type<
        | "queued"
        | "dispatched"
        | "running"
        | "completed"
        | "failed"
        | "cancelled"
      >(),

    /** How the run was triggered. */
    source: text("source")
      .notNull()
      .default("manual")
      .$type<"manual" | "autopilot" | "mention" | "webhook" | "api">(),

    /** Error string when status = failed. */
    error: text("error"),

    /** Final result blob (JSON). Nullable. */
    resultJson: text("result_json"),

    dispatchedAt: text("dispatched_at"),
    startedAt: text("started_at"),
    completedAt: text("completed_at"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(datetime('now'))`),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (table) => [
    index("idx_task_runs_task").on(table.taskId),
    index("idx_task_runs_agent").on(table.agentId),
    index("idx_task_runs_status").on(table.status),
    index("idx_task_runs_task_status").on(table.taskId, table.status),
  ],
);

export type ParaTaskRun = typeof paraTaskRuns.$inferSelect;
export type NewParaTaskRun = typeof paraTaskRuns.$inferInsert;
