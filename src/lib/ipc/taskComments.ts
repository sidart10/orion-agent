/**
 * Task Comments IPC (WFS-multica-backend-port, IMPL-003)
 *
 * Typed wrappers for the comment Tauri commands + subscription helper for
 * the two broadcast events (commentCreated, mentionCreated).
 *
 * Invariants:
 *   • Shapes match Rust serde(rename_all = "camelCase").
 *   • `parentId` is always `null` in v1 — locked decision #5 flat comments.
 *     createTaskComment deliberately does NOT accept a parent id parameter.
 *   • Event names are camelCase; see docs/architecture/sdk-ipc-naming-convention.md.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { logger } from "@/lib/logger";

// =============================================================================
// Types
// =============================================================================

export type TaskCommentAuthorType = "user" | "agent" | "system";
export type TaskCommentKind =
  | "comment"
  | "status_change"
  | "run_summary"
  | "system";

/**
 * One row from `para_task_comments`. Mirrors Rust's `TaskComment` struct.
 *
 * `parentId` is included for API completeness (migration 0046 M2 added the
 * column), but every row created in v1 has `parentId === null`. UI renders
 * comments flat — see locked decision #5.
 */
export interface TaskComment {
  id: string;
  taskId: string;
  authorType: TaskCommentAuthorType;
  authorId: string | null;
  bodyMd: string;
  kind: TaskCommentKind;
  taskRunId: string | null;
  /** Always `null` in v1 (flat comments). Schema-ready for v2 threading. */
  parentId: string | null;
  createdAt: string;
}

/**
 * Payload emitted on the `orion://taskComment/created` broadcast channel.
 * Fields mirror the sidecar `comment:created` bus event.
 */
export interface TaskCommentCreatedEvent {
  commentId: string;
  taskId: string;
  authorType: TaskCommentAuthorType;
  authorId: string | null;
  bodyMd: string;
  kind: TaskCommentKind;
  taskRunId: string | null;
  createdAt: string;
}

// =============================================================================
// Event channel names
// =============================================================================

export const TASK_COMMENT_EVENT_NAMES = {
  CREATED: "orion://taskComment/created",
} as const;

// =============================================================================
// IPC Functions
// =============================================================================

/**
 * List every comment for a task, chronologically (ASC).
 */
export async function listTaskComments(taskId: string): Promise<TaskComment[]> {
  try {
    return await invoke<TaskComment[]>("list_task_comments", { taskId });
  } catch (error) {
    logger.error("[taskComments] Failed to list comments:", taskId, error);
    throw new Error(`Failed to list task comments: ${error}`);
  }
}

/**
 * Input to `createTaskComment`. `parentId` is intentionally absent — locked
 * decision #5 flat-comments-v1 is enforced at every layer.
 */
export interface CreateTaskCommentInput {
  taskId: string;
  authorType: TaskCommentAuthorType;
  authorId?: string | null;
  bodyMd: string;
  kind?: TaskCommentKind;
  taskRunId?: string | null;
}

/**
 * Create a task comment. The Rust command broadcasts a stdin message to
 * every sidecar so the bus subscribers fire (comment:created → mention
 * parser → mention rows → mention:created).
 *
 * Returns void — the actual comment id is observable via the
 * `taskComment:created` event (and via listTaskComments on the task).
 */
export async function createTaskComment(
  input: CreateTaskCommentInput,
): Promise<void> {
  try {
    await invoke("create_task_comment", {
      taskId: input.taskId,
      authorType: input.authorType,
      authorId: input.authorId ?? null,
      bodyMd: input.bodyMd,
      kind: input.kind ?? null,
      taskRunId: input.taskRunId ?? null,
    });
  } catch (error) {
    logger.error("[taskComments] Failed to create comment:", input, error);
    throw new Error(`Failed to create task comment: ${error}`);
  }
}

// =============================================================================
// Event Subscription
// =============================================================================

export interface TaskCommentEventHandlers {
  onCreated?: (event: TaskCommentCreatedEvent) => void;
}

/**
 * Subscribe to the comment broadcast event. Returns a cleanup function.
 */
export function subscribeCommentEvents(
  handlers: TaskCommentEventHandlers,
): () => Promise<void> {
  const pending: Promise<UnlistenFn>[] = [];

  if (handlers.onCreated) {
    const h = handlers.onCreated;
    pending.push(
      listen<TaskCommentCreatedEvent>(
        TASK_COMMENT_EVENT_NAMES.CREATED,
        (event) => {
          try {
            h(event.payload);
          } catch (err) {
            logger.error("[taskComments] onCreated handler threw:", err);
          }
        },
      ),
    );
  }

  return async () => {
    const unlistens = await Promise.all(pending);
    for (const un of unlistens) {
      try {
        un();
      } catch (err) {
        logger.error("[taskComments] unlisten failed:", err);
      }
    }
  };
}
