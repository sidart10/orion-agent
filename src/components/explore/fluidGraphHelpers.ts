/**
 * Pure helpers for <FluidMemoryGraph /> (Stream A — Memory Graph rebuild).
 *
 * Extracted from the canvas component so the data-mapping + LOD invariants can
 * be unit-tested without a DOM/canvas. Everything here is deterministic and
 * side-effect-free (no RNG, no `Math.random`) so the sim is snapshot-stable.
 *
 * The cluster anchor geometry + force constants live IN the component; this
 * module only owns the pure id/label/cluster mapping + the seeded jitter the
 * eviction logic relies on.
 */

import type { GraphNode } from "@/lib/memory/graph";

/** Spec §7a — hard level-of-detail cap on the live working set. */
export const MAX_LIVE_NODES = 600;

export type ClusterKey =
  | "projects"
  | "areas"
  | "resources"
  | "archive"
  | "inbox"
  | "concepts"
  | "misc";

/**
 * Map the backend `paraCategory` label → a cluster key.
 *
 * "Projects"→projects, "Areas"→areas, "Resources"→resources, "Archive"→archive,
 * "Inbox"→inbox; null / any other value → `misc` (a dedicated "OTHER" region so
 * unfiled nodes never silently overlap a real PARA cluster anchor).
 *
 * NOTE: this is the paraCategory-ONLY mapping (kept for back-compat + the
 * paraCategory facet). New code that has the full node should call
 * {@link clusterKeyForNode}, which additionally routes free-text concept slugs
 * to the dedicated `concepts` room instead of dumping them into `misc`.
 */
export function clusterKeyFor(para: GraphNode["paraCategory"]): ClusterKey {
  switch (para) {
    case "Projects":
      return "projects";
    case "Areas":
      return "areas";
    case "Resources":
      return "resources";
    case "Archive":
      return "archive";
    case "Inbox":
      return "inbox";
    default:
      return "misc";
  }
}

/**
 * PARA-entity id shapes (the canonical `proj_`/`task_`/`area_`/`res_`/`inbox_`/
 * `archive_` ids, plus the two mangled forms `project-proj-…` and `res-…` seen
 * in real vaults). A node whose id matches is a REAL or BROKEN PARA entity —
 * never a free-text concept slug — so it must stay in `misc` ("Unfiled") rather
 * than entering the Concepts room.
 *
 * Concept slugs are kebab-case free text (`ai`, `chatbots`, `project-archiving`,
 * `resource-categorization`) and never match: the canonical ids require a `_`
 * after the type word, and `project-proj-` / `res-` are exact prefixes that no
 * concept slug uses. Verified against the live vault (2026-06-28): catches only
 * `project-proj-*` and `res-<hash>`; leaves `project-archiving`, `task-management`,
 * etc. as concepts.
 */
const PARA_ENTITY_ID = /^(?:proj|task|area|res|inbox|archive)_|^project-proj-|^res-/;

/** True when `id` is a (real or mangled) PARA-entity id rather than a concept slug. */
export function isParaEntityId(id: string): boolean {
  return PARA_ENTITY_ID.test(id);
}

/** Minimal node shape {@link clusterKeyForNode} needs (subset of `GraphNode`). */
export type RoomNode = Pick<
  GraphNode,
  "paraCategory" | "entityType" | "entityId"
>;

/**
 * Canonical room classifier (the single source of truth for "which room does
 * this node live in"). Used by BOTH the canvas sim (cluster anchor) and the
 * Explore mini-rail (room label) so they can never disagree.
 *
 * Resolution order (data-verified against the live vault 2026-06-28):
 *   1. A filed PARA category → that room.
 *   2. paraCategory null + entityType "task" → `misc` (Unfiled task).
 *   3. paraCategory null + a (real/mangled) PARA-entity id → `misc` (Unfiled).
 *   4. Otherwise → `concepts` (a free-text LLM concept slug with no PARA home —
 *      the ~80% bulk of `related_to` endpoints; previously dumped into `misc`,
 *      which is what made the graph read as one undifferentiated blob).
 */
export function clusterKeyForNode(node: RoomNode): ClusterKey {
  switch (node.paraCategory) {
    case "Projects":
      return "projects";
    case "Areas":
      return "areas";
    case "Resources":
      return "resources";
    case "Archive":
      return "archive";
    case "Inbox":
      return "inbox";
  }
  if (node.entityType === "task") return "misc";
  if (isParaEntityId(node.entityId)) return "misc";
  return "concepts";
}

/** Human label for the info card type line. */
export const CLUSTER_TYPE_LABEL: Record<ClusterKey, string> = {
  projects: "Project",
  areas: "Area",
  resources: "Resource",
  archive: "Archived",
  inbox: "Inbox",
  concepts: "Concept",
  misc: "Unfiled",
};

/** Room label for the "Biggest rooms" mini-rail (matches PARA dir names). */
export const CLUSTER_ROOM_LABEL: Record<ClusterKey, string> = {
  projects: "Projects",
  areas: "Areas",
  resources: "Resources",
  archive: "Archive",
  inbox: "Inbox",
  concepts: "Concepts",
  misc: "Unfiled",
};

/**
 * Derive a human-ish label from an entity id of the form `<type>:<slug>`.
 * Used for brand-new ids surfaced by a 2-hop expansion that aren't in the
 * entry snapshot (and therefore carry no display name).
 */
export function labelForId(id: string): string {
  const tail = id.includes(":") ? id.slice(id.indexOf(":") + 1) : id;
  return tail.replace(/[-_]/g, " ");
}

/**
 * Map an entity id → a cluster key for nodes surfaced by a 2-hop EXPANSION
 * (which carry only a raw id, no `GraphNode`). Mirrors {@link clusterKeyForNode}
 * as closely as an id-only signal allows:
 *   • a `<paraType>:` prefix → that PARA room (`task:` → `misc`);
 *   • a real/mangled PARA-entity id (`proj_`, `res-…`, …) → `misc`;
 *   • otherwise a free-text concept slug → `concepts`.
 */
export function clusterKeyForId(id: string): ClusterKey {
  const prefix = id.includes(":") ? id.slice(0, id.indexOf(":")) : "";
  switch (prefix.toLowerCase()) {
    case "project":
    case "projects":
      return "projects";
    case "area":
    case "areas":
      return "areas";
    case "resource":
    case "resources":
      return "resources";
    case "archive":
      return "archive";
    case "inbox":
      return "inbox";
    case "task":
      return "misc";
  }
  if (isParaEntityId(id)) return "misc";
  return "concepts";
}

/**
 * Deterministic pseudo-jitter in [0,1) seeded by a string (FNV-1a, no RNG).
 * Placement-stable: the same id always jitters identically, so the sim is
 * reproducible across renders.
 */
export function seededJitter(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1000) / 1000;
}

/**
 * Deterministic per-node seed offset (replaces the mockup's `charCodeAt`
 * placement) so an entry node spawns near its cluster anchor without RNG.
 */
export function seedOffset(id: string): { dx: number; dy: number } {
  const c0 = id.charCodeAt(0) || 0;
  const c1 = id.charCodeAt(1) || 0;
  const len = id.length;
  return {
    dx: Math.cos(c0 + len) * 60,
    dy: Math.sin(c1 + len) * 60,
  };
}

/** Minimal node shape the eviction planner needs (subset of the sim node). */
export interface EvictableNode {
  id: string;
  expanded: boolean;
  order: number;
  x: number;
  y: number;
}

/**
 * LOD eviction planner (spec §7a) — pure decision function.
 *
 * Given the current live nodes, the count of `incoming` new nodes, and the
 * focus id, return the set of node ids to evict so the live set never exceeds
 * `MAX_LIVE_NODES`. Only EXPANDED (non-entry) nodes that are NOT the focus are
 * eligible; ranked oldest-`order` first, most-distant-from-origin as the
 * tiebreaker. Returns an empty set when no eviction is needed.
 */
export function planEviction(
  nodes: readonly EvictableNode[],
  incoming: number,
  focusId: string,
  cap: number = MAX_LIVE_NODES,
): Set<string> {
  const projected = nodes.length + incoming;
  let toEvict = projected - cap;
  if (toEvict <= 0) return new Set();

  const candidates = nodes
    .filter((n) => n.expanded && n.id !== focusId)
    .sort((a, b) => {
      if (a.order !== b.order) return a.order - b.order;
      const da = a.x * a.x + a.y * a.y;
      const db = b.x * b.x + b.y * b.y;
      return db - da;
    });

  const evict = new Set<string>();
  for (const n of candidates) {
    if (toEvict <= 0) break;
    evict.add(n.id);
    toEvict--;
  }
  return evict;
}
