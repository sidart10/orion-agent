/**
 * fetchGlobalGraph tests (ISS-20260419-018 T1).
 *
 * Verifies the IPC wrapper shape for `memory_graph_snapshot` — the
 * Tauri command that powers the Explore page's bird's-eye graph view.
 *
 * These are pure-mock tests — we stub `invoke()` so no Rust side runs.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

import { invoke } from "@tauri-apps/api/core";
import {
  fetchGlobalGraph,
  type GraphNode,
  type GraphEdge,
  type MemoryGraphSnapshot,
} from "@/lib/memory/graph";
import { defaultMemoryQuery } from "@/lib/memory/MemoryQuery";

const mockInvoke = vi.mocked(invoke);

function sampleSnapshot(): MemoryGraphSnapshot {
  const nodes: GraphNode[] = [
    {
      entityId: "project:acme",
      entityName: "Acme Q3 Launch",
      entityType: "project",
      paraCategory: "Projects",
      chunkCount: 10,
      degree: 17,
    },
    {
      entityId: "area:client-work",
      entityName: "Client Work",
      entityType: "area",
      paraCategory: "Areas",
      chunkCount: 6,
      degree: 6,
    },
  ];
  const edges: GraphEdge[] = [
    {
      fromId: "project:acme",
      toId: "area:client-work",
      edgeType: "related_to",
      strength: 0.5,
      source: "inferred",
    },
  ];
  return {
    nodes,
    edges,
    truncated: false,
    totalNodes: 2,
    totalEdges: 1,
  };
}

describe("fetchGlobalGraph", () => {
  beforeEach(() => {
    mockInvoke.mockReset();
  });

  it("invokes memory_graph_snapshot with the query payload", async () => {
    mockInvoke.mockResolvedValueOnce(sampleSnapshot());
    const query = defaultMemoryQuery();
    await fetchGlobalGraph(query);
    expect(mockInvoke).toHaveBeenCalledWith("memory_graph_snapshot", {
      query,
      edgeLimit: 200,
    });
  });

  it("accepts a custom edge limit when provided", async () => {
    mockInvoke.mockResolvedValueOnce(sampleSnapshot());
    const query = defaultMemoryQuery();
    await fetchGlobalGraph(query, 50);
    expect(mockInvoke).toHaveBeenCalledWith("memory_graph_snapshot", {
      query,
      edgeLimit: 50,
    });
  });

  it("returns the snapshot shape unchanged", async () => {
    const snap = sampleSnapshot();
    mockInvoke.mockResolvedValueOnce(snap);
    const result = await fetchGlobalGraph(defaultMemoryQuery());
    expect(result).toEqual(snap);
    expect(result.nodes).toHaveLength(2);
    expect(result.edges).toHaveLength(1);
  });

  it("forwards invoke errors unchanged", async () => {
    mockInvoke.mockRejectedValueOnce(new Error("db locked"));
    await expect(fetchGlobalGraph(defaultMemoryQuery())).rejects.toThrow(
      "db locked",
    );
  });
});
