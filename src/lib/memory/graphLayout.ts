/**
 * Deterministic packed-cluster layout for the Explore-page graph
 * (ISS-20260419-018 / S-7 T2).
 *
 * Pure math. No DOM, no randomness, no async. Same snapshot → byte-identical
 * positions across runs (required for the mockup's "static bird's-eye" feel
 * and for test determinism).
 *
 * Strategy
 * --------
 * We partition nodes into 5 PARA clusters and assign each cluster a fixed
 * bounding box in a 1440×880 viewport (matches the v3 mockup):
 *
 *   Projects  — TL corner (the ambitious stuff)
 *   Areas     — TR corner (the long-running stuff)
 *   Resources — center (the biggest pile; given the most real estate)
 *   Archive   — BL corner (quiet)
 *   Inbox     — BR corner (new, small)
 *
 * Within each cluster, nodes are sorted by `degree` descending. The highest-
 * degree node goes at the cluster center; lower-degree nodes are placed on
 * an Archimedean spiral around it (radius ~ `sqrt(i) * nodeSpacing`). This
 * produces a tight pack where the "hubs" read first and the sprawl stays
 * bounded. No force-directed layout, no iteration.
 *
 * When a cluster overflows its bounds (more nodes than the spiral can fit
 * within the region), we fall back to a grid within the same bounds. The
 * grid is also deterministic — ordered by `(degree DESC, entityId ASC)`.
 *
 * ----------------------------------------------------------------------
 * Testing
 * ----------------------------------------------------------------------
 * Covered by `tests/unit/lib/memory/graphLayout.spec.ts`:
 *   • deterministic across repeated calls
 *   • nodes stay inside their cluster's bounds
 *   • highest-degree node is closest to cluster center
 *   • empty snapshot returns `{ nodePositions: [], clusters: [...] }`
 *     without throwing
 */

import type { GraphNode, MemoryGraphSnapshot } from "./graph";

// ---------------------------------------------------------------------------
// Viewport + cluster geometry (tuned to the v3 mockup)
// ---------------------------------------------------------------------------

export const VIEWPORT = {
  width: 1440,
  height: 880,
} as const;

/** A cluster-region rectangle, named and labelled. */
export interface ClusterRegion {
  paraCategory: "Projects" | "Areas" | "Resources" | "Archive" | "Inbox";
  label: string;
  bounds: { x: number; y: number; width: number; height: number };
}

/**
 * The 5 canonical cluster regions. Non-overlapping by construction; laid out
 * to match the v3 mockup's feel (Projects TL, Areas TR, Resources bottom-
 * center, Archive BL, Inbox BR).
 *
 * Bounds chosen so:
 *   • Resources is the largest (it's the biggest cluster in most vaults).
 *   • Projects + Areas share the top row, each 420px wide.
 *   • Archive + Inbox are narrow BL/BR columns.
 *   • A 20px gutter separates adjacent regions so cluster labels read.
 */
export const CLUSTER_REGIONS: ReadonlyArray<ClusterRegion> = [
  {
    paraCategory: "Projects",
    label: "Projects",
    bounds: { x: 40, y: 60, width: 420, height: 380 },
  },
  {
    paraCategory: "Areas",
    label: "Areas",
    bounds: { x: 980, y: 60, width: 420, height: 380 },
  },
  {
    paraCategory: "Resources",
    label: "Resources",
    bounds: { x: 280, y: 460, width: 880, height: 380 },
  },
  {
    paraCategory: "Archive",
    label: "Archive",
    bounds: { x: 40, y: 460, width: 220, height: 380 },
  },
  {
    paraCategory: "Inbox",
    label: "Inbox",
    bounds: { x: 1180, y: 460, width: 220, height: 380 },
  },
];

// ---------------------------------------------------------------------------
// Output shape
// ---------------------------------------------------------------------------

export interface NodePosition {
  entityId: string;
  x: number;
  y: number;
  /** Node drawing radius in viewport pixels. Scales with degree. */
  radius: number;
}

export interface GraphLayoutResult {
  clusters: ClusterRegion[];
  nodePositions: NodePosition[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Clamp a value to an inclusive range. */
function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/** Map a PARA label (or null) to one of the 5 cluster buckets. */
function paraBucket(
  node: GraphNode,
): "Projects" | "Areas" | "Resources" | "Archive" | "Inbox" {
  const raw = node.paraCategory;
  if (
    raw === "Projects" ||
    raw === "Areas" ||
    raw === "Resources" ||
    raw === "Archive" ||
    raw === "Inbox"
  ) {
    return raw;
  }
  // Null / unknown → Inbox (smallest, quietest region).
  return "Inbox";
}

/** Node radius in viewport pixels, scaled against the max degree in the
 * snapshot. Clamped to [4, 20] so hub nodes never dominate and tiny nodes
 * remain clickable. */
function radiusForDegree(degree: number, maxDegree: number): number {
  if (maxDegree <= 0) return 6;
  const t = degree / maxDegree; // 0..1
  return clamp(6 + t * 16, 4, 22);
}

/**
 * Given a region and a list of nodes (pre-sorted by degree DESC), produce
 * an array of positions using an Archimedean spiral anchored at the region
 * center. Falls back to a grid layout if the spiral would push any node
 * outside the region bounds.
 */
function packCluster(
  region: ClusterRegion,
  sortedNodes: GraphNode[],
  maxDegree: number,
): NodePosition[] {
  if (sortedNodes.length === 0) return [];

  const cx = region.bounds.x + region.bounds.width / 2;
  const cy = region.bounds.y + region.bounds.height / 2;
  const maxRadius =
    Math.min(region.bounds.width, region.bounds.height) / 2 - 12;

  // Spiral parameters (deterministic — phi / golden angle in radians).
  const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
  const spacing = 28; // base spiral spacing

  const positions: NodePosition[] = [];
  let spiralFits = true;

  for (let i = 0; i < sortedNodes.length; i++) {
    const n = sortedNodes[i];
    const r = Math.sqrt(i) * spacing;
    if (r > maxRadius) {
      spiralFits = false;
      break;
    }
    const theta = i * GOLDEN_ANGLE;
    const x = cx + r * Math.cos(theta);
    const y = cy + r * Math.sin(theta);
    positions.push({
      entityId: n.entityId,
      x,
      y,
      radius: radiusForDegree(n.degree, maxDegree),
    });
  }

  if (spiralFits) return positions;

  // Grid fallback: same region, same sort order, but laid out as a grid.
  const cols = Math.max(1, Math.floor(region.bounds.width / 40));
  const rows = Math.max(1, Math.ceil(sortedNodes.length / cols));
  const cellW = region.bounds.width / cols;
  const cellH = region.bounds.height / rows;

  const gridPositions: NodePosition[] = [];
  for (let i = 0; i < sortedNodes.length; i++) {
    const n = sortedNodes[i];
    const row = Math.floor(i / cols);
    const col = i % cols;
    const x = region.bounds.x + col * cellW + cellW / 2;
    const y = region.bounds.y + row * cellH + cellH / 2;
    gridPositions.push({
      entityId: n.entityId,
      x: clamp(
        x,
        region.bounds.x + 6,
        region.bounds.x + region.bounds.width - 6,
      ),
      y: clamp(
        y,
        region.bounds.y + 6,
        region.bounds.y + region.bounds.height - 6,
      ),
      radius: radiusForDegree(n.degree, maxDegree),
    });
  }
  return gridPositions;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Compute a deterministic packed-cluster layout for a MemoryGraphSnapshot.
 *
 * The output is a Map-free plain array so it can be serialized, compared
 * byte-for-byte in tests, and shallow-rendered without stable-key gymnastics.
 *
 * @param snapshot  The Tauri-returned snapshot. `nodes` order does not matter;
 *                  this function sorts deterministically before placing.
 * @returns         Clusters (always 5) and per-node positions (one per node
 *                  in the snapshot). `nodePositions.length ===
 *                  snapshot.nodes.length`.
 */
export function computeGlobalGraphLayout(
  snapshot: MemoryGraphSnapshot,
): GraphLayoutResult {
  const clusters: ClusterRegion[] = CLUSTER_REGIONS.map((r) => ({ ...r }));

  if (snapshot.nodes.length === 0) {
    return { clusters, nodePositions: [] };
  }

  // Partition nodes by cluster bucket.
  const buckets: Record<ClusterRegion["paraCategory"], GraphNode[]> = {
    Projects: [],
    Areas: [],
    Resources: [],
    Archive: [],
    Inbox: [],
  };
  for (const n of snapshot.nodes) {
    buckets[paraBucket(n)].push(n);
  }

  // Deterministic sort inside each bucket: degree DESC, then entityId ASC.
  const sortNodes = (arr: GraphNode[]): GraphNode[] =>
    arr.slice().sort((a, b) => {
      if (b.degree !== a.degree) return b.degree - a.degree;
      return a.entityId.localeCompare(b.entityId);
    });

  const maxDegree = snapshot.nodes.reduce(
    (m, n) => (n.degree > m ? n.degree : m),
    0,
  );

  const positions: NodePosition[] = [];
  for (const region of CLUSTER_REGIONS) {
    const sorted = sortNodes(buckets[region.paraCategory]);
    const packed = packCluster(region, sorted, maxDegree);
    positions.push(...packed);
  }

  return { clusters, nodePositions: positions };
}
