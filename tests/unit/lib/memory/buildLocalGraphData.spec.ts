/**
 * buildLocalGraphData tests (ISS-20260419-019 T2).
 *
 * Verifies the fetch-and-resolve orchestration around the pure
 * `computeLocalGraphLayout` function.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type { MemoryEdgeRow } from "@/lib/ipc/memory";

vi.mock("@/lib/ipc/memory", () => ({
  getOutgoingEdges: vi.fn(),
  memoryNodeDegree: vi.fn(),
}));
vi.mock("@/lib/memory/resolveEntity", () => ({
  resolveEntity: vi.fn(),
}));

import { getOutgoingEdges, memoryNodeDegree } from "@/lib/ipc/memory";
import { resolveEntity } from "@/lib/memory/resolveEntity";
import {
  buildLocalGraphData,
  MAX_HOP1,
  MAX_HOP2_PER_PARENT,
} from "@/lib/memory/buildLocalGraphData";

// Helpers
function edge(toId: string, strength = 0.5): MemoryEdgeRow {
  return {
    fromId: "project:focus",
    toId,
    edgeType: "related_to",
    strength,
    source: "inferred",
    conversationId: null,
    createdAt: "2026-04-01T00:00:00Z",
    updatedAt: "2026-04-15T00:00:00Z",
    // 2e: forward mock edges → the neighbor opposite the focus is `toId`.
    neighborId: toId,
  };
}

function entity(id: string, name: string, paraType: any = "resource") {
  return { id, name, paraType, route: `${paraType}://x` };
}

describe("buildLocalGraphData (ISS-20260419-019 T2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (memoryNodeDegree as any).mockResolvedValue(0);
    (resolveEntity as any).mockImplementation(async (id: string) =>
      entity(id, id, id.split(":")[0]),
    );
  });

  it("returns focus-only layout when focus has no edges", async () => {
    (getOutgoingEdges as any).mockResolvedValue([]);

    const result = await buildLocalGraphData("project:focus");

    expect(result.nodes).toHaveLength(1);
    expect(result.edges).toHaveLength(0);
    expect(result.nodes[0]!.id).toBe("project:focus");
  });

  it("handles failed hop-2 fetches gracefully (parent stays, children drop)", async () => {
    (getOutgoingEdges as any)
      .mockResolvedValueOnce([edge("area:parent", 0.9)]) // focus call
      .mockRejectedValueOnce(new Error("boom")); // hop2 call for parent

    const result = await buildLocalGraphData("project:focus");
    // focus + parent = 2 nodes, 1 edge
    expect(result.nodes).toHaveLength(2);
    expect(result.edges).toHaveLength(1);
  });

  it("respects MAX_HOP1 cap (fetches many, layout keeps top-N)", async () => {
    // 20 hop-1 edges, decreasing strength — top-MAX_HOP1 should win.
    const many = Array.from({ length: 20 }, (_, i) =>
      edge(`project:n${i}`, 1.0 - i * 0.01),
    );
    (getOutgoingEdges as any).mockImplementation(async (id: string) => {
      if (id === "project:focus") return many;
      return [];
    });

    const result = await buildLocalGraphData("project:focus");

    const ring1Nodes = result.nodes.filter((n) => n.ring === 1);
    expect(ring1Nodes).toHaveLength(MAX_HOP1);
  });

  it("caps 2-hop children per parent at MAX_HOP2_PER_PARENT", async () => {
    const hop1 = [edge("area:parent", 0.9)];
    const manyChildren = Array.from({ length: 12 }, (_, i) =>
      edge(`resource:c${i}`, 1.0 - i * 0.01),
    );
    (getOutgoingEdges as any).mockImplementation(async (id: string) => {
      if (id === "project:focus") return hop1;
      if (id === "area:parent") return manyChildren;
      return [];
    });

    const result = await buildLocalGraphData("project:focus");
    const ring2Nodes = result.nodes.filter((n) => n.ring === 2);
    expect(ring2Nodes).toHaveLength(MAX_HOP2_PER_PARENT);
  });

  it("resolves unique node metadata exactly once per id", async () => {
    // Two parents both cite the same resource as a child.
    (getOutgoingEdges as any).mockImplementation(async (id: string) => {
      if (id === "project:focus") {
        return [edge("area:a", 0.9), edge("area:b", 0.8)];
      }
      if (id === "area:a" || id === "area:b") {
        return [edge("resource:shared", 0.6)];
      }
      return [];
    });

    await buildLocalGraphData("project:focus");

    // 4 unique ids (focus + 2 parents + 1 shared child) resolved in the
    // metadata pass. Focus is additionally pre-resolved once for H1 display,
    // so total calls = 5 (focus twice, others once each). Shared child still
    // only triggers 1 call despite being cited by both parents.
    const callIds = (resolveEntity as any).mock.calls.map((c: any[]) => c[0]);
    const sharedChildCalls = callIds.filter(
      (id: string) => id === "resource:shared",
    ).length;
    expect(sharedChildCalls).toBe(1);
    expect(new Set(callIds).size).toBe(4);
  });

  it("degrades unresolved entities to paraType=unknown / name=Unknown", async () => {
    (getOutgoingEdges as any).mockImplementation(async (id: string) => {
      if (id === "project:focus") return [edge("mystery:ghost", 0.9)];
      return [];
    });
    (resolveEntity as any).mockImplementation(async (id: string) => {
      if (id === "mystery:ghost") return null; // unresolved
      return entity(id, id, id.split(":")[0]);
    });

    const result = await buildLocalGraphData("project:focus");
    const ghost = result.nodes.find((n) => n.id === "mystery:ghost");
    expect(ghost?.paraType).toBe("unknown");
    expect(ghost?.name).toBe("Unknown");
  });

  it("propagates memoryNodeDegree values to layout metadata", async () => {
    (getOutgoingEdges as any).mockImplementation(async (id: string) => {
      if (id === "project:focus") return [edge("area:hub", 0.9)];
      return [];
    });
    (memoryNodeDegree as any).mockImplementation(async (id: string) => {
      if (id === "area:hub") return 12;
      return 0;
    });

    const result = await buildLocalGraphData("project:focus");
    const hub = result.nodes.find((n) => n.id === "area:hub");
    expect(hub?.degree).toBe(12);
  });
});
