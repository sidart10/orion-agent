/**
 * Structural edge mirror (Phase-2 2g) — shared Node helper.
 *
 * Every structural PARA link (resource<->project / resource<->area) is ALSO an
 * edge in the unified `memory_edges` store so the link is visible to the graph
 * (knowledge_graph / includeRelated). The junction table stays for back-compat
 * sibling readers; the edge mirror is what the graph reads.
 *
 * This is the SINGLE Node home for the mirror SQL. It MUST stay byte-for-byte
 * identical in shape to the frontend's reference writer
 * (src/lib/para/queries/relations.ts::upsertStructuralEdge / deleteStructuralEdge)
 * so a CLI-created link produces a `memory_edges` row indistinguishable from a
 * frontend-created one (VAL-011 — one link writer, no dual-write drift).
 *
 * Edge shape (must match relations.ts + src-tauri/src/memory/schema.rs v20):
 *   memory_edges(from_id, to_id, edge_type, strength=0.5, source, created_at, updated_at)
 *   - PK (from_id, to_id, edge_type); ON CONFLICT DO UPDATE strength/source/updated_at
 *   - resource is ALWAYS from_id
 *   - edge_type 'uses'       for resource->project
 *   - edge_type 'references' for resource->area
 *   - source: LinkMeta 'yaml' -> 'yaml_sync' (auto-synced); 'user' -> 'user' (explicit)
 *
 * All functions take a `node:sqlite` DatabaseSync (DI) and are NON-FATAL: a
 * missing `memory_edges` table (pre-v20 / minimal DB) or any write error is
 * swallowed — the primary junction write must never be blocked by the mirror.
 */

/** edge_type per link kind — single source of the resource->{project,area} mapping. */
export const STRUCTURAL_EDGE_TYPES = Object.freeze({
  resource_project: 'uses',
  resource_area: 'references',
});

/**
 * Translate LinkMeta source -> edge source (matches relations.ts:160).
 * @param {'yaml'|'user'} source
 * @returns {'yaml_sync'|'user'}
 */
export function edgeSourceFor(source) {
  return source === 'yaml' ? 'yaml_sync' : 'user';
}

/**
 * Upsert the structural `memory_edges` mirror of a junction link.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} fromId - resource id (the edge FROM endpoint)
 * @param {string} toId   - project/area id (the edge TO endpoint)
 * @param {'uses'|'references'} edgeType
 * @param {'yaml'|'user'} [source='user']
 */
export function upsertStructuralEdge(db, fromId, toId, edgeType, source = 'user') {
  const edgeSource = edgeSourceFor(source);
  const now = new Date().toISOString();
  try {
    db.prepare(
      `INSERT INTO memory_edges (from_id, to_id, edge_type, strength, source, created_at, updated_at)
       VALUES (?, ?, ?, 0.5, ?, ?, ?)
       ON CONFLICT(from_id, to_id, edge_type) DO UPDATE SET
         strength = excluded.strength, source = excluded.source, updated_at = excluded.updated_at`,
    ).run(fromId, toId, edgeType, edgeSource, now, now);
  } catch {
    // memory_edges may be absent on a pre-v20 / minimal DB — non-fatal (the
    // junction write is primary; the orphan reconcile sweep heals any miss).
  }
}

/**
 * Delete the structural `memory_edges` mirror when a junction link is removed.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} fromId - resource id
 * @param {string} toId   - project/area id
 * @param {'uses'|'references'} edgeType
 */
export function deleteStructuralEdge(db, fromId, toId, edgeType) {
  try {
    db.prepare(
      `DELETE FROM memory_edges WHERE from_id = ? AND to_id = ? AND edge_type = ?`,
    ).run(fromId, toId, edgeType);
  } catch {
    // memory_edges may be absent on a pre-v20 / minimal DB — non-fatal.
  }
}
