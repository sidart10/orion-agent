/**
 * Cron Jobs IPC Module
 *
 * IPC wrappers for cron job CRUD and run history queries.
 * All field names use camelCase to match Rust serde(rename_all = "camelCase").
 *
 * @see tests/unit/lib/ipc/cron-ipc.spec.ts
 */

import { invoke } from "@tauri-apps/api/core";

// =============================================================================
// Type Definitions
// =============================================================================

/** Schedule types for cron jobs */
export type ScheduleKind = "at" | "every" | "cron" | "trigger";

/** Permission modes for cron job execution */
export type PermissionMode = "restricted" | "preapproved";

/** Job status values */
export type JobStatus = "ok" | "error" | "skipped" | "timeout";

/** Run status values */
export type RunStatus = "running" | "ok" | "error" | "skipped" | "timeout";

/** A cron job record as returned from the Rust backend. */
export interface CronJobRecord {
  id: string;
  name: string;
  description: string | null;
  scheduleKind: ScheduleKind;
  scheduleConfig: string; // JSON
  payload: string; // JSON
  projectId: string | null;
  areaId: string | null;
  enabled: boolean;
  deleteAfterRun: boolean;
  nextRunAt: string | null; // ISO datetime
  lastRunAt: string | null; // ISO datetime
  lastStatus: JobStatus | null;
  lastError: string | null;
  lastDurationMs: number | null;
  consecutiveErrors: number;
  runningAtMs: number | null;
  permissionMode: PermissionMode;
  approvedTools: string; // JSON array
  maxBudgetUsd: string | null;
  maxConsecutiveErrors: number;
  timeoutSeconds: number;
  createdBy: "user" | "agent";
  createdAt: string;
  updatedAt: string;
  // Hybrid execution fields
  executionMode: "agent" | "recipe";
  recipeSlug: string | null;
  recipeInputs: string; // JSON, default '{}'
  // Trigger fields (Automations System)
  triggerSlug: string | null;
  triggerId: string | null;
  triggerConfig: string; // JSON, default '{}'
  triggerStatus: string | null;
  triggerCooldownMs: number;
  // Service display (Migration 0025)
  services: string; // JSON array, default '[]'
}

/** A single execution record for a cron job. */
export interface CronRunRecord {
  id: string;
  jobId: string;
  startedAt: string;
  completedAt: string | null;
  status: RunStatus;
  error: string | null;
  durationMs: number | null;
  sdkSessionId: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: string | null;
  summary: string | null;
  /** IMPL-4: Absolute path to per-run JSONL event artifact (Pi runs only). */
  eventsJsonlPath: string | null;
  createdAt: string;
}

/** Input payload for creating a new cron job. */
export interface AddCronJobInput {
  name: string;
  description?: string;
  scheduleKind: ScheduleKind;
  scheduleConfig: string; // JSON
  payload: string; // JSON
  projectId?: string;
  areaId?: string;
  enabled?: boolean;
  deleteAfterRun?: boolean;
  permissionMode?: PermissionMode;
  approvedTools?: string;
  maxBudgetUsd?: string;
  maxConsecutiveErrors?: number;
  timeoutSeconds?: number;
  // Trigger fields (Automations System)
  triggerSlug?: string;
  triggerConfig?: string;
  triggerCooldownMs?: number;
  // Service display (Migration 0025)
  services?: string;
}

/** Partial update payload for an existing cron job. */
export interface UpdateCronJobInput {
  name?: string;
  description?: string;
  scheduleKind?: ScheduleKind;
  scheduleConfig?: string;
  payload?: string;
  projectId?: string;
  areaId?: string;
  enabled?: boolean;
  deleteAfterRun?: boolean;
  nextRunAt?: string;
  permissionMode?: PermissionMode;
  approvedTools?: string;
  maxBudgetUsd?: string;
  maxConsecutiveErrors?: number;
  timeoutSeconds?: number;
  // Trigger fields (Automations System)
  triggerSlug?: string;
  triggerConfig?: string;
  triggerCooldownMs?: number;
  // Service display (Migration 0025)
  services?: string;
}

/** Filter for listing cron jobs */
export interface ListCronJobsFilter {
  enabled?: boolean;
  projectId?: string;
  areaId?: string;
}

// =============================================================================
// IPC Wrappers
// =============================================================================

/** List cron jobs with optional filter. */
export async function listCronJobs(
  filter?: ListCronJobsFilter,
): Promise<CronJobRecord[]> {
  return invoke("cron_list_jobs", { filter: filter ?? {} });
}

/** Get a single cron job by ID. */
export async function getCronJob(jobId: string): Promise<CronJobRecord> {
  return invoke("cron_get_job", { jobId });
}

/** Create a new cron job. Returns the created record. */
export async function addCronJob(job: AddCronJobInput): Promise<CronJobRecord> {
  return invoke("cron_add_job", { job });
}

/** Update an existing cron job with a partial patch. Returns the updated record. */
export async function updateCronJob(
  jobId: string,
  patch: UpdateCronJobInput,
): Promise<CronJobRecord> {
  return invoke("cron_update_job", { jobId, patch });
}

/** Remove a cron job by ID. */
export async function removeCronJob(jobId: string): Promise<void> {
  return invoke("cron_remove_job", { jobId });
}

/** List execution runs for a given cron job. */
export async function listCronRuns(
  jobId: string,
  opts?: { limit?: number; offset?: number },
): Promise<CronRunRecord[]> {
  return invoke("cron_list_runs", { jobId, ...opts });
}

/**
 * IMPL-4: Load the persisted event timeline for a completed cron run.
 *
 * Returns the events as raw JSON values (same shape the sidecar emitted — tool
 * events, text/thinking deltas, etc). Returns an empty array when the run has
 * no events (Claude-path run, pre-IMPL-4 row, or pruned JSONL file). Throws
 * when run_id doesn't exist in cron_runs.
 *
 * Used by CronRunHistory for replay when a run is already terminal. Live runs
 * subscribe to `cronRunEvent` IPC via cronRunEventsStore instead.
 */
export async function getCronRunEvents(runId: string): Promise<unknown[]> {
  return invoke("get_cron_run_events", { runId });
}

/** Trigger immediate execution of a cron job. */
export async function runCronJobNow(jobId: string): Promise<void> {
  await invoke("cron_run_now", { jobId });
}

/** Cancel a running cron job. */
export async function cancelCronRun(jobId: string): Promise<void> {
  await invoke("cron_cancel_run", { jobId });
}

/** Clean up stale runs (running > 15min). Returns count of cleaned runs. */
export async function cleanupStaleRuns(): Promise<number> {
  return invoke("cron_cleanup_stale_runs");
}
