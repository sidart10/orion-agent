/**
 * Autopilots table — the "what runs" (split from trigger/run logic in 0046).
 *
 * Migration 0046 (C2) split the original single-table design into three:
 *   - `autopilots`         — WHAT to run (this file)
 *   - `autopilot_triggers` — WHEN to run (see autopilotTriggers.ts)
 *   - `autopilot_runs`     — proposal + execution record (see autopilotRuns.ts)
 *
 * 0046 dropped `trigger_kind`, `cron_expression`, `webhook_token`,
 * `last_fired_at` from this table (now live on autopilot_triggers) and added
 * `concurrency_policy` ('skip' | 'queue' | 'replace').
 *
 * LOCKED decision #4 (2026-04-21): `acceptance_mode` DEFAULT 'suggest'.
 * AI-WITH-YOU gate: autopilots propose — the user accepts per-rule before
 * flipping that rule to 'auto'. New rules are always 'suggest' until the
 * user opts in; NEVER silent (see docs/design/reference/ai-with-you-gate.md).
 *
 * Part of Multica backend port (IMPL-000, §4a).
 */

import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
import { agents } from "./agents";

export const autopilots = sqliteTable(
  "autopilots",
  {
    /** Primary key, format: `auto_<ulid>`. */
    id: text("id").primaryKey(),

    /** Display name. */
    name: text("name").notNull(),

    /** Optional long-form description. */
    description: text("description"),

    /**
     * FK → agents(id), CASCADE on delete.
     *
     * NOT-NULL retained (F-005 / migration 0051). Auto-archive rules
     * (kind='archive') have no real agent; rather than rebuild this table to
     * drop the NOT NULL constraint + FK, archive rules point at the seeded
     * sentinel agent 'agent_system_archive' (not dispatchable). See migration
     * 0051 header for the full lower-blast-radius decision.
     */
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),

    /** Optional scoping project (weak reference — no FK). */
    projectId: text("project_id"),

    /**
     * Template string used to render created task titles.
     *
     * NOT-NULL retained (F-005 / migration 0051). Auto-archive rules
     * (kind='archive') have no task title; rather than rebuild this table to
     * drop the NOT NULL constraint, archive rules use the fixed sentinel
     * string '[archive-rule]'. See migration 0051 header for the full
     * lower-blast-radius decision.
     */
    taskTitleTemplate: text("task_title_template").notNull(),

    /** Priority 1-5 of the created task (default 3). */
    priority: integer("priority").notNull().default(3),

    /** Lifecycle status. */
    status: text("status")
      .notNull()
      .default("active")
      .$type<"active" | "paused" | "archived">(),

    /**
     * Acceptance mode — DEFAULT 'suggest' per locked decision #4.
     * 'suggest' → autopilot queues a candidate task; user accepts to dispatch.
     * 'auto'    → autopilot dispatches a run immediately (user must opt in).
     */
    acceptanceMode: text("acceptance_mode")
      .notNull()
      .default("suggest")
      .$type<"suggest" | "auto">(),

    /**
     * Concurrency policy when a trigger fires while an existing run is live.
     *   'skip'    → ignore the new trigger (default)
     *   'queue'   → queue the new run behind the current one
     *   'replace' → cancel the current run and start the new one
     *
     * Added in migration 0046 (C2). CHECK constraint enforced by SQL schema.
     */
    concurrencyPolicy: text("concurrency_policy")
      .notNull()
      .default("skip")
      .$type<"skip" | "queue" | "replace">(),

    // --- F-005 Archive C2 extension (Migration 0051, 2026-05-21) ---

    /**
     * Discriminator separating regular task autopilots from auto-archive rules.
     *   'task'    → the canonical autopilot (renders task_title_template into
     *               a para_task via the autopilot runner).
     *   'archive' → an auto-archive rule (Consolidated Constraint #8). No
     *               standalone auto_archive_rules table — an archive rule IS
     *               an autopilots row with kind='archive'.
     * DEFAULT 'task' so every pre-0051 row keeps its meaning.
     */
    kind: text("kind").notNull().default("task").$type<"task" | "archive">(),

    /**
     * Archive-rule scope — which PARA category the rule sweeps.
     * NULL for kind='task' rows. ('project' | 'area' | 'resource' | 'session')
     */
    archiveCategory: text("archive_category").$type<
      "project" | "area" | "resource" | "session"
    >(),

    /**
     * Archive-rule idle threshold in days — entities untouched for longer than
     * this become stale candidates. NULL for kind='task' rows.
     */
    archiveDaysIdle: integer("archive_days_idle"),

    createdAt: text("created_at")
      .notNull()
      .default(sql`(datetime('now'))`),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (table) => [
    index("idx_autopilots_agent").on(table.agentId),
    index("idx_autopilots_status").on(table.status),
  ],
);

export type Autopilot = typeof autopilots.$inferSelect;
export type NewAutopilot = typeof autopilots.$inferInsert;
