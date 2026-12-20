/**
 * Deterministic 2-hop radial layout algorithm (ISS-20260419-019 T1).
 *
 * Pure function — no side effects, no async, no DOM, no randomness.
 * Same input always produces the same output. Drives `<LocalGraph>` at
 * `/memory/near?entityId=…`.
 *
 * ## Layout contract
 *
 * Canvas is a 1200×720 SVG viewBox with the focus entity anchored at
 * (700, 400). Neighbors placed on two concentric rings:
 *   • ring 1 (1-hop)   → radius 170
 *   • ring 2 (2-hop)   → radius 310
 *
 * Angles are encoded by `edgeType` — each type owns a circular sector
 * centered on a cardinal-ish direction (see `SECTOR_ANGLES`). Within a
 * sector, 1-hop nodes are evenly spaced inside the sector span. Each
 * 1-hop's 2-hop children spread across a ±18° wedge behind the parent.
 *
 * SVG y-axis points DOWN, so angles use an SVG-native convention:
 *   • 0°   → right (east / +x)
 *   • 90°  → bottom (+y)
 *   • 180° → left (−x)
 *   • 270° → top (−y)
 *
 * ## Determinism
 *
 * Given identical `hop1Edges` + `hop2EdgesByParent` + `resolvedNodes`
 * input, the output nodes + edges are byte-identical. Sorting uses
 * `(strength DESC, toId ASC)` at every grouping level so the tiebreak
 * never drifts.
 *
 * ## Node sizing (degree)
 *
 * Callers pass the count of incident edges (both directions) per node
 * through `resolvedNodes[id].degree`. The layout maps that to SVG radius:
 *   • focus  → 26
 *   • ring 1 → clamp(12 + min(degree, 8), 14, 20)
 *   • ring 2 →  9 (fixed — scheduled for degree-scaled upgrade with
 *               real `memory_node_degree` data)
 */

import type { MemoryEdgeRow } from "@/lib/ipc/memory";
import type { ParaKind } from "./resolveEntity";

// ----------------------------------------------------------------------------
// Types
// ----------------------------------------------------------------------------

/** A single rendered node with resolved PARA metadata + absolute coordinates. */
export interface LayoutNode {
  id: string;
  name: string;
  paraType: ParaKind;
  x: number;
  y: number;
  ring: 0 | 1 | 2;
  /** Total incident edges (both directions). Drives visual size. */
  degree: number;
  /** Which 1-hop sector the node sits in — only set for ring 1+2. */
  edgeType?: MemoryEdgeRow["edgeType"];
  /** Pixel radius the renderer should use. Precomputed here for test parity. */
  r: number;
}

/** A single drawn edge connecting two layout nodes. */
export interface LayoutEdge {
  fromId: string;
  toId: string;
  hop: 1 | 2;
  edgeType: MemoryEdgeRow["edgeType"];
  /** Edge strength 0..1. Uniform 0.5 today — reserved for a future
   *  strength-weighted stroke. */
  strength: number;
  source: MemoryEdgeRow["source"];
}

/** Complete layout result — everything the renderer needs. */
export interface LayoutResult {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  focus: { x: number; y: number; r: number };
  ring1: { r: number };
  ring2: { r: number };
  viewBox: { width: number; height: number };
}

// ----------------------------------------------------------------------------
// Constants
// ----------------------------------------------------------------------------

export const FOCUS = { x: 700, y: 400, r: 26 } as const;
export const RING1_R = 170;
export const RING2_R = 310;
export const VIEWBOX = { width: 1200, height: 720 } as const;

/** Width (in degrees) of the angular wedge a 2-hop child may occupy
 *  around its 1-hop parent. */
export const HOP2_WEDGE_HALF_DEGREES = 18;

/**
 * Sector assignments per edge type, in SVG angle convention
 * (0° = right, 90° = bottom, 180° = left, 270° = top).
 *
 * - `depends_on` → top sector (the thing this depends on sits "above")
 * - `references` → right sector (outward-facing citations)
 * - `related_to` → bottom half (peers / inferred kin)
 * - `spawned_from` → bottom half, offset from `related_to`
 * - `belongs_to` → left sector (parent / containing entity)
 * - `uses` → top-right, between `depends_on` and `references`
 */
export const SECTOR_ANGLES: Record<
  MemoryEdgeRow["edgeType"],
  { center: number; span: number }
> = {
  depends_on: { center: 270, span: 100 },
  references: { center: 0, span: 60 },
  related_to: { center: 90, span: 50 },
  spawned_from: { center: 110, span: 50 },
  belongs_to: { center: 180, span: 60 },
  uses: { center: 315, span: 40 },
};

// ----------------------------------------------------------------------------
// Helpers
// ----------------------------------------------------------------------------

/** Degrees → radians. */
function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/** Place a point at `(cos(a), sin(a)) * r` offset from focus. */
function placeAtAngle(
  angleDeg: number,
  radius: number,
): { x: number; y: number } {
  const rad = toRad(angleDeg);
  return {
    x: FOCUS.x + radius * Math.cos(rad),
    y: FOCUS.y + radius * Math.sin(rad),
  };
}

/** Deterministic tiebreak sort for edges. */
function sortEdgesByStrengthThenId(edges: MemoryEdgeRow[]): MemoryEdgeRow[] {
  return [...edges].sort((a, b) => {
    if (b.strength !== a.strength) return b.strength - a.strength;
    // 2e: tiebreak on the placed node (`neighborId`), not `toId` — reverse
    // edges share `toId === focus`, so `toId` is not a stable per-node key.
    return a.neighborId.localeCompare(b.neighborId);
  });
}

/** Map raw degree → ring-1 node pixel radius. Clamped 14..20. */
function ring1Radius(degree: number): number {
  const clamped = Math.max(0, Math.min(degree, 8));
  return 12 + clamped * 1;
}

// ----------------------------------------------------------------------------
// Main function
// ----------------------------------------------------------------------------

/**
 * Metadata per entity — resolved name + PARA type + degree (incident edge count).
 */
export interface ResolvedNodeMeta {
  name: string;
  paraType: ParaKind;
  /** Total incident edges (both directions). Caller computes from the
   *  fetched edge set; defaults to 0 if unknown. */
  degree: number;
}

/**
 * Compute a deterministic 2-hop radial layout centered on `focusId`.
 *
 * @param focusId - entity id of the central node
 * @param focusName - display name for focus
 * @param focusParaType - PARA type of focus
 * @param hop1Edges - edges incident to focus, both directions (capped by caller)
 * @param hop2EdgesByParent - map of 1-hop `neighborId` → that node's edges
 * @param resolvedNodes - id → { name, paraType, degree } for all nodes
 */
export function computeLocalGraphLayout(
  focusId: string,
  focusName: string,
  focusParaType: ParaKind,
  hop1Edges: MemoryEdgeRow[],
  hop2EdgesByParent: Map<string, MemoryEdgeRow[]>,
  resolvedNodes: Map<string, ResolvedNodeMeta>,
): LayoutResult {
  const nodes: LayoutNode[] = [];
  const edges: LayoutEdge[] = [];

  // ---- Focus node ----
  const focusMeta = resolvedNodes.get(focusId);
  nodes.push({
    id: focusId,
    name: focusMeta?.name ?? focusName,
    paraType: focusMeta?.paraType ?? focusParaType,
    x: FOCUS.x,
    y: FOCUS.y,
    ring: 0,
    degree: focusMeta?.degree ?? hop1Edges.length,
    r: FOCUS.r,
  });

  // ---- Group 1-hop by edgeType (deterministic ordering) ----
  const sortedHop1 = sortEdgesByStrengthThenId(hop1Edges);

  const byType = new Map<MemoryEdgeRow["edgeType"], MemoryEdgeRow[]>();
  for (const e of sortedHop1) {
    const list = byType.get(e.edgeType) ?? [];
    list.push(e);
    byType.set(e.edgeType, list);
  }

  // Remember the final angle we assigned to each 1-hop node so its 2-hop
  // children can fan around it.
  const parentAngle = new Map<string, number>();

  // ---- Lay out ring 1 — each type group evenly spaced within its sector ----
  // Iterate sectors in a stable order for determinism.
  const sectorOrder: MemoryEdgeRow["edgeType"][] = [
    "depends_on",
    "references",
    "related_to",
    "spawned_from",
    "belongs_to",
    "uses",
  ];

  for (const edgeType of sectorOrder) {
    const list = byType.get(edgeType);
    if (!list || list.length === 0) continue;

    const sector = SECTOR_ANGLES[edgeType];
    const n = list.length;

    for (let i = 0; i < n; i++) {
      const edge = list[i]!;
      // Evenly spaced within sector. For n=1 → exact center.
      //   offset = (i - (n-1)/2) * (span / max(n, 1))
      const slot = n === 1 ? 0 : (i - (n - 1) / 2) * (sector.span / n);
      const angle = sector.center + slot;

      const { x, y } = placeAtAngle(angle, RING1_R);
      // 2e: the placed node is the neighbor opposite the focus (`neighborId`),
      // not `toId` — a reverse edge has `toId === focusId`. The LayoutEdge keeps
      // `fromId: focusId` (focus-centered radial); true direction lives in the
      // raw row if ever needed.
      const meta = resolvedNodes.get(edge.neighborId);
      const degree = meta?.degree ?? 0;

      nodes.push({
        id: edge.neighborId,
        name: meta?.name ?? "Unknown",
        paraType: meta?.paraType ?? "unknown",
        x,
        y,
        ring: 1,
        degree,
        edgeType,
        r: ring1Radius(degree),
      });

      edges.push({
        fromId: focusId,
        toId: edge.neighborId,
        hop: 1,
        edgeType,
        strength: edge.strength,
        source: edge.source,
      });

      parentAngle.set(edge.neighborId, angle);
    }
  }

  // ---- Lay out ring 2 — for each 1-hop, fan children across a wedge ----
  // Walk ring-1 nodes in the order they were appended (already deterministic).
  const ring1Nodes = nodes.filter((n) => n.ring === 1);

  for (const parent of ring1Nodes) {
    const children = hop2EdgesByParent.get(parent.id);
    if (!children || children.length === 0) continue;

    const sortedChildren = sortEdgesByStrengthThenId(children);
    const baseAngle = parentAngle.get(parent.id);
    if (baseAngle === undefined) continue; // defensive — shouldn't happen

    const n = sortedChildren.length;
    for (let i = 0; i < n; i++) {
      const edge = sortedChildren[i]!;
      // Spread across ±HOP2_WEDGE_HALF_DEGREES around the parent angle.
      // For n=1 → exact parent angle. For n>1 → evenly spaced across 2*half.
      const slot =
        n === 1
          ? 0
          : (i - (n - 1) / 2) *
            ((2 * HOP2_WEDGE_HALF_DEGREES) / Math.max(n - 1, 1));
      const angle = baseAngle + slot;

      const { x, y } = placeAtAngle(angle, RING2_R);
      // 2e: place the neighbor (`neighborId`), not `toId` (reverse edges have
      // `toId === parent`). LayoutEdge stays parent-centered.
      const meta = resolvedNodes.get(edge.neighborId);
      const degree = meta?.degree ?? 0;

      nodes.push({
        id: edge.neighborId,
        name: meta?.name ?? "Unknown",
        paraType: meta?.paraType ?? "unknown",
        x,
        y,
        ring: 2,
        degree,
        edgeType: edge.edgeType,
        r: 9,
      });

      edges.push({
        fromId: parent.id,
        toId: edge.neighborId,
        hop: 2,
        edgeType: edge.edgeType,
        strength: edge.strength,
        source: edge.source,
      });
    }
  }

  return {
    nodes,
    edges,
    focus: { ...FOCUS },
    ring1: { r: RING1_R },
    ring2: { r: RING2_R },
    viewBox: { ...VIEWBOX },
  };
}
