/**
 * Global-graph data module (ISS-20260419-018 / S-7 T1).
 *
 * TypeScript mirror of the Rust `MemoryGraphSnapshot` struct returned by the
 * `memory_graph_snapshot` Tauri command, plus the IPC wrapper that invokes
 * it. Used exclusively by the Explore page (<ExploreView />).
 *
 * Shape maps 1:1 with `src-tauri/src/commands/memory.rs::MemoryGraphSnapshot`
 * (camelCase via `#[serde(rename_all = "camelCase")]`).
 *
 * Data honesty note: the backend caps the payload at top-200 nodes by chunk
 * count and top-N edges (default 200) by `(strength DESC, updated_at DESC)`.
 * Degree is computed post-fetch over the returned edges so the number you
 * see is degree-within-the-visible-graph, not global degree. When the vault
 * has more than 200 entities, `truncated` is `true` and the UI should hint
 * at it in the status bar.
 */

import { invoke } from "@tauri-apps/api/core";

import type { MemoryQuery } from "@/lib/memory/MemoryQuery";

/** PARA category as emitted by the Rust command — capitalised, matches
 * on-disk directory names (`Projects`, `Areas`, `Resources`, `Archive`,
 * `Inbox`). `null` when the chunk's `entity_type` isn't one of the 5. */
export type ParaCategoryLabel =
  | "Projects"
  | "Areas"
  | "Resources"
  | "Archive"
  | "Inbox";

/**
 * A graph node — one entity with at least one memory chunk.
 *
 * `degree` is the count of edges in the RETURNED edge set where this node
 * is either endpoint. Use this for node sizing; it reflects the graph you
 * can actually see, not the global graph.
 */
export interface GraphNode {
  entityId: string;
  entityName: string;
  entityType: string;
  paraCategory: ParaCategoryLabel | string | null;
  chunkCount: number;
  degree: number;
}

/** A graph edge. Endpoints are always drawn from the `nodes` array — the
 * backend pre-filters to edges whose endpoints are both visible. */
export interface GraphEdge {
  fromId: string;
  toId: string;
  edgeType: string;
  strength: number;
  source: string;
}

/** Full snapshot returned by `memory_graph_snapshot`. */
export interface MemoryGraphSnapshot {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** True when either node count or edge count hit the backend cap. */
  truncated: boolean;
  totalNodes: number;
  totalEdges: number;
}

/** Default edge cap. The Rust command also defaults to 200 if omitted, but
 * we pass it explicitly so the wire shape is always the same. */
export const DEFAULT_EDGE_LIMIT = 200;

/**
 * Fetch the bird's-eye graph snapshot for the Explore page.
 *
 * Read-only. Safe to call repeatedly; callers typically memoize on the
 * serialized `MemoryQuery` to avoid redundant round-trips.
 *
 * @param query      The composable filter primitive from `MemoryQuery`.
 *                   Empty arrays / `'all'` / `0` mean "any" — i.e. the
 *                   broadest possible view.
 * @param edgeLimit  Hard cap on returned edges. Defaults to 200 (matches
 *                   the Rust-side default).
 * @returns          A resolved snapshot. Even an empty vault returns a
 *                   well-formed object with `nodes: []`, `edges: []`.
 *
 * @example
 * ```ts
 * import { defaultMemoryQuery } from '@/lib/memory/MemoryQuery';
 * import { fetchGlobalGraph } from '@/lib/memory/graph';
 *
 * const snap = await fetchGlobalGraph(defaultMemoryQuery());
 * console.log(snap.nodes.length, 'nodes');
 * ```
 */
export async function fetchGlobalGraph(
  query: MemoryQuery,
  edgeLimit: number = DEFAULT_EDGE_LIMIT,
): Promise<MemoryGraphSnapshot> {
  return invoke<MemoryGraphSnapshot>("memory_graph_snapshot", {
    query,
    edgeLimit,
  });
}
