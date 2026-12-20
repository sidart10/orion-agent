/**
 * computeLocalGraphLayout tests (ISS-20260419-019 T1).
 *
 * Verifies the deterministic 2-hop radial layout math:
 *   • focus anchored at (700, 400)
 *   • ring 1 at radius 170, ring 2 at radius 310
 *   • sector placement per edgeType
 *   • 2-hop angular locality (±18° of parent)
 *   • byte-identical output for identical input (determinism)
 */

import { describe, it, expect } from "vitest";

import {
  FOCUS,
  HOP2_WEDGE_HALF_DEGREES,
  RING1_R,
  RING2_R,
  SECTOR_ANGLES,
  computeLocalGraphLayout,
  type ResolvedNodeMeta,
} from "@/lib/memory/localGraph";
import type { MemoryEdgeRow, MemoryEdgeType } from "@/lib/ipc/memory";

// ----------------------------------------------------------------------------
// Helpers
// ----------------------------------------------------------------------------

function edge(
  fromId: string,
  toId: string,
  edgeType: MemoryEdgeType,
  strength = 0.5,
  updatedAt = "2026-04-15T00:00:00Z",
): MemoryEdgeRow {
  return {
    fromId,
    toId,
    edgeType,
    strength,
    source: "inferred",
    conversationId: null,
    createdAt: "2026-04-01T00:00:00Z",
    updatedAt,
    // 2e: these are forward mocks (focus is `fromId`), so the neighbor the
    // layout places is `toId`. Reverse-edge layout is covered separately.
    neighborId: toId,
  };
}

function meta(
  name: string,
  paraType: ResolvedNodeMeta["paraType"] = "resource",
  degree = 0,
): ResolvedNodeMeta {
  return { name, paraType, degree };
}

function distFromFocus(x: number, y: number): number {
  return Math.sqrt((x - FOCUS.x) ** 2 + (y - FOCUS.y) ** 2);
}

/** Angle (degrees, SVG convention) from focus to (x, y). */
function angleFromFocus(x: number, y: number): number {
  const a = (Math.atan2(y - FOCUS.y, x - FOCUS.x) * 180) / Math.PI;
  return (a + 360) % 360;
}

/** Normalize two angles and return shortest signed delta. */
function angleDiff(a: number, b: number): number {
  let d = (a - b) % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d;
}

// ----------------------------------------------------------------------------
// Tests
// ----------------------------------------------------------------------------

describe("computeLocalGraphLayout (ISS-20260419-019 T1)", () => {
  it("returns focus-only layout when there are no edges", () => {
    const result = computeLocalGraphLayout(
      "project:focus",
      "Focus",
      "project",
      [],
      new Map(),
      new Map([["project:focus", meta("Focus", "project", 0)]]),
    );

    expect(result.nodes).toHaveLength(1);
    expect(result.edges).toHaveLength(0);
    expect(result.nodes[0]).toMatchObject({
      id: "project:focus",
      x: FOCUS.x,
      y: FOCUS.y,
      ring: 0,
      r: FOCUS.r,
    });
    expect(result.viewBox).toEqual({ width: 1200, height: 720 });
  });

  it("handles 1-hop only (3 edges) with empty hop2 map", () => {
    const hop1 = [
      edge("project:focus", "project:pi", "depends_on", 0.8),
      edge("project:focus", "area:brand", "depends_on", 0.6),
      edge("project:focus", "area:motion", "depends_on", 0.4),
    ];
    const resolved = new Map<string, ResolvedNodeMeta>([
      ["project:focus", meta("Focus", "project")],
      ["project:pi", meta("Pi Subagent", "project")],
      ["area:brand", meta("BrandOps", "area")],
      ["area:motion", meta("Motion Tokens", "area")],
    ]);

    const result = computeLocalGraphLayout(
      "project:focus",
      "Focus",
      "project",
      hop1,
      new Map(),
      resolved,
    );

    expect(result.nodes).toHaveLength(4); // focus + 3 ring-1
    expect(result.edges).toHaveLength(3);
    const ring1 = result.nodes.filter((n) => n.ring === 1);
    expect(ring1).toHaveLength(3);
    for (const n of ring1) {
      expect(distFromFocus(n.x, n.y)).toBeCloseTo(RING1_R, 1);
    }
  });

  it("produces 29 nodes / 28 edges for the mockup fixture (8 hop1 + 20 hop2)", () => {
    // 8 ring-1 edges across 5 edge types (matches the v3 mockup).
    const hop1: MemoryEdgeRow[] = [
      edge("focus", "project:n1", "depends_on", 0.9),
      edge("focus", "area:n2", "depends_on", 0.8),
      edge("focus", "area:n3", "depends_on", 0.7),
      edge("focus", "resource:n4", "references", 0.85),
      edge("focus", "resource:n5", "references", 0.75),
      edge("focus", "resource:n6", "related_to", 0.5),
      edge("focus", "area:n7", "spawned_from", 0.5),
      edge("focus", "area:n8", "belongs_to", 0.9),
    ];

    // 20 ring-2 edges distributed across the 8 parents.
    const hop2ByParent = new Map<string, MemoryEdgeRow[]>([
      [
        "project:n1",
        [
          edge("project:n1", "project:c1a", "related_to"),
          edge("project:n1", "resource:c1b", "related_to"),
          edge("project:n1", "resource:c1c", "related_to"),
        ],
      ],
      [
        "area:n2",
        [
          edge("area:n2", "project:c2a", "related_to"),
          edge("area:n2", "resource:c2b", "related_to"),
        ],
      ],
      [
        "area:n3",
        [
          edge("area:n3", "project:c3a", "related_to"),
          edge("area:n3", "resource:c3b", "related_to"),
        ],
      ],
      [
        "resource:n4",
        [
          edge("resource:n4", "resource:c4a", "related_to"),
          edge("resource:n4", "archive:c4b", "related_to"),
        ],
      ],
      [
        "resource:n5",
        [
          edge("resource:n5", "resource:c5a", "related_to"),
          edge("resource:n5", "resource:c5b", "related_to"),
        ],
      ],
      [
        "resource:n6",
        [
          edge("resource:n6", "resource:c6a", "related_to"),
          edge("resource:n6", "resource:c6b", "related_to"),
          edge("resource:n6", "project:c6c", "related_to"),
        ],
      ],
      [
        "area:n7",
        [
          edge("area:n7", "area:c7a", "related_to"),
          edge("area:n7", "archive:c7b", "related_to"),
        ],
      ],
      [
        "area:n8",
        [
          edge("area:n8", "project:c8a", "related_to"),
          edge("area:n8", "project:c8b", "related_to"),
          edge("area:n8", "project:c8c", "related_to"),
          edge("area:n8", "project:c8d", "related_to"),
        ],
      ],
    ]);

    const ids = [
      "focus",
      ...hop1.map((e) => e.toId),
      ...Array.from(hop2ByParent.values())
        .flat()
        .map((e) => e.toId),
    ];
    const resolved = new Map(ids.map((id) => [id, meta(id, "resource")]));

    const result = computeLocalGraphLayout(
      "focus",
      "Focus",
      "project",
      hop1,
      hop2ByParent,
      resolved,
    );

    expect(result.nodes).toHaveLength(1 + 8 + 20);
    expect(result.edges).toHaveLength(8 + 20);
    expect(result.edges.filter((e) => e.hop === 1)).toHaveLength(8);
    expect(result.edges.filter((e) => e.hop === 2)).toHaveLength(20);
  });

  it("is deterministic — identical input produces identical output", () => {
    const hop1 = [
      edge("focus", "project:alpha", "depends_on", 0.5),
      edge("focus", "area:beta", "belongs_to", 0.5),
      edge("focus", "resource:gamma", "references", 0.5),
    ];
    const resolved = new Map<string, ResolvedNodeMeta>([
      ["focus", meta("F", "project")],
      ["project:alpha", meta("A", "project")],
      ["area:beta", meta("B", "area")],
      ["resource:gamma", meta("G", "resource")],
    ]);

    const a = computeLocalGraphLayout(
      "focus",
      "F",
      "project",
      hop1,
      new Map(),
      resolved,
    );
    const b = computeLocalGraphLayout(
      "focus",
      "F",
      "project",
      hop1,
      new Map(),
      resolved,
    );

    expect(JSON.stringify(a)).toEqual(JSON.stringify(b));
  });

  it("places depends_on nodes in the top half (y < focus.y)", () => {
    const hop1 = [edge("focus", "project:top", "depends_on")];
    const resolved = new Map<string, ResolvedNodeMeta>([
      ["focus", meta("F", "project")],
      ["project:top", meta("T", "project")],
    ]);
    const result = computeLocalGraphLayout(
      "focus",
      "F",
      "project",
      hop1,
      new Map(),
      resolved,
    );
    const ring1 = result.nodes.find((n) => n.ring === 1)!;
    expect(ring1.y).toBeLessThan(FOCUS.y);
  });

  it("places belongs_to nodes in the left half (x < focus.x)", () => {
    const hop1 = [edge("focus", "area:parent", "belongs_to")];
    const resolved = new Map<string, ResolvedNodeMeta>([
      ["focus", meta("F", "project")],
      ["area:parent", meta("P", "area")],
    ]);
    const result = computeLocalGraphLayout(
      "focus",
      "F",
      "project",
      hop1,
      new Map(),
      resolved,
    );
    const ring1 = result.nodes.find((n) => n.ring === 1)!;
    expect(ring1.x).toBeLessThan(FOCUS.x);
  });

  it("places references nodes in the right half (x > focus.x)", () => {
    const hop1 = [edge("focus", "resource:ref", "references")];
    const resolved = new Map<string, ResolvedNodeMeta>([
      ["focus", meta("F", "project")],
      ["resource:ref", meta("R", "resource")],
    ]);
    const result = computeLocalGraphLayout(
      "focus",
      "F",
      "project",
      hop1,
      new Map(),
      resolved,
    );
    const ring1 = result.nodes.find((n) => n.ring === 1)!;
    expect(ring1.x).toBeGreaterThan(FOCUS.x);
  });

  it("keeps ring-1 nodes at distance RING1_R from focus (±1px)", () => {
    const hop1 = [
      edge("focus", "a", "depends_on"),
      edge("focus", "b", "references"),
      edge("focus", "c", "related_to"),
      edge("focus", "d", "belongs_to"),
    ];
    const resolved = new Map<string, ResolvedNodeMeta>(
      ["focus", "a", "b", "c", "d"].map((id) => [id, meta(id, "resource")]),
    );
    const result = computeLocalGraphLayout(
      "focus",
      "F",
      "project",
      hop1,
      new Map(),
      resolved,
    );
    for (const n of result.nodes.filter((x) => x.ring === 1)) {
      expect(distFromFocus(n.x, n.y)).toBeCloseTo(RING1_R, 1);
    }
  });

  it("keeps ring-2 nodes at distance RING2_R from focus (±1px)", () => {
    const hop1 = [edge("focus", "parent", "depends_on")];
    const hop2 = new Map<string, MemoryEdgeRow[]>([
      [
        "parent",
        [
          edge("parent", "child1", "related_to"),
          edge("parent", "child2", "related_to"),
          edge("parent", "child3", "related_to"),
        ],
      ],
    ]);
    const resolved = new Map<string, ResolvedNodeMeta>(
      ["focus", "parent", "child1", "child2", "child3"].map((id) => [
        id,
        meta(id),
      ]),
    );
    const result = computeLocalGraphLayout(
      "focus",
      "F",
      "project",
      hop1,
      hop2,
      resolved,
    );
    for (const n of result.nodes.filter((x) => x.ring === 2)) {
      expect(distFromFocus(n.x, n.y)).toBeCloseTo(RING2_R, 1);
    }
  });

  it("keeps 2-hop children within ±HOP2_WEDGE_HALF_DEGREES of their parent angle", () => {
    // Single 1-hop parent in `references` sector → clean angle.
    const hop1 = [edge("focus", "parent", "references")];
    const hop2 = new Map<string, MemoryEdgeRow[]>([
      [
        "parent",
        [
          edge("parent", "a", "related_to"),
          edge("parent", "b", "related_to"),
          edge("parent", "c", "related_to"),
          edge("parent", "d", "related_to"),
        ],
      ],
    ]);
    const ids = ["focus", "parent", "a", "b", "c", "d"];
    const resolved = new Map(ids.map((id) => [id, meta(id)]));

    const result = computeLocalGraphLayout(
      "focus",
      "F",
      "project",
      hop1,
      hop2,
      resolved,
    );
    const parent = result.nodes.find((n) => n.id === "parent")!;
    const parentAngle = angleFromFocus(parent.x, parent.y);

    for (const n of result.nodes.filter((x) => x.ring === 2)) {
      const a = angleFromFocus(n.x, n.y);
      const diff = Math.abs(angleDiff(a, parentAngle));
      expect(diff).toBeLessThanOrEqual(HOP2_WEDGE_HALF_DEGREES + 0.5);
    }
  });

  it("ring-1 nodes land inside their edgeType's sector span", () => {
    // One node per sector — each should land on its center angle exactly.
    const hop1 = [
      edge("focus", "depnode", "depends_on"),
      edge("focus", "refnode", "references"),
      edge("focus", "relnode", "related_to"),
      edge("focus", "belnode", "belongs_to"),
    ];
    const ids = ["focus", "depnode", "refnode", "relnode", "belnode"];
    const resolved = new Map(ids.map((id) => [id, meta(id)]));

    const result = computeLocalGraphLayout(
      "focus",
      "F",
      "project",
      hop1,
      new Map(),
      resolved,
    );

    const byId = new Map(result.nodes.map((n) => [n.id, n]));

    for (const edgeType of [
      "depends_on",
      "references",
      "related_to",
      "belongs_to",
    ] as const) {
      const n = byId.get(hop1.find((e) => e.edgeType === edgeType)!.toId)!;
      const sector = SECTOR_ANGLES[edgeType];
      const a = angleFromFocus(n.x, n.y);
      const diff = Math.abs(angleDiff(a, sector.center));
      expect(diff).toBeLessThanOrEqual(sector.span / 2 + 0.5);
    }
  });

  it("node.degree reflects the resolved metadata degree", () => {
    const hop1 = [edge("focus", "hub", "depends_on")];
    const resolved = new Map<string, ResolvedNodeMeta>([
      ["focus", meta("F", "project", 1)],
      ["hub", meta("Hub", "project", 7)],
    ]);
    const result = computeLocalGraphLayout(
      "focus",
      "F",
      "project",
      hop1,
      new Map(),
      resolved,
    );
    const hub = result.nodes.find((n) => n.id === "hub")!;
    expect(hub.degree).toBe(7);
    // Size should grow with degree — ring1Radius(7) = 12 + 7 = 19
    expect(hub.r).toBe(19);
  });

  it("handles unresolved nodes with paraType='unknown'", () => {
    const hop1 = [edge("focus", "mystery:ghost", "depends_on")];
    // Note: `mystery:ghost` is NOT in resolved map.
    const resolved = new Map<string, ResolvedNodeMeta>([
      ["focus", meta("F", "project")],
    ]);
    const result = computeLocalGraphLayout(
      "focus",
      "F",
      "project",
      hop1,
      new Map(),
      resolved,
    );
    const ghost = result.nodes.find((n) => n.id === "mystery:ghost")!;
    expect(ghost.paraType).toBe("unknown");
    expect(ghost.name).toBe("Unknown");
    expect(ghost.degree).toBe(0);
  });
});
