/**
 * task-comments IPC tests (IMPL-003).
 *
 * Verifies the TS wrappers in src/lib/ipc/taskComments.ts:
 *   1. Call the correct Tauri command with camelCase arg shape.
 *   2. Pass through the Rust return value unchanged.
 *   3. Propagate errors as thrown Errors.
 *   4. Event subscription uses the camelCase channel name.
 *   5. Flat-comments-v1: TS types do NOT accept a `parentId` field
 *      on CreateTaskCommentInput (compile-time invariant).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(),
}));

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import {
  listTaskComments,
  createTaskComment,
  subscribeCommentEvents,
  TASK_COMMENT_EVENT_NAMES,
  type TaskComment,
  type TaskCommentCreatedEvent,
  type CreateTaskCommentInput,
} from "@/lib/ipc/taskComments";

const sampleComment: TaskComment = {
  id: "cmt_1",
  taskId: "task_t1",
  authorType: "user",
  authorId: "alice",
  bodyMd: "hello @planner",
  kind: "comment",
  taskRunId: null,
  parentId: null,
  createdAt: "2026-04-22T00:00:00Z",
};

beforeEach(() => {
  vi.mocked(invoke).mockReset();
  vi.mocked(listen).mockReset();
});

describe("listTaskComments", () => {
  it("invokes 'list_task_comments' with camelCase taskId", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([sampleComment]);
    const out = await listTaskComments("task_t1");
    expect(invoke).toHaveBeenCalledWith("list_task_comments", {
      taskId: "task_t1",
    });
    expect(out).toEqual([sampleComment]);
  });

  it("throws when Rust returns an error", async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error("db unavailable"));
    await expect(listTaskComments("task_t1")).rejects.toThrow(
      /Failed to list task comments/,
    );
  });
});

describe("createTaskComment", () => {
  it("invokes 'create_task_comment' with camelCase fields and null defaults", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(undefined);
    const input: CreateTaskCommentInput = {
      taskId: "task_t1",
      authorType: "user",
      authorId: "alice",
      bodyMd: "hello",
    };
    await createTaskComment(input);
    expect(invoke).toHaveBeenCalledWith("create_task_comment", {
      taskId: "task_t1",
      authorType: "user",
      authorId: "alice",
      bodyMd: "hello",
      kind: null,
      taskRunId: null,
    });
  });

  it("forwards optional kind + taskRunId when provided", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(undefined);
    await createTaskComment({
      taskId: "task_t1",
      authorType: "system",
      authorId: "system",
      bodyMd: "Run run_x completed",
      kind: "run_summary",
      taskRunId: "run_x",
    });
    expect(invoke).toHaveBeenCalledWith("create_task_comment", {
      taskId: "task_t1",
      authorType: "system",
      authorId: "system",
      bodyMd: "Run run_x completed",
      kind: "run_summary",
      taskRunId: "run_x",
    });
  });

  it("throws when Rust returns an error", async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error("boom"));
    await expect(
      createTaskComment({
        taskId: "task_t1",
        authorType: "user",
        bodyMd: "x",
      }),
    ).rejects.toThrow(/Failed to create task comment/);
  });

  it("flat-comments-v1: CreateTaskCommentInput does not declare parentId", () => {
    // Structural check: the TS type must NOT have a `parentId` key.
    // We use a utility type that produces a compile error if the key exists,
    // catching any regression that adds threading to the API surface.
    // (Sidecar comments.mjs also throws at runtime if parent_id leaks in —
    // see tests/unit/sidecar/tasks/comments.spec.ts.)
    type HasParentId<T> = "parentId" extends keyof T ? true : false;
    const probe: HasParentId<CreateTaskCommentInput> = false;
    expect(probe).toBe(false);
  });
});

describe("subscribeCommentEvents", () => {
  it("registers onCreated against the camelCase channel", async () => {
    const unlistenFn = vi.fn();
    vi.mocked(listen).mockResolvedValueOnce(unlistenFn);

    const onCreated = vi.fn();
    const cleanup = subscribeCommentEvents({ onCreated });

    expect(listen).toHaveBeenCalledWith(
      TASK_COMMENT_EVENT_NAMES.CREATED,
      expect.any(Function),
    );
    expect(TASK_COMMENT_EVENT_NAMES.CREATED).toBe(
      "orion://taskComment/created",
    );

    // Drive the registered callback to confirm it forwards event.payload
    const internalCallback = vi.mocked(listen).mock.calls[0][1];
    const payload: TaskCommentCreatedEvent = {
      commentId: "cmt_1",
      taskId: "task_t1",
      authorType: "user",
      authorId: "alice",
      bodyMd: "hi",
      kind: "comment",
      taskRunId: null,
      createdAt: "2026-04-22T00:00:00Z",
    };
    internalCallback({ event: "x", id: 1, payload } as any);
    expect(onCreated).toHaveBeenCalledWith(payload);

    await cleanup();
    expect(unlistenFn).toHaveBeenCalled();
  });
});
