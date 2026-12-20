/**
 * Fetch-and-resolve helper for `<LocalGraph>` (ISS-20260419-019 T2).
 *
 * Composes three thin data calls into a deterministic layout:
 *
 *   1. `getOutgoingEdges(focusId)` → top-8 by strength, deterministic tiebreak
 *      (2e: incident edges, both directions; `neighborId` is the other end)
 *   2. `getOutgoingEdges(hop1.neighborId)` × N (parallel, each capped to top-5)
 *   3. `resolveEntity()` + `memoryNodeDegree()` for every unique node
 *   4. Feed everything into `computeLocalGraphLayout()` (pure, testable)
 *
 * ## Why these caps?
 *
 * The issue description specifies a ~40-node ceiling. Picking 8 hop-1 × 5
 * hop-2 = 40 neighbor nodes + 1 focus = 41, close enough. Capping hop-1
 * keeps the visible sector labels legible (8 = one per sector-ish) and
 * caps total SVG complexity.
 *
 * ## Failure semantics
 *
 * Best-effort — any single `resolveEntity()` or `memoryNodeDegree()` call
 * that fails falls back to `{ name: 'Unknown', paraType: 'unknown', degree: 0 }`
 * for that node instead of exploding the whole graph. A failed `getOutgoingEdges`
 * for a hop-1 parent drops its 2-hop children but keeps the parent.
 *
 * The top-level `getOutgoingEdges(focusId)` error is allowed to propagate —
 * the page component catches it and shows an error state.
 */

import {
  getOutgoingEdges,
  memoryNodeDegree,
  type MemoryEdgeRow,
} from "@/lib/ipc/memory";
import { resolveEntity } from "./resolveEntity";
import {
  computeLocalGraphLayout,
  type LayoutResult,
  type ResolvedNodeMeta,
} from "./localGraph";

/** Max 1-hop neighbors to render (keeps SVG readable + caps node count). */
export const MAX_HOP1 = 8;
/** Max 2-hop neighbors per 1-hop parent. */
export const MAX_HOP2_PER_PARENT = 5;

// ----------------------------------------------------------------------------
// Helpers
// ----------------------------------------------------------------------------

/** Deterministic sort: strength DESC, then updatedAt DESC, then neighborId ASC. */
function stableSort(edges: MemoryEdgeRow[]): MemoryEdgeRow[] {
  return [...edges].sort((a, b) => {
    if (b.strength !== a.strength) return b.strength - a.strength;
    const upd = b.updatedAt.localeCompare(a.updatedAt);
    if (upd !== 0) return upd;
    return a.neighborId.localeCompare(b.neighborId);
  });
}

// ----------------------------------------------------------------------------
// Main
// ----------------------------------------------------------------------------

/**
 * Build a ready-to-render `LayoutResult` for the given focus entity.
 *
 * Throws only if the top-level `getOutgoingEdges(focusId)` fails. All other
 * per-node errors are swallowed and the node degrades to `unknown`.
 */
export async function buildLocalGraphData(
  focusEntityId: string,
): Promise<LayoutResult> {
  // --- 1. Resolve focus itself ---
  const focus = await resolveEntity(focusEntityId);

  // --- 2. Fetch 1-hop, take deterministic top-N ---
  const hop1All = await getOutgoingEdges(focusEntityId);
  const hop1 = stableSort(hop1All).slice(0, MAX_HOP1);

  // --- 3. Fetch 2-hop in parallel, cap each to top-K ---
  // 2e: recurse on `neighborId` (the entity opposite the focus), NOT `toId` —
  // a reverse hop-1 edge has `toId === focusEntityId`, so recursing on `toId`
  // would re-expand the focus and draw a self-referential graph.
  const hop2Entries = await Promise.all(
    hop1.map(async (edge): Promise<[string, MemoryEdgeRow[]]> => {
      try {
        const subEdges = await getOutgoingEdges(edge.neighborId);
        return [
          edge.neighborId,
          stableSort(subEdges).slice(0, MAX_HOP2_PER_PARENT),
        ];
      } catch {
        return [edge.neighborId, []];
      }
    }),
  );
  const hop2ByParent = new Map(hop2Entries);

  // --- 4. Collect all unique node ids ---
  const allIds = new Set<string>([focusEntityId]);
  for (const e of hop1) allIds.add(e.neighborId);
  for (const subs of hop2ByParent.values()) {
    for (const s of subs) allIds.add(s.neighborId);
  }

  // --- 5. Resolve metadata + degree per node (parallel, fail-soft) ---
  const resolved = new Map<string, ResolvedNodeMeta>();
  await Promise.all(
    Array.from(allIds).map(async (id) => {
      const [entity, degree] = await Promise.all([
        resolveEntity(id).catch(() => null),
        memoryNodeDegree(id).catch(() => 0),
      ]);
      if (entity) {
        resolved.set(id, {
          name: entity.name,
          paraType: entity.paraType,
          degree,
        });
      } else {
        resolved.set(id, {
          name: "Unknown",
          paraType: "unknown",
          degree,
        });
      }
    }),
  );

  // --- 6. Hand off to pure layout function ---
  return computeLocalGraphLayout(
    focusEntityId,
    focus?.name ?? "Entity",
    focus?.paraType ?? "unknown",
    hop1,
    hop2ByParent,
    resolved,
  );
}
