/**
 * Events Bus tests — panic isolation and subscribeAll semantics.
 *
 * IMPL-001, plan §5 Phase 1.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";

import {
  subscribe,
  subscribeAll,
  publish,
  listTopics,
  _reset,
} from "../../../../src-tauri/sidecar/events/bus.mjs";

beforeEach(() => {
  _reset();
});

describe("events/bus", () => {
  it("delivers payloads to every subscriber of a topic", () => {
    const a = vi.fn();
    const b = vi.fn();
    subscribe("taskRunCreated", a);
    subscribe("taskRunCreated", b);

    const count = publish("taskRunCreated", { runId: "run_1" });

    expect(a).toHaveBeenCalledWith({ runId: "run_1" });
    expect(b).toHaveBeenCalledWith({ runId: "run_1" });
    expect(count).toBe(2);
  });

  it("isolates subscriber panics — one throwing handler does NOT stop siblings", () => {
    const a = vi.fn(() => {
      throw new Error("subscriber A blew up");
    });
    const b = vi.fn();
    const c = vi.fn();

    // Silence the console.error noise emitted by the bus so the test run is clean.
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    subscribe("t", a);
    subscribe("t", b);
    subscribe("t", c);
    const count = publish("t", "hi");

    expect(a).toHaveBeenCalled();
    expect(b).toHaveBeenCalledWith("hi");
    expect(c).toHaveBeenCalledWith("hi");
    expect(count).toBe(3);

    spy.mockRestore();
  });

  it("subscribeAll handler receives (topic, payload) tuples", () => {
    const all = vi.fn();
    subscribeAll(all);

    publish("taskRunCreated", { id: "run_1" });
    publish("taskRunMessageAppended", { id: "msg_1" });

    expect(all).toHaveBeenCalledTimes(2);
    expect(all).toHaveBeenNthCalledWith(1, "taskRunCreated", { id: "run_1" });
    expect(all).toHaveBeenNthCalledWith(2, "taskRunMessageAppended", {
      id: "msg_1",
    });
  });

  it("subscribe returns an unsubscribe function", () => {
    const handler = vi.fn();
    const unsub = subscribe("t", handler);
    publish("t", 1);
    expect(handler).toHaveBeenCalledTimes(1);
    unsub();
    publish("t", 2);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("subscribeAll returns an unsubscribe function", () => {
    const handler = vi.fn();
    const unsub = subscribeAll(handler);
    publish("t", 1);
    expect(handler).toHaveBeenCalledTimes(1);
    unsub();
    publish("t", 2);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("listTopics returns topics with at least one subscriber", () => {
    subscribe("taskRunCreated", () => {});
    subscribe("taskRunCompleted", () => {});
    expect(listTopics().sort()).toEqual(["taskRunCompleted", "taskRunCreated"]);
  });

  it("rejects invalid arguments", () => {
    expect(() => subscribe("", () => {})).toThrow(/non-empty/);
    expect(() => subscribe("t", 42)).toThrow(/function/);
    expect(() => subscribeAll(null)).toThrow(/function/);
    expect(() => publish("", {})).toThrow(/non-empty/);
  });
});
