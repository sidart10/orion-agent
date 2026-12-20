/**
 * useDedupedMessages tests (WFS-multica-backend-port, IMPL-007).
 *
 * Guards the persisted/streaming overlap behavior — composite-key dedup on
 * `${runId}:${seq}`, persisted wins over delta, seq-gap auto-backfill.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { useDedupedMessages } from "@/hooks/useDedupedMessages";

type MsgAppendedHandler = (event: {
  runId: string;
  messages: Array<{
    seq: number;
    type: string;
    tool: string | null;
    inputJson: string | null;
    outputJson: string | null;
    content: string | null;
    isError: boolean | null;
    createdAt: string | null;
  }>;
}) => void;

let capturedHandler: MsgAppendedHandler | null = null;
let listMessagesMock: ReturnType<typeof vi.fn>;

vi.mock("@/lib/ipc/taskRuns", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/ipc/taskRuns")>(
      "@/lib/ipc/taskRuns",
    );
  return {
    ...actual,
    listTaskRunMessages: (...args: unknown[]) =>
      (listMessagesMock as (...a: unknown[]) => unknown)(...args),
    subscribeTaskRunEvents: (handlers: {
      onMessageAppended?: MsgAppendedHandler;
    }) => {
      capturedHandler = handlers.onMessageAppended ?? null;
      return async () => {
        capturedHandler = null;
      };
    },
  };
});

beforeEach(() => {
  capturedHandler = null;
  listMessagesMock = vi.fn().mockResolvedValue([]);
});

afterEach(() => {
  capturedHandler = null;
  vi.clearAllMocks();
});

function makePersisted(
  seq: number,
  extras: Partial<Record<string, unknown>> = {},
) {
  return {
    id: `msg_${seq}`,
    taskRunId: "run_1",
    seq,
    type: "text",
    tool: null,
    inputJson: null,
    outputJson: null,
    content: `message ${seq}`,
    isError: false,
    createdAt: `2026-04-22T00:00:${String(seq).padStart(2, "0")}Z`,
    ...extras,
  };
}

function makeDelta(seq: number, extras: Partial<Record<string, unknown>> = {}) {
  return {
    seq,
    type: "text",
    tool: null,
    inputJson: null,
    outputJson: null,
    content: `delta ${seq}`,
    isError: null,
    createdAt: null,
    ...extras,
  };
}

describe("useDedupedMessages", () => {
  it("returns empty array when runId is null", async () => {
    const { result } = renderHook(() => useDedupedMessages(null));
    expect(result.current.messages).toEqual([]);
    expect(result.current.loading).toBe(false);
  });

  it("hydrates from listTaskRunMessages on mount", async () => {
    listMessagesMock.mockResolvedValue([
      makePersisted(1),
      makePersisted(2),
      makePersisted(3),
    ]);
    const { result } = renderHook(() => useDedupedMessages("run_1"));

    await waitFor(() => {
      expect(result.current.messages).toHaveLength(3);
    });
    expect(result.current.messages.map((m) => m.seq)).toEqual([1, 2, 3]);
    expect(listMessagesMock).toHaveBeenCalledWith("run_1");
  });

  it("dedups overlap between persisted + streaming", async () => {
    listMessagesMock.mockResolvedValue([makePersisted(1), makePersisted(2)]);
    const { result } = renderHook(() => useDedupedMessages("run_1"));
    await waitFor(() => expect(result.current.messages).toHaveLength(2));

    // Stream arrives with seq=2 (overlap) + seq=3 (new)
    act(() => {
      capturedHandler?.({
        runId: "run_1",
        messages: [makeDelta(2, { content: "delta overlap" }), makeDelta(3)],
      });
    });

    expect(result.current.messages).toHaveLength(3);
    // seq=2 keeps the persisted `id` (not null)
    expect(result.current.messages[1].id).toBe("msg_2");
    // seq=3 is streaming-only (id=null)
    expect(result.current.messages[2].id).toBeNull();
    expect(result.current.messages[2].content).toBe("delta 3");
  });

  it("ignores events for a different runId", async () => {
    listMessagesMock.mockResolvedValue([makePersisted(1)]);
    const { result } = renderHook(() => useDedupedMessages("run_1"));
    await waitFor(() => expect(result.current.messages).toHaveLength(1));

    act(() => {
      capturedHandler?.({
        runId: "run_OTHER",
        messages: [makeDelta(2)],
      });
    });
    expect(result.current.messages).toHaveLength(1);
  });

  it("frozen=true skips the subscription (no handler captured)", async () => {
    listMessagesMock.mockResolvedValue([makePersisted(1)]);
    const { result } = renderHook(() =>
      useDedupedMessages("run_1", { frozen: true }),
    );
    await waitFor(() => expect(result.current.messages).toHaveLength(1));
    expect(capturedHandler).toBeNull();
  });

  it("delta with seq gap triggers a refresh to self-heal", async () => {
    listMessagesMock
      .mockResolvedValueOnce([makePersisted(1)])
      .mockResolvedValueOnce([
        makePersisted(1),
        makePersisted(2),
        makePersisted(3),
      ]);

    const { result } = renderHook(() => useDedupedMessages("run_1"));
    await waitFor(() => expect(result.current.messages).toHaveLength(1));
    expect(listMessagesMock).toHaveBeenCalledTimes(1);

    // Jump straight to seq=3 (gap over seq=2)
    act(() => {
      capturedHandler?.({ runId: "run_1", messages: [makeDelta(3)] });
    });

    await waitFor(() => {
      expect(listMessagesMock).toHaveBeenCalledTimes(2);
    });
  });

  it("refresh() re-fetches persisted rows", async () => {
    listMessagesMock
      .mockResolvedValueOnce([makePersisted(1)])
      .mockResolvedValueOnce([makePersisted(1), makePersisted(2)]);

    const { result } = renderHook(() => useDedupedMessages("run_1"));
    await waitFor(() => expect(result.current.messages).toHaveLength(1));

    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.messages).toHaveLength(2);
    expect(listMessagesMock).toHaveBeenCalledTimes(2);
  });

  it("surfaces errors from the persisted fetch", async () => {
    listMessagesMock.mockRejectedValue(new Error("db unavailable"));
    const { result } = renderHook(() => useDedupedMessages("run_1"));
    await waitFor(() => {
      expect(result.current.error?.message).toBe("db unavailable");
    });
  });
});
