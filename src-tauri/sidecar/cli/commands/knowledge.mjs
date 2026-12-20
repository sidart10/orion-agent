/**
 * CLI Knowledge Commands
 *
 * Implements `orion knowledge <search|store|list|get|delete|status|graph>`.
 * Provides CLI access to Orion's knowledge base (memory_chunks + memory_fts tables)
 * and the semantic memory graph (`graph link|query` over memory_edges).
 *
 * All commands operate directly on the DB.
 */

import { createHash as cryptoHash } from 'crypto';
import { openDb } from '../db.mjs';
import { output } from '../output.mjs';
import { exitWithError, exitWithUsage } from '../errors.mjs';
import { VALID_TYPES } from '../lib/knowledge-config.mjs';
import { storeChunk, deleteChunk } from '../../lib/memory-store-shared.mjs';

function createHash(text) {
  return cryptoHash('sha256').update(text).digest('hex');
}

/**
 * Sanitize user input for FTS5 MATCH queries.
 * FTS5 has its own query language (AND, OR, NOT, NEAR, *, column filters).
 * We quote each token to prevent operator injection and expensive full-index scans.
 */
function sanitizeFts5Query(query) {
  // Split on whitespace, strip internal double quotes, wrap each token in double quotes
  return query
    .split(/\s+/)
    .filter(Boolean)
    .map(token => `"${token.replace(/"/g, '')}"`)
    .join(' ');
}

/** Parse a numeric flag with a minimum value, returning defaultVal when absent or invalid. */
function parseIntFlag(value, defaultVal, min = 1) {
  if (value == null) return defaultVal;
  const n = parseInt(value, 10);
  return Number.isNaN(n) ? defaultVal : Math.max(min, n);
}

/**
 * Valid semantic edge types for the memory graph (mirrors the 6-type enum in
 * src/memory/schema.rs and the knowledge_graph MCP tool).
 */
const VALID_EDGE_TYPES = [
  'belongs_to',
  'depends_on',
  'references',
  'related_to',
  'spawned_from',
  'uses',
];

export async function run(command, positional, flags, jsonMode) {
  switch (command) {
    case 'search': return handleSearch(positional, flags, jsonMode);
    case 'store': return handleStore(positional, flags, jsonMode);
    case 'list': return handleList(positional, flags, jsonMode);
    case 'get': return handleGet(positional, flags, jsonMode);
    case 'delete': return handleDelete(positional, flags, jsonMode);
    case 'status': return handleStatus(positional, flags, jsonMode);
    case 'doctor': return handleDoctor(positional, flags, jsonMode);
    case 'graph': return handleGraph(positional, flags, jsonMode);
    default:
      if (command) {
        exitWithError(
          `Unknown knowledge command: ${command}. Available: search, store, list, get, delete, status, doctor, graph`,
          jsonMode,
        );
      } else {
        exitWithUsage('knowledge',
          'Usage: orion knowledge <command> [args...] [--json]', jsonMode);
      }
  }
}

// ========================================
// search — FTS search against memory_fts
// ========================================

async function handleSearch(positional, flags, jsonMode) {
  const query = positional[0] || flags.query;
  if (!query) exitWithError('Usage: orion knowledge search <query> [--limit N] [--source X] [--entity-id X]', jsonMode);

  const db = openDb();
  try {
    const limit = parseIntFlag(flags.limit, 10);
    const source = flags.source || null;
    const entityId = flags['entity-id'] || null;
    const safeQuery = sanitizeFts5Query(query);

    let sql = `
      SELECT mc.id, mc.text, mc.memory_type, mc.tags, mc.source, mc.entity_id,
             mc.created_at, rank
      FROM memory_fts mf
      JOIN memory_chunks mc ON mc.id = mf.id
      WHERE memory_fts MATCH ?
    `;
    const params = [safeQuery];

    if (source) { sql += ' AND mc.source = ?'; params.push(source); }
    if (entityId) { sql += ' AND mc.entity_id = ?'; params.push(entityId); }

    sql += ' ORDER BY rank LIMIT ?';
    params.push(limit);

    const results = db.prepare(sql).all(...params);
    output({ results, count: results.length, query }, jsonMode);
  } finally {
    db.close();
  }
}

// ========================================
// store — Insert into memory_chunks + memory_fts
// ========================================

async function handleStore(positional, flags, jsonMode) {
  const content = positional[0] || flags.content;
  if (!content) exitWithError('Usage: orion knowledge store <text> [--type X] [--tags X] [--entity-id X]', jsonMode);

  const type = flags.type || 'TIP';
  if (!VALID_TYPES.includes(type)) {
    exitWithError(`Invalid type: ${type}. Valid: ${VALID_TYPES.join(', ')}`, jsonMode);
  }

  const tags = flags.tags || null;
  const entityId = flags['entity-id'] || null;
  const entityType = flags['entity-type'] || null;

  const db = openDb(false);
  try {
    const hash = createHash(content);
    const chunkId = `chk_${hash.slice(0, 12)}`;

    const result = storeChunk({
      db,
      id: chunkId,
      entityId,
      entityType,
      source: 'learning',
      text: content,
      hash,
      memoryType: type,
      tags,
      model: 'none',
    });

    if (!result.inserted) {
      output({ chunkId: result.existingId, deduplicated: true }, jsonMode);
      return;
    }

    output({ chunkId, type, stored: true }, jsonMode);
  } finally {
    db.close();
  }
}

// ========================================
// list — Browse stored knowledge with filters
// ========================================

async function handleList(positional, flags, jsonMode) {
  const db = openDb();
  try {
    const limit = parseIntFlag(flags.limit, 20);
    const offset = parseIntFlag(flags.offset, 0, 0);
    const type = flags.type || null;
    const tags = flags.tags || null;

    let sql = 'SELECT id, text, memory_type, tags, source, entity_id, created_at FROM memory_chunks WHERE 1=1';
    const params = [];

    if (type) { sql += ' AND memory_type = ?'; params.push(type); }
    if (tags) {
      sql += " AND tags LIKE ? ESCAPE '\\'";
      params.push(`%${tags.replace(/[\\%_]/g, '\\$&')}%`);
    }

    sql += ' ORDER BY created_at DESC LIMIT ? OFFSET ?';
    params.push(limit, offset);

    const results = db.prepare(sql).all(...params);
    output({ items: results, count: results.length, offset, limit }, jsonMode);
  } finally {
    db.close();
  }
}

// ========================================
// get — Retrieve specific entry
// ========================================

async function handleGet(positional, flags, jsonMode) {
  const chunkId = positional[0];
  if (!chunkId) exitWithError('Usage: orion knowledge get <chunkId>', jsonMode);

  const db = openDb();
  try {
    const row = db.prepare('SELECT * FROM memory_chunks WHERE id = ?').get(chunkId);
    if (!row) exitWithError(`Knowledge entry not found: ${chunkId}`, jsonMode);
    output(row, jsonMode);
  } finally {
    db.close();
  }
}

// ========================================
// delete — Remove specific entry
// ========================================

async function handleDelete(positional, flags, jsonMode) {
  const chunkId = positional[0];
  if (!chunkId) exitWithError('Usage: orion knowledge delete <chunkId>', jsonMode);

  const db = openDb(false);
  try {
    const row = db.prepare('SELECT id FROM memory_chunks WHERE id = ?').get(chunkId);
    if (!row) exitWithError(`Knowledge entry not found: ${chunkId}`, jsonMode);

    // Atomic delete via shared helper (ELEPHANT-1 / M4 resolution).
    // Helper drops the chunk + FTS row + best-effort vec row (vec0 not loaded in Node).
    deleteChunk({ db, id: chunkId });

    output({ deleted: chunkId }, jsonMode);
  } finally {
    db.close();
  }
}

// ========================================
// status — Knowledge base statistics
// ========================================

async function handleStatus(positional, flags, jsonMode) {
  const db = openDb();
  try {
    const total = db.prepare('SELECT COUNT(*) as count FROM memory_chunks').get();
    const byType = db.prepare(
      'SELECT memory_type, COUNT(*) as count FROM memory_chunks GROUP BY memory_type ORDER BY count DESC'
    ).all();
    const bySource = db.prepare(
      'SELECT source, COUNT(*) as count FROM memory_chunks GROUP BY source ORDER BY count DESC'
    ).all();
    const withEmbeddings = db.prepare(
      'SELECT COUNT(*) as count FROM memory_chunks WHERE embedding_json IS NOT NULL'
    ).get();
    const filesIndexed = db.prepare('SELECT COUNT(*) as count FROM memory_files').get();

    output({
      totalEntries: total.count,
      withEmbeddings: withEmbeddings.count,
      embeddingCoverage: total.count > 0
        ? `${((withEmbeddings.count / total.count) * 100).toFixed(1)}%`
        : '0%',
      filesIndexed: filesIndexed.count,
      byType,
      bySource,
    }, jsonMode);
  } finally {
    db.close();
  }
}

// ========================================
// doctor — read-only index health report (VAL-008)
// ========================================

/**
 * `orion knowledge doctor` — read-only memory-index health report.
 *
 * Thin JS mirror of the canonical Rust `memory::doctor::index_doctor`
 * (src-tauri/src/memory/doctor.rs). Reports orphaned chunks, stale embeddings
 * (file changed but not reindexed), and double-PDF representations. This
 * CLI surface exists for operator/dev inspection and runs the SAME read-only
 * SELECTs against the same vault DB.
 *
 * READ-ONLY: only SELECT statements + read-only filesystem probes
 * (existsSync / readFileSync). Writes nothing. Opened with openDb(true).
 */
async function handleDoctor(positional, flags, jsonMode) {
  const { existsSync, readFileSync, readdirSync } = await import('fs');
  const { join } = await import('path');
  const { getOrionHome } = await import('../../lib/paths.mjs');
  const db = openDb(true);
  try {
    const SAMPLE = 20;

    // --- 1. Orphaned chunks: non-empty path that is missing on disk OR has no
    //        memory_files parent. (Path-less chunks are not file-backed → skip.)
    const chunkRows = db.prepare(
      "SELECT id, path FROM memory_chunks WHERE path IS NOT NULL AND path <> '' ORDER BY id ASC"
    ).all();
    const fileParent = db.prepare(
      'SELECT EXISTS(SELECT 1 FROM memory_files WHERE path = ?) AS hit'
    );
    const orphanedChunks = [];
    let orphanedChunkCount = 0;
    for (const { id, path } of chunkRows) {
      let reason = null;
      if (!existsSync(path)) reason = 'missingFile';
      else if (!fileParent.get(path).hit) reason = 'noFileParent';
      if (reason) {
        orphanedChunkCount++;
        if (orphanedChunks.length < SAMPLE) orphanedChunks.push({ chunkId: id, path, reason });
      }
    }

    // --- 1b. memory_vec / memory_fts rows with no backing memory_chunks row.
    const orphanIndex = (table) => {
      const count = db.prepare(
        `SELECT COUNT(*) AS c FROM ${table} t WHERE NOT EXISTS (SELECT 1 FROM memory_chunks c WHERE c.id = t.id)`
      ).get().c;
      const sample = db.prepare(
        `SELECT t.id AS id FROM ${table} t WHERE NOT EXISTS (SELECT 1 FROM memory_chunks c WHERE c.id = t.id) ORDER BY t.id ASC LIMIT ${SAMPLE}`
      ).all();
      return { count, sample };
    };
    const vecOrphans = orphanIndex('memory_vec');
    const ftsOrphans = orphanIndex('memory_fts');

    // --- 2. Stale embeddings: memory_files.hash != fresh hash of on-disk content.
    //        Only text-readable files are checked (mirrors Rust read_to_string +
    //        hash_text = sha256 of the UTF-8 string). Missing/binary → skip.
    const fileRows = db.prepare('SELECT path, hash FROM memory_files ORDER BY path ASC').all();
    const staleEmbeddings = [];
    let staleEmbeddingCount = 0;
    for (const { path, hash } of fileRows) {
      let content;
      try {
        content = readFileSync(path, 'utf8');
      } catch {
        continue; // missing → orphan concern; binary/IO error → out of scope
      }
      const currentHash = createHash(content);
      if (currentHash !== hash) {
        staleEmbeddingCount++;
        if (staleEmbeddings.length < SAMPLE) {
          staleEmbeddings.push({ path, storedHash: hash, currentHash });
        }
      }
    }

    // --- 3. Double-PDF: a .pdf path with >1 distinct embedding_source
    //        (old cloud raster 'gemini-multimodal' + new 'fastembed' text).
    const doublePaths = db.prepare(
      "SELECT path FROM memory_chunks WHERE path IS NOT NULL AND lower(path) LIKE '%.pdf' " +
      "GROUP BY path HAVING COUNT(DISTINCT COALESCE(embedding_source, '')) > 1 ORDER BY path ASC LIMIT ?"
    ).all(SAMPLE);
    const doublePdfCount = db.prepare(
      "SELECT COUNT(*) AS c FROM (SELECT path FROM memory_chunks WHERE path IS NOT NULL AND lower(path) LIKE '%.pdf' " +
      "GROUP BY path HAVING COUNT(DISTINCT COALESCE(embedding_source, '')) > 1)"
    ).get().c;
    const srcStmt = db.prepare(
      "SELECT DISTINCT COALESCE(embedding_source, '') AS src FROM memory_chunks WHERE path = ? ORDER BY 1 ASC"
    );
    const doublePdf = doublePaths.map(({ path }) => ({
      path,
      embeddingSources: srcStmt.all(path).map((r) => r.src),
    }));

    // --- 4. VAL-015 link coverage: PARA entities participating in ≥1
    //        non-placeholder edge / total entities. Read-only SELECTs; an absent
    //        para_*/memory_edges table degrades to 0 (minimal DB tolerance).
    const safeCount = (sql) => {
      try {
        return db.prepare(sql).get().c;
      } catch {
        return 0;
      }
    };
    const totalEntities = safeCount(
      'SELECT (SELECT COUNT(*) FROM para_projects) + (SELECT COUNT(*) FROM para_areas) + (SELECT COUNT(*) FROM para_resources) AS c'
    );
    const ENTITY_UNION =
      'SELECT id FROM para_projects UNION SELECT id FROM para_areas UNION SELECT id FROM para_resources';
    const linkedEntities = safeCount(
      `SELECT COUNT(*) AS c FROM (${ENTITY_UNION}) e WHERE EXISTS ` +
      `(SELECT 1 FROM memory_edges m WHERE m.edge_type <> 'unresolved_wikilink' AND (m.from_id = e.id OR m.to_id = e.id))`
    );
    const belongsToEdgeCount = safeCount(
      "SELECT COUNT(*) AS c FROM memory_edges WHERE edge_type = 'belongs_to'"
    );
    const danglingEdgeCount = safeCount(
      "SELECT COUNT(*) AS c FROM memory_edges m WHERE m.edge_type <> 'unresolved_wikilink' AND (" +
      `NOT EXISTS (SELECT 1 FROM (${ENTITY_UNION}) e WHERE e.id = m.from_id) OR ` +
      `NOT EXISTS (SELECT 1 FROM (${ENTITY_UNION}) e WHERE e.id = m.to_id))`
    );
    const coveragePct =
      totalEntities > 0
        ? Math.round((linkedEntities / totalEntities) * 1000) / 10
        : 100.0;
    const linkCoverage = {
      totalEntities,
      linkedEntities,
      coveragePct,
      belongsToEdgeCount,
      danglingEdgeCount,
    };

    // --- 5. VAL-015 unresolved-wikilink count + sample (VAL-013 mechanism).
    const unresolvedWikilinkCount = safeCount(
      "SELECT COUNT(*) AS c FROM memory_edges WHERE edge_type = 'unresolved_wikilink'"
    );
    let unresolvedWikilinks = [];
    if (unresolvedWikilinkCount > 0) {
      try {
        unresolvedWikilinks = db
          .prepare(
            "SELECT from_id AS source, to_id AS targetText FROM memory_edges " +
            "WHERE edge_type = 'unresolved_wikilink' ORDER BY from_id ASC, to_id ASC LIMIT ?"
          )
          .all(SAMPLE);
      } catch {
        unresolvedWikilinks = [];
      }
    }

    // --- 6. VAL-015 entities-missing-index.md: read-only fs probe over the
    //        vault PARA bundles (mirrors the Rust indexer walk + structural-skip).
    const STRUCTURAL_SKIP_DIRS = ['session-logs'];
    const entitiesMissingIndexMd = [];
    let entitiesMissingIndexMdCount = 0;
    const vaultRoot = getOrionHome();
    for (const category of ['Projects', 'Areas', 'Resources']) {
      const categoryDir = join(vaultRoot, category);
      let names;
      try {
        names = readdirSync(categoryDir, { withFileTypes: true });
      } catch {
        continue; // missing/unreadable category dir → skip, never throw
      }
      const bundles = names
        .filter(
          (d) =>
            d.isDirectory() &&
            !d.name.startsWith('.') &&
            !STRUCTURAL_SKIP_DIRS.includes(d.name)
        )
        .map((d) => d.name)
        .sort();
      for (const entityDir of bundles) {
        const path = join(categoryDir, entityDir);
        if (!existsSync(join(path, 'index.md'))) {
          entitiesMissingIndexMdCount++;
          if (entitiesMissingIndexMd.length < SAMPLE) {
            entitiesMissingIndexMd.push({ category, entityDir, path });
          }
        }
      }
    }

    const clean =
      orphanedChunkCount === 0 &&
      vecOrphans.count === 0 &&
      ftsOrphans.count === 0 &&
      staleEmbeddingCount === 0 &&
      doublePdfCount === 0;

    output({
      orphanedChunkCount,
      orphanedVecCount: vecOrphans.count,
      orphanedFtsCount: ftsOrphans.count,
      staleEmbeddingCount,
      doublePdfCount,
      orphanedChunks,
      orphanedVecs: vecOrphans.sample,
      orphanedFts: ftsOrphans.sample,
      staleEmbeddings,
      doublePdf,
      linkCoverage,
      unresolvedWikilinkCount,
      unresolvedWikilinks,
      entitiesMissingIndexMdCount,
      entitiesMissingIndexMd,
      clean,
    }, jsonMode);
  } finally {
    db.close();
  }
}

// ========================================
// graph — semantic memory graph (memory_edges)
// ========================================

/**
 * `orion knowledge graph <link|query> ...`
 *
 * The semantic counterpart to the structural `link_entities` PARA tool. Both
 * feed the one `memory_edges` store; the structural-vs-semantic distinction is
 * carried by edge_type + source, not separate backends. This CLI surface writes
 * `source='agent'` edges (an agent CLI cannot claim user/inferred/yaml_sync).
 *
 * Operates directly on SQLite (like every other knowledge subcommand) — the CLI
 * has no Tauri `invoke` bridge, so it mirrors the canonical edge_upsert_impl SQL
 * (memory.rs) / para-context-hook.mjs INSERT shape rather than calling the IPC
 * command of the same name.
 */
async function handleGraph(positional, flags, jsonMode) {
  const subop = positional[0];
  switch (subop) {
    case 'link': return handleGraphLink(positional.slice(1), flags, jsonMode);
    case 'query': return handleGraphQuery(positional.slice(1), flags, jsonMode);
    default:
      exitWithUsage('knowledge graph',
        'orion knowledge graph <link|query> ... [--json]', jsonMode);
  }
}

async function handleGraphLink(args, flags, jsonMode) {
  const fromId = args[0];
  const toId = args[1];
  const edgeType = args[2];
  if (!fromId || !toId || !edgeType) {
    exitWithError(
      'Usage: orion knowledge graph link <fromId> <toId> <edgeType> [--strength N] [--json]',
      jsonMode,
    );
  }
  if (!VALID_EDGE_TYPES.includes(edgeType)) {
    exitWithError(
      `Invalid edgeType: ${edgeType}. Valid: ${VALID_EDGE_TYPES.join(', ')}`,
      jsonMode,
    );
  }

  // Parse + clamp strength to [0, 1]; default 0.5.
  let strength = 0.5;
  if (flags.strength != null) {
    const n = Number(flags.strength);
    strength = Number.isNaN(n) ? 0.5 : Math.max(0, Math.min(1, n));
  }

  const db = openDb(false);
  try {
    // Mirrors edge_upsert_impl (memory.rs): overwrite strength/source/updated_at
    // on conflict, preserve created_at. source is always 'agent' for this surface.
    db.prepare(
      `INSERT INTO memory_edges (from_id, to_id, edge_type, strength, source)
       VALUES (?, ?, ?, ?, 'agent')
       ON CONFLICT(from_id, to_id, edge_type) DO UPDATE SET
         strength = excluded.strength,
         source = excluded.source,
         updated_at = datetime('now')`,
    ).run(fromId, toId, edgeType, strength);

    output({ ok: true, fromId, toId, edgeType, strength, source: 'agent' }, jsonMode);
  } finally {
    db.close();
  }
}

async function handleGraphQuery(args, flags, jsonMode) {
  const entityId = args[0];
  if (!entityId) {
    exitWithError(
      'Usage: orion knowledge graph query <entityId> [--depth 1|2] [--json]',
      jsonMode,
    );
  }
  const depth = parseIntFlag(flags.depth, 1, 1) === 2 ? 2 : 1;

  const db = openDb();
  try {
    // 1-hop: outgoing edges from the entity (mirrors edge_query_impl's from_id anchor).
    const selectEdges = (fromId) => db.prepare(
      `SELECT from_id, to_id, edge_type, strength, source, conversation_id, created_at, updated_at
       FROM memory_edges
       WHERE from_id = ?
       ORDER BY strength DESC
       LIMIT 20`,
    ).all(fromId);

    const seen = new Set();
    const edgeKey = (e) => `${e.from_id}|${e.to_id}|${e.edge_type}`;
    const edges = [];
    for (const e of selectEdges(entityId)) {
      if (seen.has(edgeKey(e))) continue;
      seen.add(edgeKey(e));
      edges.push(e);
    }

    if (depth === 2) {
      // Expand 1-hop: query each neighbor, dedupe by composite key.
      for (const e of [...edges]) {
        for (const n of selectEdges(e.to_id)) {
          if (seen.has(edgeKey(n))) continue;
          seen.add(edgeKey(n));
          edges.push(n);
        }
      }
    }

    output({ entityId, depth, edges, count: edges.length }, jsonMode);
  } finally {
    db.close();
  }
}
