/**
 * Autopilot Triggers table — the "when" for an autopilot.
 *
 * Created in migration 0046 (C2) as part of the autopilots split:
 *   - `autopilots`         — WHAT to run
 *   - `autopilot_triggers` — WHEN to run (this file, 1:N from autopilot)
 *   - `autopilot_runs`     — proposal + execution record
 *
 * Data-preserving migration: existing autopilots.trigger_kind/cron_expression/
 * webhook_token/last_fired_at rows were promoted into this table with
 * `id = 'atrig_' || autopilot_id` before those columns were dropped from
 * autopilots.
 *
 * Part of Multica backend port (IMPL-000 corrections; PLAN §15).
 */

import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
import { autopilots } from "./autopilots";

export const autopilotTriggers = sqliteTable(
  "autopilot_triggers",
  {
    /** Primary key, format: `atrig_<ulid>` (legacy rows migrated from 0045 use `atrig_<autopilot_id>`). */
    id: text("id").primaryKey(),

    /** FK → autopilots(id), CASCADE on delete. */
    autopilotId: text("autopilot_id")
      .notNull()
      .references(() => autopilots.id, { onDelete: "cascade" }),

    /**
     * Trigger kind. CHECK constraint enforced by SQL schema.
     *   - 'schedule' → cron_expression required
     *   - 'webhook'  → webhook_token required
     *   - 'mention'  → fires on @mention routed to the autopilot
     *   - 'api'      → programmatic dispatch via IPC
     */
    kind: text("kind")
      .notNull()
      .$type<"schedule" | "webhook" | "mention" | "api">(),

    /** Enabled flag (INTEGER as boolean: 0 = disabled, 1 = enabled). Default 1. */
    enabled: integer("enabled").notNull().default(1),

    /** Cron expression (only used when kind='schedule'). */
    cronExpression: text("cron_expression"),

    /** IANA timezone for cron evaluation. Defaults to 'UTC'. */
    timezone: text("timezone").default("UTC"),

    /** Next scheduled fire time (ISO 8601). Scheduler updates after each run. */
    nextRunAt: text("next_run_at"),

    /** Webhook token (only used when kind='webhook'). */
    webhookToken: text("webhook_token"),

    /** Optional human-readable label (e.g. "Weekly digest — Mondays 09:00"). */
    label: text("label"),

    /** Last fire timestamp (ISO 8601). NULL until the trigger has fired once. */
    lastFiredAt: text("last_fired_at"),

    createdAt: text("created_at")
      .notNull()
      .default(sql`(datetime('now'))`),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (table) => [
    index("idx_autopilot_triggers_autopilot").on(table.autopilotId),
    // Partial index: only rows where the scheduler needs to look (partial
    // predicate is enforced at SQL level; Drizzle doesn't model it yet, so
    // the partial WHERE lives in the migration SQL only).
    index("idx_autopilot_triggers_next_run").on(table.nextRunAt),
  ],
);

export type AutopilotTrigger = typeof autopilotTriggers.$inferSelect;
export type NewAutopilotTrigger = typeof autopilotTriggers.$inferInsert;
