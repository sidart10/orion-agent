/**
 * Memory IPC Module (ISS-20260419-020)
 *
 * Frontend wrappers for Tauri memory commands.
 *
 * Owns the typed client for `memory_edge_query_composed` — the composed-facet
 * edge query that powers FilterChipBar. The shared `MemoryQuery` shape is
 * defined in `@/lib/memory/MemoryQuery` and reused here unchanged.
 *
 * NOTE: This file is also touched by the sibling S-1 (Backlinks Rail) work.
 * Each kraken APPENDS its block — never overwrite.
 */

import { invoke } from "@tauri-apps/api/core";

import type { MemoryQuery } from "@/lib/memory/MemoryQuery";

// ─── ISS-20260419-020 (S-2) ─────────────────────────────────────────────
// Composed-facet edge query for FilterChipBar + Memory Explore.

/**
 * Joined edge row returned by `memory_edge_query_composed`.
 *
 * Mirrors `ComposedEdgeRow` in `src-tauri/src/memory/query_composer.rs`
 * (camelCase via `#[serde(rename_all = "camelCase")]`).
 */
export interface ComposedEdgeRow {
  fromId: string;
  toId: string;
  edgeType: string;
  strength: number;
  source: string;
  createdAt: string;
  updatedAt: string;
  fromEntityType: string | null;
  toEntityType: string | null;
  fromPathHint: string | null;
  toPathHint: string | null;
}

/**
 * Run a `MemoryQuery` against the backend composer and return the matching
 * `memory_edges` rows joined with entity-type and path hints. Hard-capped at
 * 100 rows server-side.
 *
 * @param query - The composable filter primitive (`MemoryQuery`)
 * @returns Promise resolving to up to 100 `ComposedEdgeRow`s
 *
 * @example
 * ```ts
 * import { defaultMemoryQuery } from '@/lib/memory/MemoryQuery'
 * import { memoryEdgeQueryComposed } from '@/lib/ipc/memory'
 *
 * const rows = await memoryEdgeQueryComposed({
 *   ...defaultMemoryQuery(),
 *   para: ['projects'],
 *   timeWindow: '30d',
 * })
 * ```
 */
export async function memoryEdgeQueryComposed(
  query: MemoryQuery,
): Promise<ComposedEdgeRow[]> {
  return invoke<ComposedEdgeRow[]>("memory_edge_query_composed", { query });
}

// ─── ISS-20260419-017 (S-1) — Backlinks / Connections Rail ──────────────
// Per-entity 1-hop edge query for <ConnectionsRail>.
//
// Surfaces the narrow camelCase `MemoryEdgeRow` shape returned by
// `memory_edge_query` (src-tauri/src/commands/memory.rs:833). Kept separate
// from `memoryEdgeQueryComposed` above — the composed variant joins entity
// metadata and is shaped for faceted exploration; the rail wants the raw
// edges ranked by strength.
//
// ## Edge schema (v20)
//
// The 6 real `edgeType` values:
// - `belongs_to`   — child → parent (e.g. project → area it lives under)
// - `depends_on`   — this entity blocks on another
// - `references`   — this entity cites another (notes body mention, attachment)
// - `related_to`   — inferred semantic overlap; enrichment-pipeline writes
//                    ONLY this today, hardcoded at strength 0.5
// - `spawned_from` — created out of a prior conversation/entity
// - `uses`         — this entity consumes another as tooling/input
//
// ## Source values
// `user | agent | inferred | yaml_sync` (see src-tauri/src/memory/schema.rs:320).
//
// ## Data reality
// Today the enrichment pipeline writes every edge as
// `{edgeType:'related_to', strength:0.5, source:'inferred'}` — callers must
// handle a uniform-strength dataset gracefully.
//
// ## Incoming edges (Phase 2 2e — now supported)
// `memory_edge_query` returns edges where the entity is EITHER `from_id`
// (forward) OR `to_id` (reverse), via a `UNION ALL`. Each row carries
// `neighborId` = the entity opposite the focus. Callers resolving "the
// neighbor" must read `neighborId`, not `toId` (reverse rows have
// `toId === focus`).

/** Real edge types from memory_edges schema (v20). */
export type MemoryEdgeType =
  | "belongs_to"
  | "depends_on"
  | "references"
  | "related_to"
  | "spawned_from"
  | "uses";

/** Source enum from memory_edges schema. */
export type MemoryEdgeSource = "user" | "agent" | "inferred" | "yaml_sync";

/**
 * A 1-hop edge row matching the Rust `MemoryEdgeRow` struct.
 *
 * The Rust struct uses `#[serde(rename_all = "camelCase")]` — field names
 * below mirror that camelCase shape exactly.
 *
 * Phase 2 2e (LG-4): `neighborId` is the entity opposite the focus the query
 * was run for — `toId` for a forward edge, `fromId` for a reverse edge.
 * Consumers that want "the neighbor of the focus" MUST read `neighborId`, NOT
 * `toId` — reverse edges have `toId === focus`. Raw `fromId`/`toId`/`edgeType`
 * are preserved so the true edge direction stays available.
 *
 * @see src-tauri/src/commands/memory.rs (struct MemoryEdgeRow)
 */
export interface MemoryEdgeRow {
  fromId: string;
  toId: string;
  edgeType: MemoryEdgeType;
  strength: number;
  source: MemoryEdgeSource;
  conversationId: string | null;
  createdAt: string;
  updatedAt: string;
  /** 2e: the entity opposite the focus (`toId` for forward, `fromId` for reverse). */
  neighborId: string;
}

/**
 * Fetch 1-hop edges INCIDENT to an entity — both outgoing AND incoming
 * (Phase 2 2e / LG-4).
 *
 * Wraps Rust command `memory_edge_query` which runs a `UNION ALL` of:
 *   `WHERE from_id = ? AND strength > 0.2` (forward) and
 *   `WHERE to_id   = ? AND strength > 0.2` (reverse),
 * self-loops excluded, combined `ORDER BY strength DESC LIMIT 20`.
 *
 * Each row carries `neighborId` — the entity opposite the focus. Callers
 * resolving "the neighbor" MUST read `neighborId` (via `resolveEntity()` in
 * `src/lib/memory/resolveEntity.ts`), NOT `toId`: a reverse edge has
 * `toId === entityId` (the focus itself). Raw `fromId`/`toId` are preserved
 * for true-direction rendering.
 *
 * (Name retained for back-compat; it is no longer "outgoing-only".)
 *
 * @param entityId - entity key of the form `<paraType>:<slugOrId>`
 * @returns array of incident edges (empty when the entity has no edges)
 * @throws forwards the invoke error unchanged
 */
export async function getOutgoingEdges(
  entityId: string,
): Promise<MemoryEdgeRow[]> {
  return invoke<MemoryEdgeRow[]>("memory_edge_query", { fromId: entityId });
}

// ISS-20260419-016 T2 — gated memory_edges quality audit.

/**
 * Result of {@link memoryEdgesAudit}. Matches the Rust `MemoryEdgesAuditResult`
 * struct (`#[serde(rename_all = "camelCase")]`).
 */
export interface MemoryEdgesAuditResult {
  reportPath: string;
  totalEdges: number;
  resolvablePct: number;
}

/**
 * Run a pure-read audit of the `memory_edges` table and write a markdown
 * report to `.workflow/reports/memory-edges-audit-{timestamp}.md`.
 *
 * **Gated:** the Rust command refuses unless `ORION_ENABLE_EDGES_AUDIT=1`
 * is set in the sidecar/process env. No user-facing UI calls this — it's
 * intended for dev-console / CI diagnostic use (ISS-20260419-016).
 *
 * @returns the absolute path of the generated markdown report, plus total
 *   edge count and resolvable percentage headline metrics.
 */
export async function memoryEdgesAudit(): Promise<MemoryEdgesAuditResult> {
  return invoke<MemoryEdgesAuditResult>("memory_edges_audit");
}

// ─── ISS-20260419-019 (S-5) — Local graph node degree ───────────────────
// Backs node-sizing in <LocalGraph>: nodes with more incident edges render
// larger. See `computeLocalGraphLayout` in `src/lib/memory/localGraph.ts`.

/**
 * Count incident edges (both directions) for a single entity id.
 *
 * Returns the number of rows in `memory_edges` where the entity appears as
 * either `from_id` OR `to_id`, floored at `strength > 0.2` so it matches
 * what the rest of the memory UI treats as "connected".
 *
 * Purely read-only. Safe to call in parallel across many ids.
 *
 * @param entityId - entity key of the form `<paraType>:<slugOrId>`
 * @returns unsigned count of incident edges
 */
export async function memoryNodeDegree(entityId: string): Promise<number> {
  return invoke<number>("memory_node_degree", { entityId });
}

// ─── ISS-20260419-021 (S-6) — Surrounding hover neighborhood + pin ──────
// Data-only IPC wrappers. The LLM call that turns this neighborhood into
// 50-70 words of prose lives in `src/lib/memory/neighborhoodProse.ts` — it
// reaches the Worker `/gemini/*` proxy directly so the in-memory LRU cache
// stays on the React side.

/** Compact chunk row used by the surrounding-prose prompt. */
export interface SurroundingChunkRow {
  chunkId: string;
  entityId: string;
  text: string;
}

/** 2-hop neighborhood payload from `memory_surrounding_neighborhood`. */
export interface MemorySurroundingNeighborhood {
  focusEntityId: string;
  hop1: MemoryEdgeRow[];
  /** Map keyed by 1-hop neighbor `toId` → that neighbor's own outgoing edges. */
  hop2ByParent: Record<string, MemoryEdgeRow[]>;
  chunks: SurroundingChunkRow[];
}

/**
 * Fetch the 2-hop neighborhood (hop1 + hop2 + supporting chunks) for a
 * focus entity. Used by the surrounding-hover popover.
 *
 * Read-only; safe to call repeatedly. Result shape stable even for
 * entities with no neighbors (empty arrays, not `null`).
 */
export async function getSurroundingNeighborhood(
  entityId: string,
): Promise<MemorySurroundingNeighborhood> {
  return invoke<MemorySurroundingNeighborhood>(
    "memory_surrounding_neighborhood",
    { entityId },
  );
}

/**
 * Pin a surrounding-prose string as a memory chunk.
 *
 * Stores the prose in `memory_chunks` with `source='user_pinned_surrounding'`
 * and links it to `entityId`. Returns the new chunk id. Does not dedupe —
 * pinning the same prose twice creates two chunks (by design).
 */
export async function pinSurroundingProse(
  entityId: string,
  prose: string,
): Promise<string> {
  return invoke<string>("memory_pin_surrounding_prose", { entityId, prose });
}

// ─── ISS-20260419-018 (S-7) — Explore page bird's-eye graph ────────────
// The full `fetchGlobalGraph` + snapshot types live in
// `@/lib/memory/graph` — that module owns the data layer. Re-exported here
// so consumers can `import { ... } from '@/lib/ipc/memory'` for parity with
// the rest of the IPC surface.
export {
  fetchGlobalGraph,
  DEFAULT_EDGE_LIMIT as MEMORY_GRAPH_DEFAULT_EDGE_LIMIT,
} from "@/lib/memory/graph";
export type {
  GraphNode as MemoryGraphNode,
  GraphEdge as MemoryGraphEdge,
  MemoryGraphSnapshot,
  ParaCategoryLabel,
} from "@/lib/memory/graph";

// ─── VAL-004 — Manual "Reindex now" ─────────────────────────────────────
//
// User-invoked full-vault reindex. Wraps Rust command `memory_reindex_now`
// which enqueues ONE batched full-rebuild job on the background reindex queue
// (VAL-001) and returns immediately — the rebuild runs asynchronously on the
// queue's worker thread, so this resolves long before indexing finishes.
//
// Rust signature: `Result<(), String>` → resolves `void` on success, rejects
// with the error string when the queue is not initialized (FTS-only mode).

/**
 * Enqueue a full vault reindex on the background queue (VAL-004).
 *
 * Returns once the job is enqueued — indexing then runs asynchronously. The
 * promise rejects with a message string if the reindex queue is not yet
 * initialized (e.g. FTS-only mode with no embedding service).
 *
 * @see src-tauri/src/commands/memory.rs (memory_reindex_now)
 */
export async function memoryReindexNow(): Promise<void> {
  return invoke<void>("memory_reindex_now");
}
