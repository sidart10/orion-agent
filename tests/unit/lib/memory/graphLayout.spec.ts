/**
 * computeGlobalGraphLayout tests (ISS-20260419-018 T2).
 *
 * Verifies the deterministic packed-cluster layout:
 *   • 5 PARA clusters at fixed bounds (Projects TL, Areas TR, Resources C,
 *     Archive BL, Inbox BR)
 *   • Within each cluster, nodes sorted by degree desc; highest-degree at
 *     cluster center; lower-degree spiraled outward
 *   • Identical input → byte-identical output (determinism)
 *   • Empty snapshot does not throw
 *
 * Pure math — no DOM, no tauri, no browser. Safe in vitest node env.
 */

import { describe, it, expect } from "vitest";

import {
  VIEWPORT,
  CLUSTER_REGIONS,
  computeGlobalGraphLayout,
} from "@/lib/memory/graphLayout";
import type { GraphNode, MemoryGraphSnapshot } from "@/lib/memory/graph";

function node(
  entityId: string,
  paraCategory: string | null,
  degree: number,
  name?: string,
): GraphNode {
  return {
    entityId,
    entityName: name ?? entityId,
    entityType: (paraCategory ?? "inbox").toLowerCase().replace(/s$/, ""),
    paraCategory,
    chunkCount: 1,
    degree,
  };
}

function snap(nodes: GraphNode[]): MemoryGraphSnapshot {
  return {
    nodes,
    edges: [],
    truncated: false,
    totalNodes: nodes.length,
    totalEdges: 0,
  };
}

describe("computeGlobalGraphLayout — basic shape", () => {
  it("returns every node with a position", () => {
    const nodes = [
      node("project:a", "Projects", 10),
      node("project:b", "Projects", 5),
      node("area:a", "Areas", 3),
      node("resource:a", "Resources", 1),
      node("archive:a", "Archive", 1),
      node("inbox:a", "Inbox", 1),
    ];
    const result = computeGlobalGraphLayout(snap(nodes));
    expect(result.nodePositions).toHaveLength(nodes.length);
    for (const n of nodes) {
      const pos = result.nodePositions.find((p) => p.entityId === n.entityId);
      expect(pos).toBeDefined();
      expect(pos!.x).toBeGreaterThanOrEqual(0);
      expect(pos!.x).toBeLessThanOrEqual(VIEWPORT.width);
      expect(pos!.y).toBeGreaterThanOrEqual(0);
      expect(pos!.y).toBeLessThanOrEqual(VIEWPORT.height);
    }
  });

  it("produces 5 clusters in the result", () => {
    const nodes = [node("project:a", "Projects", 1)];
    const result = computeGlobalGraphLayout(snap(nodes));
    expect(result.clusters).toHaveLength(5);
    const kinds = result.clusters.map((c) => c.paraCategory).sort();
    expect(kinds).toEqual(
      ["Archive", "Areas", "Inbox", "Projects", "Resources"].sort(),
    );
  });

  it("handles empty snapshot without throwing", () => {
    const result = computeGlobalGraphLayout(snap([]));
    expect(result.nodePositions).toHaveLength(0);
    expect(result.clusters).toHaveLength(5);
  });
});

describe("computeGlobalGraphLayout — cluster regions", () => {
  it("places Projects nodes inside the Projects region bounds", () => {
    const nodes = [
      node("project:a", "Projects", 5),
      node("project:b", "Projects", 3),
      node("project:c", "Projects", 1),
    ];
    const result = computeGlobalGraphLayout(snap(nodes));
    const region = result.clusters.find((c) => c.paraCategory === "Projects")!;
    for (const pos of result.nodePositions) {
      expect(pos.x).toBeGreaterThanOrEqual(region.bounds.x);
      expect(pos.x).toBeLessThanOrEqual(region.bounds.x + region.bounds.width);
      expect(pos.y).toBeGreaterThanOrEqual(region.bounds.y);
      expect(pos.y).toBeLessThanOrEqual(region.bounds.y + region.bounds.height);
    }
  });

  it("routes null paraCategory into the Inbox cluster", () => {
    const nodes = [node("?:weird", null, 1, "weird-thing")];
    const result = computeGlobalGraphLayout(snap(nodes));
    const inboxRegion = result.clusters.find(
      (c) => c.paraCategory === "Inbox",
    )!;
    const pos = result.nodePositions[0];
    expect(pos.x).toBeGreaterThanOrEqual(inboxRegion.bounds.x);
    expect(pos.x).toBeLessThanOrEqual(
      inboxRegion.bounds.x + inboxRegion.bounds.width,
    );
  });

  it("gives each cluster a human-readable label", () => {
    const result = computeGlobalGraphLayout(snap([]));
    for (const c of result.clusters) {
      expect(c.label).toBeTruthy();
      expect(c.label.length).toBeGreaterThan(0);
    }
  });
});

describe("computeGlobalGraphLayout — degree ordering", () => {
  it("places the highest-degree node closest to the cluster center", () => {
    const nodes = [
      node("project:big", "Projects", 50),
      node("project:mid", "Projects", 10),
      node("project:tiny", "Projects", 1),
    ];
    const result = computeGlobalGraphLayout(snap(nodes));
    const region = result.clusters.find((c) => c.paraCategory === "Projects")!;
    const center = {
      x: region.bounds.x + region.bounds.width / 2,
      y: region.bounds.y + region.bounds.height / 2,
    };
    const dist = (pos: { x: number; y: number }) =>
      Math.sqrt((pos.x - center.x) ** 2 + (pos.y - center.y) ** 2);

    const posBig = result.nodePositions.find(
      (p) => p.entityId === "project:big",
    )!;
    const posMid = result.nodePositions.find(
      (p) => p.entityId === "project:mid",
    )!;
    const posTiny = result.nodePositions.find(
      (p) => p.entityId === "project:tiny",
    )!;

    expect(dist(posBig)).toBeLessThanOrEqual(dist(posMid));
    expect(dist(posMid)).toBeLessThanOrEqual(dist(posTiny));
  });
});

describe("computeGlobalGraphLayout — determinism", () => {
  it("produces the same output on repeated calls with same input", () => {
    const nodes = [
      node("project:a", "Projects", 10),
      node("project:b", "Projects", 5),
      node("area:a", "Areas", 3),
      node("resource:a", "Resources", 7),
      node("archive:a", "Archive", 2),
      node("inbox:a", "Inbox", 1),
      node("project:c", "Projects", 8),
    ];
    const r1 = computeGlobalGraphLayout(snap(nodes));
    const r2 = computeGlobalGraphLayout(snap(nodes));
    const r3 = computeGlobalGraphLayout(snap(nodes));
    expect(r2).toEqual(r1);
    expect(r3).toEqual(r1);
  });
});

describe("CLUSTER_REGIONS constant", () => {
  it("defines exactly 5 regions", () => {
    expect(CLUSTER_REGIONS).toHaveLength(5);
  });

  it("has no overlapping bounds between distinct regions", () => {
    // Each region is assigned to a fixed corner/center — by construction
    // they do not overlap. This test is a guard against accidental edits.
    for (let i = 0; i < CLUSTER_REGIONS.length; i++) {
      for (let j = i + 1; j < CLUSTER_REGIONS.length; j++) {
        const a = CLUSTER_REGIONS[i].bounds;
        const b = CLUSTER_REGIONS[j].bounds;
        const overlap =
          a.x < b.x + b.width &&
          a.x + a.width > b.x &&
          a.y < b.y + b.height &&
          a.y + a.height > b.y;
        expect(overlap).toBe(false);
      }
    }
  });
});
