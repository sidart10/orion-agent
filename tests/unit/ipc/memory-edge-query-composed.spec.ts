/**
 * memoryEdgeQueryComposed IPC wrapper tests (ISS-20260419-020 T3).
 *
 * Verifies the wrapper invokes the Tauri command with the exact payload
 * key shape (`{ query: MemoryQuery }`) that the Rust handler expects, and
 * passes the response array through unchanged.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { invoke } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

const { memoryEdgeQueryComposed } = await import("@/lib/ipc/memory");
const { defaultMemoryQuery } = await import("@/lib/memory/MemoryQuery");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("memoryEdgeQueryComposed", () => {
  it("invokes memory_edge_query_composed with the default query payload", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([]);
    await memoryEdgeQueryComposed(defaultMemoryQuery());
    expect(invoke).toHaveBeenCalledWith("memory_edge_query_composed", {
      query: {
        para: [],
        edgeType: [],
        timeWindow: "all",
        source: [],
        minStrength: 0,
      },
    });
  });

  it("passes a fully-populated query through unchanged", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([]);
    await memoryEdgeQueryComposed({
      para: ["projects", "areas"],
      edgeType: ["related_to"],
      timeWindow: "30d",
      source: ["inferred"],
      minStrength: 0.5,
    });
    expect(invoke).toHaveBeenCalledWith("memory_edge_query_composed", {
      query: {
        para: ["projects", "areas"],
        edgeType: ["related_to"],
        timeWindow: "30d",
        source: ["inferred"],
        minStrength: 0.5,
      },
    });
  });

  it("returns the invoke result array without transformation", async () => {
    const fakeRows = [
      {
        fromId: "c1",
        toId: "c2",
        edgeType: "related_to",
        strength: 0.7,
        source: "inferred",
        createdAt: "2026-04-19T12:00:00Z",
        updatedAt: "2026-04-19T12:00:00Z",
        fromEntityType: "project",
        toEntityType: "project",
        fromPathHint: "Projects/p.md",
        toPathHint: "Projects/p.md",
      },
    ];
    vi.mocked(invoke).mockResolvedValueOnce(fakeRows);
    const result = await memoryEdgeQueryComposed(defaultMemoryQuery());
    expect(result).toBe(fakeRows);
  });
});
