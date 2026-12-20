/**
 * Task Runs IPC (WFS-multica-backend-port, IMPL-002)
 *
 * Typed wrappers for para_task_runs + task_run_messages Tauri commands,
 * plus a subscription helper that wires the three broadcast events
 * (taskRunCreated, taskRunStatusChanged, taskRunMessageAppended).
 *
 * Invariants:
 *   • Shapes match Rust serde(rename_all = "camelCase").
 *   • Event names are camelCase strings — never snake_case. See
 *     docs/architecture/sdk-ipc-naming-convention.md.
 *   • messageAppended arrives as a BATCHED payload `{runId, messages[]}`
 *     emitted every 50ms Rust-side (pre-mortem #5 mitigation). Singleton
 *     streaming is NOT exposed at this layer — consumers get arrays.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { logger } from "@/lib/logger";

// =============================================================================
// Types
// =============================================================================

/**
 * One row from `para_task_runs`. Mirrors Rust's `TaskRun` struct.
 */
export interface TaskRun {
  id: string;
  taskId: string;
  agentId: string;
  conversationId: string | null;
  sdkSessionId: string | null;
  workDir: string | null;
  status: TaskRunStatus;
  source: TaskRunSource;
  error: string | null;
  resultJson: string | null;
  dispatchedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type TaskRunStatus =
  | "queued"
  | "dispatched"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export type TaskRunSource =
  | "manual"
  | "autopilot"
  | "mention"
  | "webhook"
  | "api";

/**
 * One row from `task_run_messages`. `seq` is the per-run monotonic order;
 * use `sinceSeq` (exclusive) on listTaskRunMessages to paginate.
 *
 * Note: `id` is a string (`msg_<ts>_<rand>`), NOT an integer — the schema
 * uses TEXT PRIMARY KEY for both `para_task_runs.id` and `task_run_messages.id`.
 */
export interface TaskRunMessage {
  id: string;
  taskRunId: string;
  seq: number;
  /** 'tool_use' | 'tool_result' | 'thinking' | 'text' | 'error' */
  type: string;
  tool: string | null;
  inputJson: string | null;
  outputJson: string | null;
  content: string | null;
  isError: boolean;
  createdAt: string;
}

// -----------------------------------------------------------------------------
// Event payloads (broadcast across all windows — scoped to a run, not a conv)
// -----------------------------------------------------------------------------

export interface TaskRunCreatedEvent {
  runId: string;
  taskId: string;
  agentId: string;
  createdAt: string | null;
  source: TaskRunSource | null;
}

export interface TaskRunStatusChangedEvent {
  runId: string;
  status: TaskRunStatus;
  previousStatus: TaskRunStatus | null;
}

/**
 * Delta payload for one buffered message — the fields NOT in the batch
 * envelope. `id` + `taskRunId` are omitted here because the envelope
 * carries `runId` once (Rust batcher does not duplicate metadata).
 */
export interface TaskRunMessageDelta {
  seq: number;
  type: string;
  tool: string | null;
  inputJson: string | null;
  outputJson: string | null;
  content: string | null;
  isError: boolean | null;
  createdAt: string | null;
}

/**
 * Batched payload emitted every 50ms per run_id. Never merges across run_ids.
 */
export interface TaskRunMessageAppendedEvent {
  runId: string;
  messages: TaskRunMessageDelta[];
}

// =============================================================================
// Event channel names (Rust emits on these)
// =============================================================================

export const TASK_RUN_EVENT_NAMES = {
  CREATED: "orion://taskRun/created",
  STATUS_CHANGED: "orion://taskRun/statusChanged",
  MESSAGE_APPENDED: "orion://taskRun/messageAppended",
} as const;

// =============================================================================
// IPC Functions
// =============================================================================

/**
 * List every run for a task, newest first.
 */
export async function listTaskRuns(taskId: string): Promise<TaskRun[]> {
  try {
    return await invoke<TaskRun[]>("list_task_runs", { taskId });
  } catch (error) {
    logger.error("[taskRuns] Failed to list runs:", taskId, error);
    throw new Error(`Failed to list task runs: ${error}`);
  }
}

/**
 * List only non-terminal runs (status IN queued, dispatched, running).
 */
export async function getActiveTaskRuns(taskId: string): Promise<TaskRun[]> {
  try {
    return await invoke<TaskRun[]>("get_active_task_runs", { taskId });
  } catch (error) {
    logger.error("[taskRuns] Failed to get active runs:", taskId, error);
    throw new Error(`Failed to get active task runs: ${error}`);
  }
}

/**
 * Paginate transcript messages for a run. `sinceSeq` is EXCLUSIVE — pass the
 * last seq you've seen to fetch only newer messages, or undefined for full
 * history.
 */
export async function listTaskRunMessages(
  runId: string,
  sinceSeq?: number,
): Promise<TaskRunMessage[]> {
  try {
    return await invoke<TaskRunMessage[]>("list_task_run_messages", {
      runId,
      sinceSeq: sinceSeq ?? null,
    });
  } catch (error) {
    logger.error("[taskRuns] Failed to list messages:", runId, error);
    throw new Error(`Failed to list task run messages: ${error}`);
  }
}

/**
 * Request cancellation of a running task run. Best-effort — the sidecar
 * that owns the run handles the `cancelTaskRun` stdin command, sets
 * status='cancelled', and aborts any in-flight SDK query tied to this run.
 * Broadcast to all sidecars; others ignore.
 */
export async function cancelTaskRun(runId: string): Promise<void> {
  try {
    await invoke("cancel_task_run", { runId });
  } catch (error) {
    logger.error("[taskRuns] Failed to cancel run:", runId, error);
    throw new Error(`Failed to cancel task run: ${error}`);
  }
}

// =============================================================================
// Event Subscription
// =============================================================================

/**
 * Handlers for the three task-run broadcast events. Any subset may be
 * provided — missing keys are simply not subscribed.
 */
export interface TaskRunEventHandlers {
  onCreated?: (event: TaskRunCreatedEvent) => void;
  onStatusChanged?: (event: TaskRunStatusChangedEvent) => void;
  onMessageAppended?: (event: TaskRunMessageAppendedEvent) => void;
}

/**
 * Subscribe to the task-run broadcast events. Returns a single unlisten
 * function that cleans up all registered listeners.
 *
 * Lifetime: caller owns the returned function; store it in the component's
 * useEffect cleanup (or Zustand store dispose path). Re-calling before
 * disposing creates duplicate listeners — cleanup first.
 */
export function subscribeTaskRunEvents(
  handlers: TaskRunEventHandlers,
): () => Promise<void> {
  const pendingUnlistens: Promise<UnlistenFn>[] = [];

  if (handlers.onCreated) {
    const h = handlers.onCreated;
    pendingUnlistens.push(
      listen<TaskRunCreatedEvent>(TASK_RUN_EVENT_NAMES.CREATED, (event) => {
        try {
          h(event.payload);
        } catch (err) {
          logger.error("[taskRuns] onCreated handler threw:", err);
        }
      }),
    );
  }

  if (handlers.onStatusChanged) {
    const h = handlers.onStatusChanged;
    pendingUnlistens.push(
      listen<TaskRunStatusChangedEvent>(
        TASK_RUN_EVENT_NAMES.STATUS_CHANGED,
        (event) => {
          try {
            h(event.payload);
          } catch (err) {
            logger.error("[taskRuns] onStatusChanged handler threw:", err);
          }
        },
      ),
    );
  }

  if (handlers.onMessageAppended) {
    const h = handlers.onMessageAppended;
    pendingUnlistens.push(
      listen<TaskRunMessageAppendedEvent>(
        TASK_RUN_EVENT_NAMES.MESSAGE_APPENDED,
        (event) => {
          try {
            h(event.payload);
          } catch (err) {
            logger.error("[taskRuns] onMessageAppended handler threw:", err);
          }
        },
      ),
    );
  }

  return async () => {
    const unlistens = await Promise.all(pendingUnlistens);
    for (const un of unlistens) {
      try {
        un();
      } catch (err) {
        logger.error("[taskRuns] unlisten failed:", err);
      }
    }
  };
}
