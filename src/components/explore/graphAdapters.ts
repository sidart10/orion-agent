/**
 * Pure adapters for <MemoryGraph2D /> — the react-force-graph-2d relib
 * (memory-graph-consolidation, Task 2).
 *
 * `react-force-graph-2d` wants `{ nodes: [{id,…}], links: [{source,target,…}] }`
 * — NOT Orion's `{ nodes, edges }` with `fromId`/`toId`. This module is the
 * single, side-effect-free translation seam plus the deterministic
 * degree/room/color/dash helpers the custom canvas draw consumes. Everything
 * here is pure so it can be unit-tested without a DOM or canvas (mirrors
 * `fluidGraphHelpers.ts`).
 *
 * Room classification is delegated to `clusterKeyForNode` (the single source of
 * truth shared with the mini-rail and the retired fluid sim) so the new graph
 * can never disagree with the rail about "which room a node lives in".
 */

import type { MemoryGraphSnapshot } from '@/lib/memory/graph';

import { clusterKeyForNode, type ClusterKey } from './fluidGraphHelpers';

// ---------------------------------------------------------------------------
// react-force-graph data shapes
// ---------------------------------------------------------------------------

/** A node in react-force-graph's `graphData.nodes`. The library mutates these
 * (adds `x/y/vx/vy`), so `snapshotToForceGraph` always returns fresh objects. */
export interface ForceNode {
  id: string;
  name: string;
  room: ClusterKey;
  degree: number;
  chunkCount: number;
}

/** A link in react-force-graph's `graphData.links`. `source`/`target` start as
 * id strings; the library replaces them with node-object refs after layout. */
export interface ForceLink {
  source: string;
  target: string;
  edgeType: string;
  strength: number;
  /** `GraphEdge.source` renamed → provenance (drives the dash pattern). */
  provenance: string;
}

export interface ForceGraphData {
  nodes: ForceNode[];
  links: ForceLink[];
}

// ---------------------------------------------------------------------------
// Node radius — degree-scaled with a HARD cap (the anti-blob invariant)
// ---------------------------------------------------------------------------

/** Base radius for a degree-0 node (mirrors the fluid sim's `4.5`). */
export const NODE_RADIUS_BASE = 4.5;
/** Radius added per unit of (visible) degree (mirrors the fluid sim's `1.4`). */
export const NODE_RADIUS_PER_DEGREE = 1.4;
/** Hard cap so a single huge hub stops ballooning into a blob (Decision #5). */
export const NODE_RADIUS_CAP = 22;

/**
 * Degree-scaled node radius with a hard cap. `Math.min(CAP, BASE + deg*PER)`.
 * Negative/NaN degrees floor to the base radius.
 */
export function nodeRadius(degree: number): number {
  const deg = Number.isFinite(degree) && degree > 0 ? degree : 0;
  return Math.min(NODE_RADIUS_CAP, NODE_RADIUS_BASE + deg * NODE_RADIUS_PER_DEGREE);
}

// ---------------------------------------------------------------------------
// Room anchors — soft PARA corner targets (NOT boxes — Decision #5)
// ---------------------------------------------------------------------------

/** A normalized anchor in [-1, 1]² world space. The component multiplies these
 * by the half-extent of the canvas so the layout scales with the viewport. */
export interface RoomAnchor {
  x: number;
  y: number;
}

/**
 * Soft corner-anchor per PARA room, mirroring the v4 mockup's cluster geometry
 * (Projects TL, Areas TR, Resources centre-low, Archive BL, Inbox R-mid,
 * Concepts central mass, Unfiled off-left). These are `forceX`/`forceY`
 * TARGETS, never region rectangles — cross-cluster edges are expected.
 */
const ROOM_ANCHORS: Record<ClusterKey, RoomAnchor> = {
  projects: { x: -0.6, y: -0.48 },
  areas: { x: 0.55, y: -0.5 },
  resources: { x: -0.05, y: 0.3 },
  archive: { x: -0.62, y: 0.42 },
  inbox: { x: 0.62, y: 0.3 },
  concepts: { x: 0.05, y: -0.05 },
  misc: { x: -0.62, y: -0.02 },
};

export function roomAnchor(room: ClusterKey): RoomAnchor {
  return ROOM_ANCHORS[room];
}

// ---------------------------------------------------------------------------
// Room colors — literal hex mirroring the v4 mockup `--r-*` accents.
//
// Canvas cannot read Tailwind classes, so (like the retired fluid sim) these
// are literal constants named to mirror the design tokens. `--orion-gold` +
// the themed backdrop/label colors are read live from CSS vars in the
// component (so light/dark follows the token system); the per-room ACCENTS are
// theme-independent in the mockup, so literals are correct here.
// ---------------------------------------------------------------------------

const ROOM_COLOR: Record<ClusterKey, string> = {
  projects: '#d4af37',
  areas: '#7ea8c4',
  resources: '#8ec49a',
  archive: '#8a8a8a',
  inbox: '#c4a17e',
  concepts: '#8f8577',
  misc: '#6f675d',
};

export function roomColor(room: ClusterKey): string {
  return ROOM_COLOR[room];
}

// ---------------------------------------------------------------------------
// Edge dash by provenance (matches the fluid sim + v4 legend)
// ---------------------------------------------------------------------------

/**
 * Canvas line-dash pattern for an edge, keyed by provenance:
 *   • `inferred`            → `[6, 4]` (dashed — "Orion inferred it")
 *   • `agent`/`yaml`/`yaml_sync` → `[2, 3]` (dotted — "agent / metadata")
 *   • anything else (user)  → `[]` (solid — "you linked it")
 */
export function edgeDash(provenance: string): number[] {
  if (provenance === 'inferred') return [6, 4];
  if (provenance === 'agent' || provenance === 'yaml' || provenance === 'yaml_sync') {
    return [2, 3];
  }
  return [];
}

// ---------------------------------------------------------------------------
// Entity actions
// ---------------------------------------------------------------------------

/**
 * Graph nodes keep the raw backend id. Today only projects have a full app
 * destination outside Explore; concepts/resources/areas stay in-place with the
 * focused graph + rail.
 */
export function isOpenableProjectEntityId(entityId: string): boolean {
  return entityId.startsWith('proj_') || entityId.startsWith('project:');
}

// ---------------------------------------------------------------------------
// The translation seam
// ---------------------------------------------------------------------------

/**
 * Map an Orion `MemoryGraphSnapshot` → react-force-graph `{nodes,links}`.
 *
 * `GraphNode.entityId → id`, `GraphEdge.fromId → source`, `GraphEdge.toId →
 * target`, `GraphEdge.source → provenance`. Returns FRESH objects every call
 * (the library mutates node objects during layout). An empty snapshot yields
 * `{ nodes: [], links: [] }` and never throws.
 */
export function snapshotToForceGraph(snapshot: MemoryGraphSnapshot): ForceGraphData {
  const nodes: ForceNode[] = snapshot.nodes.map((n) => ({
    id: n.entityId,
    name: n.entityName,
    room: clusterKeyForNode(n),
    degree: n.degree,
    chunkCount: n.chunkCount,
  }));

  const links: ForceLink[] = snapshot.edges.map((e) => ({
    source: e.fromId,
    target: e.toId,
    edgeType: e.edgeType,
    strength: e.strength,
    provenance: e.source,
  }));

  return { nodes, links };
}
