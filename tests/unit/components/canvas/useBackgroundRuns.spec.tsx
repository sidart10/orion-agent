/**
 * useBackgroundRuns tests — Track C4 (R6a live accumulation + R7 provider join).
 *
 * The rail data source has no `list_all_task_runs` IPC (R6); it accumulates the
 * `taskRun/created` + `taskRun/statusChanged` broadcast events into an ordered
 * BackgroundRun[] and resolves the provenance provider from the cached agent
 * catalog (R7), never blocking render when the agent isn't resolved.
 */

import { renderHook, act, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import type {
  TaskRunCreatedEvent,
  TaskRunStatusChangedEvent,
  TaskRunEventHandlers,
} from "@/lib/ipc/taskRuns";
import type { Agent } from "@/lib/ipc/agents";

// Capture the handlers passed to subscribeTaskRunEvents so the test can emit.
let capturedHandlers: TaskRunEventHandlers | null = null;
const unsubscribe = vi.fn(async () => undefined);

vi.mock("@/lib/ipc/taskRuns", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/ipc/taskRuns")>(
      "@/lib/ipc/taskRuns",
    );
  return {
    ...actual,
    subscribeTaskRunEvents: (handlers: TaskRunEventHandlers) => {
      capturedHandlers = handlers;
      return unsubscribe;
    },
  };
});

// Provide a known agent catalog so provider resolution is deterministic (R7).
const AGENTS: Agent[] = [
  {
    id: "agent_pi-helper",
    name: "Pi Helper",
    slug: "pi-helper",
    description: "",
    avatarEmoji: null,
    sourcePath: "",
    provider: "pi",
    model: "google/gemini-2.5-flash",
    customEnv: null,
    customArgs: null,
    mcpConfig: null,
    maxConcurrentRuns: 1,
    isArchived: false,
    visibility: "both",
    createdAt: "",
    updatedAt: "",
  },
];

vi.mock("@/hooks/useAgents", () => ({
  useAgents: () => ({
    agents: AGENTS,
    isLoading: false,
    error: null,
    refetch: vi.fn(async () => undefined),
  }),
}));

import { useBackgroundRuns } from "@/components/canvas/background-tasks/useBackgroundRuns";

beforeEach(() => {
  capturedHandlers = null;
  unsubscribe.mockClear();
});

function emitCreated(event: TaskRunCreatedEvent) {
  act(() => capturedHandlers?.onCreated?.(event));
}
function emitStatus(event: TaskRunStatusChangedEvent) {
  act(() => capturedHandlers?.onStatusChanged?.(event));
}

describe("useBackgroundRuns (Track C4)", () => {
  it("starts empty and subscribes to the broadcast events", () => {
    const { result } = renderHook(() => useBackgroundRuns());
    expect(result.current.runs).toEqual([]);
    expect(capturedHandlers).not.toBeNull();
  });

  it("R6a: accumulates a created run and resolves its provider (R7)", async () => {
    const { result } = renderHook(() => useBackgroundRuns());
    emitCreated({
      runId: "run-1",
      taskId: "task-1",
      agentId: "agent_pi-helper",
      createdAt: new Date(1000).toISOString(),
      source: "manual",
    });

    await waitFor(() => expect(result.current.runs).toHaveLength(1));
    const run = result.current.runs[0];
    expect(run.id).toBe("run-1");
    expect(run.name).toBe("Pi Helper");
    expect(run.provider).toBe("pi");
    expect(run.status).toBe("queued");
  });

  it("statusChanged updates an existing run (and marks completion time)", async () => {
    const { result } = renderHook(() => useBackgroundRuns());
    emitCreated({
      runId: "run-2",
      taskId: "task-1",
      agentId: "agent_pi-helper",
      createdAt: new Date(1000).toISOString(),
      source: "manual",
    });
    emitStatus({ runId: "run-2", status: "running", previousStatus: "queued" });
    await waitFor(() =>
      expect(result.current.runs[0]?.status).toBe("running"),
    );

    emitStatus({
      runId: "run-2",
      status: "completed",
      previousStatus: "running",
    });
    await waitFor(() =>
      expect(result.current.runs[0]?.status).toBe("completed"),
    );
    expect(result.current.runs[0].completedAt).not.toBeNull();
  });

  it("R7: an unresolved agent falls back to the agentId, never blocks render", async () => {
    const { result } = renderHook(() => useBackgroundRuns());
    emitCreated({
      runId: "run-3",
      taskId: "task-1",
      agentId: "unknown-agent",
      createdAt: new Date(2000).toISOString(),
      source: "autopilot",
    });
    await waitFor(() => expect(result.current.runs).toHaveLength(1));
    expect(result.current.runs[0].provider).toBeNull();
    expect(result.current.runs[0].name).toBe("unknown-agent");
  });

  it("is robust to a statusChanged before created (synthesizes the record)", async () => {
    const { result } = renderHook(() => useBackgroundRuns());
    emitStatus({ runId: "run-4", status: "running", previousStatus: null });
    await waitFor(() => expect(result.current.runs).toHaveLength(1));
    expect(result.current.runs[0].id).toBe("run-4");
    expect(result.current.runs[0].status).toBe("running");
  });

  it("orders runs newest-first by createdAt", async () => {
    const { result } = renderHook(() => useBackgroundRuns());
    emitCreated({
      runId: "old",
      taskId: "t",
      agentId: "agent_pi-helper",
      createdAt: new Date(1000).toISOString(),
      source: "manual",
    });
    emitCreated({
      runId: "new",
      taskId: "t",
      agentId: "agent_pi-helper",
      createdAt: new Date(5000).toISOString(),
      source: "manual",
    });
    await waitFor(() => expect(result.current.runs).toHaveLength(2));
    expect(result.current.runs[0].id).toBe("new");
    expect(result.current.runs[1].id).toBe("old");
  });
});
