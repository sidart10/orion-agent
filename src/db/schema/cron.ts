/**
 * Cron Jobs / Background Scheduler Database Schema (Drizzle ORM)
 *
 * Defines SQLite tables for background task scheduling:
 * - cron_jobs: Job definitions with schedule/trigger, payload, and permission config
 * - cron_runs: Execution history for each job run
 */
import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";

// =============================================================================
// Cron Jobs Table (34 columns)
// =============================================================================

/**
 * Cron jobs table - stores scheduled task definitions
 *
 * Jobs have:
 * - Schedule: kind (at, every, cron, trigger) + config
 * - Trigger: slug, ID, config, status, cooldown (for event-driven jobs)
 * - Payload: JSON action descriptor
 * - Permission: mode + approved tools + budget
 * - Status tracking: last run, errors, etc.
 */
export const cronJobs = sqliteTable(
  "cron_jobs",
  {
    // Primary key with prefix format: cjob_xxx
    id: text("id").primaryKey(),

    // Display name
    name: text("name").notNull(),

    // Optional description
    description: text("description"),

    // Schedule kind: at, every, cron
    scheduleKind: text("schedule_kind").notNull(),

    // Schedule configuration (JSON or cron expression)
    scheduleConfig: text("schedule_config").notNull(),

    // Payload: JSON action descriptor
    payload: text("payload").notNull(),

    // Optional FK to PARA project (weak reference - no constraint)
    projectId: text("project_id"),

    // Optional FK to PARA area (weak reference - no constraint)
    areaId: text("area_id"),

    // Whether the job is enabled (integer boolean: 0 = false, 1 = true)
    enabled: integer("enabled").notNull().default(1),

    // Whether to delete the job after a single successful run
    deleteAfterRun: integer("delete_after_run").notNull().default(0),

    // Next scheduled run (ISO datetime)
    nextRunAt: text("next_run_at"),

    // Last run timestamp (ISO datetime)
    lastRunAt: text("last_run_at"),

    // Last run status: ok, error, skipped, timeout
    lastStatus: text("last_status"),

    // Last error message (if any)
    lastError: text("last_error"),

    // Last run duration in milliseconds
    lastDurationMs: integer("last_duration_ms"),

    // Consecutive error count
    consecutiveErrors: integer("consecutive_errors").default(0),

    // Timestamp (ms) when a run is currently in progress (lock)
    runningAtMs: integer("running_at_ms"),

    // Permission mode: restricted, preapproved
    permissionMode: text("permission_mode").notNull().default("restricted"),

    // JSON array of approved tool names
    approvedTools: text("approved_tools").notNull().default("[]"),

    // Maximum budget per run in USD (text for precision)
    maxBudgetUsd: text("max_budget_usd"),

    // Max consecutive errors before auto-disable
    maxConsecutiveErrors: integer("max_consecutive_errors").default(10),

    // Timeout for a single run in seconds
    timeoutSeconds: integer("timeout_seconds").default(600),

    // Who created this job: user, agent
    createdBy: text("created_by").notNull().default("user"),

    // Timestamps (ISO format)
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),

    // --- Hybrid execution columns (migration 0023) ---

    // Execution mode: 'agent' (full Claude loop) or 'recipe' (focused COMPOSIO_EXECUTE_RECIPE call)
    executionMode: text("execution_mode").notNull().default("agent"),

    // Composio recipe slug (for execution_mode: 'recipe')
    recipeSlug: text("recipe_slug"),

    // JSON inputs to pass to the recipe at execution time
    recipeInputs: text("recipe_inputs").default("{}"),

    // --- Trigger columns (Automations System, migration 0019) ---

    // Composio trigger type slug (e.g. 'GMAIL_NEW_EMAIL')
    triggerSlug: text("trigger_slug"),

    // Active trigger instance ID from Composio
    triggerId: text("trigger_id"),

    // JSON trigger configuration (Composio trigger params)
    triggerConfig: text("trigger_config").default("{}"),

    // Current trigger status: active, paused, error, etc.
    triggerStatus: text("trigger_status"),

    // Minimum milliseconds between trigger firings (debounce)
    triggerCooldownMs: integer("trigger_cooldown_ms").default(60000),

    // --- Service display column (migration 0025) ---

    // Display-only: JSON array of service slugs (e.g., ["gmail", "googlesheets"])
    // Used for dashboard icons. Not used for permissions.
    services: text("services").default("[]"),
  },
  (table) => [
    index("idx_cron_jobs_enabled").on(table.enabled),
    index("idx_cron_jobs_next_run").on(table.nextRunAt),
    index("idx_cron_jobs_project").on(table.projectId),
    index("idx_cron_jobs_area").on(table.areaId),
    index("idx_cron_jobs_trigger_id").on(table.triggerId),
    index("idx_cron_jobs_trigger_slug").on(table.triggerSlug),
  ],
);

// Type inference exports
export type CronJob = typeof cronJobs.$inferSelect;
export type NewCronJob = typeof cronJobs.$inferInsert;

// =============================================================================
// Cron Runs Table (13 columns)
// =============================================================================

/**
 * Cron runs table - stores execution history for each job run
 *
 * Runs track:
 * - Timing: started, completed, duration
 * - Status: success/failure/running/skipped
 * - SDK session: session ID, tokens, cost
 * - Summary: human-readable result
 */
export const cronRuns = sqliteTable(
  "cron_runs",
  {
    // Primary key with prefix format: crun_xxx
    id: text("id").primaryKey(),

    // FK to cron_jobs
    jobId: text("job_id").notNull(),

    // Run start timestamp (ISO datetime)
    startedAt: text("started_at").notNull(),

    // Run completion timestamp (ISO datetime, null if still running)
    completedAt: text("completed_at"),

    // Run status
    status: text("status").notNull(),

    // Error message (if any)
    error: text("error"),

    // Run duration in milliseconds
    durationMs: integer("duration_ms"),

    // SDK session ID used for this run
    sdkSessionId: text("sdk_session_id"),

    // Token usage
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),

    // Cost in USD (text for precision)
    costUsd: text("cost_usd"),

    // Human-readable summary of what happened
    summary: text("summary"),

    // IMPL-4: Path to per-run JSONL artifact capturing the stream of tool /
    // text / thinking events emitted during execution. Used by Run History UI
    // to replay completed runs. Nullable — older rows pre-IMPL-4 have no file,
    // and the file is written best-effort (empty runs may leave this null).
    eventsJsonlPath: text("events_jsonl_path"),

    // Timestamp (ISO format)
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_cron_runs_job").on(table.jobId),
    index("idx_cron_runs_status").on(table.status),
    index("idx_cron_runs_started").on(table.startedAt),
  ],
);

// Type inference exports
export type CronRun = typeof cronRuns.$inferSelect;
export type NewCronRun = typeof cronRuns.$inferInsert;
