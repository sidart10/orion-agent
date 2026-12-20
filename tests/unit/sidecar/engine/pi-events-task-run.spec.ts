/**
 * Pi Events — task_run message accumulator (IMPL-008.5 PHASE 3)
 *
 * translatePiEvent(piEvent, requestId, taskRunId) accumulates text_delta /
 * thinking_delta chunks per requestId and flushes a single appendMessage
 * call on text_end / thinking_end. Mirrors message-processor.mjs (Claude
 * path) per-block persistence granularity. Error events flush pending
 * accumulators then emit an error row. IPC return values are UNCHANGED —
 * UI still receives per-delta streaming. Persistence is orthogonal.
 *
 * Backward compat: when taskRunId is null/undefined, zero appendMessage
 * calls happen.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  mockAppendMessage: vi.fn(),
}));

vi.mock("../../../../src-tauri/sidecar/tasks/message-log.mjs", () => ({
  appendMessage: mocks.mockAppendMessage,
}));

import {
  translatePiEvent as _translatePiEvent,
  clearTaskRunAccumulator,
} from "../../../../src-tauri/sidecar/engine/pi-events.mjs";

// translatePiEvent's JSDoc types piEvent as { type: string } with no index
// signature — extra fields (delta, error) trigger TS excess-property checks
// at every call site. Cast once here; runtime behavior is under test.
const translatePiEvent = _translatePiEvent as unknown as (
  piEvent: any,
  requestId: string,
  taskRunId?: string,
) => any;

describe("translatePiEvent — task_run accumulator (PHASE 3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Ensure no cross-test accumulator state.
    clearTaskRunAccumulator("req_a");
    clearTaskRunAccumulator("req_b");
  });

  describe("backward compat — taskRunId absent", () => {
    it("text_delta with no taskRunId — no appendMessage call", () => {
      translatePiEvent({ type: "text_delta", delta: "hello" }, "req_a");
      expect(mocks.mockAppendMessage).not.toHaveBeenCalled();
    });

    it("text_end with no taskRunId — no appendMessage call", () => {
      translatePiEvent({ type: "text_delta", delta: "hello" }, "req_a");
      translatePiEvent({ type: "text_end" }, "req_a");
      expect(mocks.mockAppendMessage).not.toHaveBeenCalled();
    });

    it("error with no taskRunId — no appendMessage call", () => {
      translatePiEvent({ type: "error", error: { message: "boom" } }, "req_a");
      expect(mocks.mockAppendMessage).not.toHaveBeenCalled();
    });
  });

  describe("IPC return values unchanged", () => {
    it("text_delta still returns IPC text event with isPartial=true", () => {
      const out = translatePiEvent(
        { type: "text_delta", delta: "hi" },
        "req_a",
        "run_xyz",
      );
      expect(out).toMatchObject({
        type: "text",
        content: "hi",
        isPartial: true,
      });
    });

    it("text_end still returns null (no Orion IPC equivalent)", () => {
      const out = translatePiEvent({ type: "text_end" }, "req_a", "run_xyz");
      expect(out).toBeNull();
    });

    it("thinking_delta still returns IPC thinking event with isPartial=true", () => {
      const out = translatePiEvent(
        { type: "thinking_delta", delta: "pondering" },
        "req_a",
        "run_xyz",
      );
      expect(out).toMatchObject({
        type: "thinking",
        content: "pondering",
        isPartial: true,
      });
    });

    it("toolcall_start / toolcall_end still return null", () => {
      expect(
        translatePiEvent({ type: "toolcall_start" }, "req_a", "run_xyz"),
      ).toBeNull();
      expect(
        translatePiEvent({ type: "toolcall_end" }, "req_a", "run_xyz"),
      ).toBeNull();
    });
  });

  describe("text accumulator — single appendMessage per block", () => {
    it("sequence of text_deltas + text_end → one appendMessage with concatenated content", () => {
      translatePiEvent(
        { type: "text_delta", delta: "Hello " },
        "req_a",
        "run_xyz",
      );
      translatePiEvent(
        { type: "text_delta", delta: "world" },
        "req_a",
        "run_xyz",
      );
      translatePiEvent({ type: "text_delta", delta: "!" }, "req_a", "run_xyz");
      expect(mocks.mockAppendMessage).not.toHaveBeenCalled();

      translatePiEvent({ type: "text_end" }, "req_a", "run_xyz");
      expect(mocks.mockAppendMessage).toHaveBeenCalledTimes(1);
      expect(mocks.mockAppendMessage).toHaveBeenCalledWith({
        taskRunId: "run_xyz",
        type: "text",
        content: "Hello world!",
      });
    });

    it("text_end without prior deltas — no appendMessage (empty buffer)", () => {
      translatePiEvent({ type: "text_end" }, "req_a", "run_xyz");
      expect(mocks.mockAppendMessage).not.toHaveBeenCalled();
    });

    it("two separate blocks in same request — two separate appendMessages", () => {
      translatePiEvent(
        { type: "text_delta", delta: "first" },
        "req_a",
        "run_xyz",
      );
      translatePiEvent({ type: "text_end" }, "req_a", "run_xyz");
      translatePiEvent(
        { type: "text_delta", delta: "second" },
        "req_a",
        "run_xyz",
      );
      translatePiEvent({ type: "text_end" }, "req_a", "run_xyz");

      expect(mocks.mockAppendMessage).toHaveBeenCalledTimes(2);
      expect(mocks.mockAppendMessage.mock.calls[0][0].content).toBe("first");
      expect(mocks.mockAppendMessage.mock.calls[1][0].content).toBe("second");
    });
  });

  describe("thinking accumulator — single appendMessage per block", () => {
    it("sequence of thinking_deltas + thinking_end → one appendMessage", () => {
      translatePiEvent(
        { type: "thinking_delta", delta: "First I " },
        "req_a",
        "run_xyz",
      );
      translatePiEvent(
        { type: "thinking_delta", delta: "consider..." },
        "req_a",
        "run_xyz",
      );
      translatePiEvent({ type: "thinking_end" }, "req_a", "run_xyz");

      expect(mocks.mockAppendMessage).toHaveBeenCalledTimes(1);
      expect(mocks.mockAppendMessage).toHaveBeenCalledWith({
        taskRunId: "run_xyz",
        type: "thinking",
        content: "First I consider...",
      });
    });
  });

  describe("error event", () => {
    it("error event → immediate appendMessage with isError:true", () => {
      translatePiEvent(
        { type: "error", error: { message: "provider boom" } },
        "req_a",
        "run_xyz",
      );
      expect(mocks.mockAppendMessage).toHaveBeenCalledTimes(1);
      expect(mocks.mockAppendMessage).toHaveBeenCalledWith({
        taskRunId: "run_xyz",
        type: "error",
        content: "provider boom",
        isError: true,
      });
    });

    it("error event flushes pending text accumulator before error row", () => {
      translatePiEvent(
        { type: "text_delta", delta: "partial content" },
        "req_a",
        "run_xyz",
      );
      translatePiEvent(
        { type: "error", error: { message: "mid-stream boom" } },
        "req_a",
        "run_xyz",
      );

      expect(mocks.mockAppendMessage).toHaveBeenCalledTimes(2);
      expect(mocks.mockAppendMessage.mock.calls[0][0]).toMatchObject({
        type: "text",
        content: "partial content",
      });
      expect(mocks.mockAppendMessage.mock.calls[1][0]).toMatchObject({
        type: "error",
        content: "mid-stream boom",
        isError: true,
      });
    });
  });

  describe("per-requestId isolation", () => {
    it("interleaved text_deltas across two requests do not cross-contaminate", () => {
      translatePiEvent({ type: "text_delta", delta: "A1 " }, "req_a", "run_A");
      translatePiEvent({ type: "text_delta", delta: "B1 " }, "req_b", "run_B");
      translatePiEvent({ type: "text_delta", delta: "A2" }, "req_a", "run_A");
      translatePiEvent({ type: "text_delta", delta: "B2" }, "req_b", "run_B");
      translatePiEvent({ type: "text_end" }, "req_a", "run_A");
      translatePiEvent({ type: "text_end" }, "req_b", "run_B");

      expect(mocks.mockAppendMessage).toHaveBeenCalledTimes(2);
      const calls = mocks.mockAppendMessage.mock.calls.map((c) => c[0]);
      const runA = calls.find((c) => c.taskRunId === "run_A");
      const runB = calls.find((c) => c.taskRunId === "run_B");
      expect(runA?.content).toBe("A1 A2");
      expect(runB?.content).toBe("B1 B2");
    });
  });

  describe("clearTaskRunAccumulator", () => {
    it("clears pending buffer — subsequent text_end fires no appendMessage", () => {
      translatePiEvent(
        { type: "text_delta", delta: "dropped" },
        "req_a",
        "run_xyz",
      );
      clearTaskRunAccumulator("req_a");
      translatePiEvent({ type: "text_end" }, "req_a", "run_xyz");
      expect(mocks.mockAppendMessage).not.toHaveBeenCalled();
    });

    it("idempotent — clearing a non-existent key is a no-op", () => {
      expect(() => clearTaskRunAccumulator("req_unknown")).not.toThrow();
    });
  });
});
