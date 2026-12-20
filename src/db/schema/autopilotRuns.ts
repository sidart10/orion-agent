/**
 * Autopilot Runs table — proposal + execution record.
 *
 * Created in migration 0046 (C2). This is the AI-WITH-YOU seam: proposals live
 * here, NEVER in para_tasks. See docs/design/reference/ai-with-you-gate.md
 * ("classify-without-accept"): an autopilot produces a row with
 * status='proposed' — the user accepts → 'accepted' → dispatches → 'running'
 * etc. Only 'auto_enqueued' skips the accept gate, and the user must opt into
 * that per-rule (autopilots.acceptance_mode='auto').
 *
 * Status lifecycle:
 *   proposed ─accept─▶ accepted ─dispatch─▶ running ─▶ completed|failed
 *       │                                              ▲
 *       ├─dismiss─▶ dismissed                          │
 *       └─opt-in──▶ auto_enqueued ─────────────────────┘
 *                                                      │
 *                                   skip (concurrency) ┘
 *
 * Part of Multica backend port (IMPL-000 corrections; PLAN §15).
 */

import { sqliteTable, text, index } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
import { autopilots } from "./autopilots";
import { autopilotTriggers } from "./autopilotTriggers";
import { paraTasks } from "./paraTasks";
import { paraTaskRuns } from "./paraTaskRuns";

export const autopilotRuns = sqliteTable(
  "autopilot_runs",
  {
    /** Primary key, format: `arun_<ulid>`. */
    id: text("id").primaryKey(),

    /** FK → autopilots(id), CASCADE on delete. */
    autopilotId: text("autopilot_id")
      .notNull()
      .references(() => autopilots.id, { onDelete: "cascade" }),

    /** FK → autopilot_triggers(id), SET NULL on delete (trigger can be deleted mid-run). */
    triggerId: text("trigger_id").references(() => autopilotTriggers.id, {
      onDelete: "set null",
    }),

    /**
     * Source of the trigger that created this run. CHECK constraint enforced.
     *   - 'schedule' → cron fire
     *   - 'manual'   → user-initiated "Run now"
     *   - 'webhook'  → inbound webhook
     *   - 'api'      → programmatic IPC dispatch
     *   - 'mention'  → @mention routed to the autopilot
     */
    source: text("source")
      .notNull()
      .$type<"schedule" | "manual" | "webhook" | "api" | "mention">(),

    /**
     * Run status. CHECK constraint enforced by SQL schema.
     *
     * AI-WITH-YOU: 'proposed' is the default — rows stay here until the user
     * accepts (or the autopilot is 'auto' acceptance_mode with an opt-in).
     */
    status: text("status")
      .notNull()
      .default("proposed")
      .$type<
        | "proposed"
        | "accepted"
        | "dismissed"
        | "auto_enqueued"
        | "running"
        | "completed"
        | "failed"
        | "skipped"
      >(),

    /** Proposed task title (pre-rendered from autopilots.task_title_template). */
    proposedTitle: text("proposed_title").notNull(),

    /** Optional proposed notes/body for the task. */
    proposedNotes: text("proposed_notes"),

    /** FK → para_tasks(id), SET NULL on delete. Populated when run is accepted. */
    taskId: text("task_id").references(() => paraTasks.id, {
      onDelete: "set null",
    }),

    /** FK → para_task_runs(id), SET NULL on delete. Populated on dispatch. */
    taskRunId: text("task_run_id").references(() => paraTaskRuns.id, {
      onDelete: "set null",
    }),

    /** Timestamp of the trigger fire (ISO 8601). */
    triggeredAt: text("triggered_at")
      .notNull()
      .default(sql`(datetime('now'))`),

    /** Timestamp of the accept/dismiss decision (ISO 8601). */
    decidedAt: text("decided_at"),

    /** Timestamp of run completion (ISO 8601). */
    completedAt: text("completed_at"),

    /** Error message if status='failed'. */
    error: text("error"),

    // --- F-005 Archive C2 extension (Migration 0051, 2026-05-21) ---

    /**
     * Archive-candidate: the id of the PARA entity (project/area/resource) or
     * session being proposed for archival. NULL for task-centric runs.
     * A "stale candidate" (Consolidated Constraint #8) is an autopilot_runs
     * row with status='proposed' AND archive_entity_id IS NOT NULL — there is
     * no standalone stale_candidates table.
     */
    archiveEntityId: text("archive_entity_id"),

    /**
     * Archive-candidate: the entity type ('project' | 'area' | 'resource' |
     * 'session'). NULL for task-centric runs.
     */
    archiveEntityType: text("archive_entity_type"),

    /**
     * Archive-candidate: a human-readable reason the entity is stale
     * (e.g. "no activity for 90 days"). NULL for task-centric runs.
     */
    archiveReason: text("archive_reason"),
  },
  (table) => [
    index("idx_autopilot_runs_autopilot").on(table.autopilotId),
    index("idx_autopilot_runs_status").on(table.status),
    index("idx_autopilot_runs_task").on(table.taskId),
  ],
);

export type AutopilotRun = typeof autopilotRuns.$inferSelect;
export type NewAutopilotRun = typeof autopilotRuns.$inferInsert;
