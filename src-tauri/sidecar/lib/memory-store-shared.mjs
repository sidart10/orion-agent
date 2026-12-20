/**
 * memory-store-shared.mjs — Canonical Node helper for writing memory_chunks (+ memory_fts).
 *
 * ELEPHANT-1 / M4 resolution (WFS-bg-services-phase-b-2026-05-03 IMPL-001):
 * Two prior CLI write paths (cli/lib/para-capture.mjs and cli/commands/knowledge.mjs)
 * each issued their own INSERT/DELETE against memory_chunks, violating the
 * "Rust write boundary" invariant. This module is the single Node-side writer; the
 * Rust counterpart at src-tauri/src/sidecar/registry/memory_invoke.rs::memory_store
 * MUST keep its INSERT statement byte-equal to MEMORY_STORE_INSERT_SQL (modulo `?`
 * vs `?N` placeholders). The cargo test `memory_invoke_sql_parity` enforces this.
 *
 * Any schema change must update BOTH this constant AND the Rust string. The parity
 * test will fail CI if one drifts without the other.
 */

import { createRequire } from 'module';

const _require = createRequire(import.meta.url);

// Canonical INSERT — placeholders normalized to `?` (Node-style). Rust mirrors this
// with `?1..?10`. Parity test strips numeric suffixes before byte-compare.
export const MEMORY_STORE_INSERT_SQL = "INSERT INTO memory_chunks (id, entity_id, entity_type, source, path, text, hash, memory_type, tags, model, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))";

const MEMORY_FTS_INSERT_SQL = "INSERT INTO memory_fts (text, id, path, source, entity_id, entity_type, memory_type) VALUES (?, ?, ?, ?, ?, ?, ?)";

const MEMORY_FTS_DELETE_SQL = "DELETE FROM memory_fts WHERE rowid IN (SELECT rowid FROM memory_fts WHERE id = ?)";
const MEMORY_VEC_DELETE_SQL = "DELETE FROM memory_vec WHERE id = ?";
const MEMORY_CHUNKS_DELETE_SQL = "DELETE FROM memory_chunks WHERE id = ?";

/**
 * Store a chunk in memory_chunks + memory_fts atomically.
 *
 * Dedups by content hash: if a row with the same `hash` already exists, the
 * write is skipped and `{inserted:false, existingId}` is returned. Otherwise
 * both inserts run inside a BEGIN IMMEDIATE transaction; any failure rolls back
 * and rethrows.
 *
 * @param {{
 *   db: any,
 *   id: string,
 *   source: string,
 *   text: string,
 *   hash: string,
 *   memoryType: string,
 *   model: string,
 *   tags?: string|null,
 *   path?: string|null,
 *   entityId?: string|null,
 *   entityType?: string|null,
 * }} args
 * @returns {{ inserted: boolean, existingId?: string }}
 */
export function storeChunk(args) {
  const {
    db, id, source, text, hash, memoryType, model,
    tags = null, path = null, entityId = null, entityType = null,
  } = args;

  if (!db) throw new Error('storeChunk: db required');
  if (!id) throw new Error('storeChunk: id required');
  if (!hash) throw new Error('storeChunk: hash required');
  if (!text) throw new Error('storeChunk: text required');
  if (!source) throw new Error('storeChunk: source required');
  if (!memoryType) throw new Error('storeChunk: memoryType required');
  if (model === undefined || model === null) throw new Error('storeChunk: model required');

  // Dedup by hash — single SELECT, identical to Rust handler.
  const existing = db.prepare('SELECT id FROM memory_chunks WHERE hash = ?').get(hash);
  if (existing) {
    return { inserted: false, existingId: existing.id };
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(MEMORY_STORE_INSERT_SQL).run(
      id, entityId, entityType, source, path, text, hash, memoryType, tags, model,
    );
    // memory_fts mirror — best-effort: tests without FTS5 still pass.
    try {
      db.prepare(MEMORY_FTS_INSERT_SQL).run(
        text, id, path, source, entityId, entityType, memoryType,
      );
    } catch (ftsErr) {
      // If the FTS table is missing entirely, swallow (test DBs). If it exists
      // but the insert failed for another reason, rethrow to honour M3.
      if (!/no such table.*memory_fts/i.test(String(ftsErr?.message ?? ftsErr))) {
        throw ftsErr;
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore rollback failures */ }
    throw err;
  }

  return { inserted: true };
}

/**
 * Delete a chunk by id from memory_chunks + memory_fts (+ memory_vec if loaded).
 *
 * Symmetric to storeChunk — single transaction, rollback on failure.
 *
 * @param {{ db: any, id: string }} args
 * @returns {{ deleted: boolean }}
 */
export function deleteChunk(args) {
  const { db, id } = args;
  if (!db) throw new Error('deleteChunk: db required');
  if (!id) throw new Error('deleteChunk: id required');

  db.exec('BEGIN');
  try {
    db.prepare(MEMORY_FTS_DELETE_SQL).run(id);
    // memory_vec lives behind the sqlite-vec extension which Node's node:sqlite
    // does not load. Best-effort cleanup; harmless if the table is unavailable.
    try {
      db.prepare(MEMORY_VEC_DELETE_SQL).run(id);
    } catch {
      // vec0 extension not loaded — skip
    }
    const res = db.prepare(MEMORY_CHUNKS_DELETE_SQL).run(id);
    db.exec('COMMIT');
    return { deleted: (res?.changes ?? 0) > 0 };
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore rollback failures */ }
    throw err;
  }
}
