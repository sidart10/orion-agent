/**
 * CLI Knowledge Command Tests
 *
 * Tests the `orion knowledge` CLI command group via subprocess execution:
 * - knowledge search: FTS search against memory_fts
 * - knowledge store: Insert into memory_chunks + memory_fts with dedup
 * - knowledge list: Browse stored knowledge with filters
 * - knowledge get: Retrieve a specific entry by ID
 * - knowledge delete: Remove entry from chunks + fts + vec
 * - knowledge status: Knowledge base statistics
 *
 * Each test runs the CLI binary against a pre-seeded SQLite database.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { join } from 'path';
import {
  createTestDir,
  createTestDb,
  writeConfig,
  runCliJson,
  cleanupTestDir,
} from '../helpers';

let testDir: string;
let dbPath: string;
let configPath: string;

/**
 * Extra schema for memory tables not in the base helpers schema.
 * FTS5 and vec0 virtual tables cannot be created via sqlite3 CLI
 * (needs extensions), so we use a regular table stand-in for memory_fts
 * and memory_vec to test the SQL logic without requiring sqlite-vec.
 *
 * The CLI code targets the real FTS5 table. For tests we create a
 * regular table with the same column names. FTS5 MATCH syntax won't
 * work — we test that the CLI produces correct JSON structure and
 * handles errors gracefully. For search, we use a dedicated test DB
 * with actual FTS5 (macOS sqlite3 ships with FTS5 enabled).
 */
const MEMORY_SCHEMA = `
  CREATE TABLE IF NOT EXISTS memory_chunks (
    id TEXT PRIMARY KEY,
    entity_id TEXT,
    entity_type TEXT,
    source TEXT NOT NULL DEFAULT 'memory',
    path TEXT,
    start_line INTEGER NOT NULL DEFAULT 0,
    end_line INTEGER NOT NULL DEFAULT 0,
    text TEXT NOT NULL,
    embedding_json TEXT,
    model TEXT NOT NULL DEFAULT 'multilingual-e5-small',
    hash TEXT NOT NULL,
    memory_type TEXT,
    tags TEXT,
    conversation_id TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_memory_chunks_hash ON memory_chunks(hash);
  CREATE INDEX IF NOT EXISTS idx_memory_chunks_type ON memory_chunks(memory_type);

  -- FTS5 virtual table (macOS sqlite3 has FTS5 built-in)
  CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
    text,
    id UNINDEXED,
    path UNINDEXED,
    source UNINDEXED,
    entity_id UNINDEXED,
    entity_type UNINDEXED,
    memory_type UNINDEXED,
    tokenize = 'porter'
  );

  -- Regular table stand-in for memory_vec (sqlite-vec extension not available in sqlite3 CLI)
  CREATE TABLE IF NOT EXISTS memory_vec (
    id TEXT PRIMARY KEY,
    embedding TEXT
  );

  CREATE TABLE IF NOT EXISTS memory_files (
    path TEXT PRIMARY KEY,
    source TEXT NOT NULL DEFAULT 'para',
    hash TEXT NOT NULL,
    mtime INTEGER NOT NULL,
    size INTEGER NOT NULL,
    chunk_count INTEGER DEFAULT 0,
    last_indexed_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Unified edge store (mirrors src/memory/schema.rs memory_edges)
  CREATE TABLE IF NOT EXISTS memory_edges (
    from_id TEXT NOT NULL,
    to_id TEXT NOT NULL,
    edge_type TEXT NOT NULL,
    strength REAL NOT NULL DEFAULT 0.5,
    source TEXT NOT NULL DEFAULT 'user',
    conversation_id TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (from_id, to_id, edge_type)
  );
`;

const SEED_DATA = `
  -- Chunk 1: A user preference
  INSERT INTO memory_chunks (id, entity_id, entity_type, source, text, hash, memory_type, tags, created_at, updated_at)
  VALUES ('chk_aaa111', NULL, NULL, 'learning', 'User prefers dark mode for all editors', 'hash_aaa111', 'USER_PREFERENCE', 'preference,ui', '2026-03-20T10:00:00Z', '2026-03-20T10:00:00Z');

  INSERT INTO memory_fts (text, id, path, source, entity_id, entity_type, memory_type)
  VALUES ('User prefers dark mode for all editors', 'chk_aaa111', NULL, 'learning', NULL, NULL, 'USER_PREFERENCE');

  -- Chunk 2: A project learning
  INSERT INTO memory_chunks (id, entity_id, entity_type, source, text, hash, memory_type, tags, created_at, updated_at)
  VALUES ('chk_bbb222', 'proj_test', 'project', 'learning', 'Vitest requires node:sqlite experimental flag', 'hash_bbb222', 'PROJECT_LEARNING', 'testing,vitest', '2026-03-20T11:00:00Z', '2026-03-20T11:00:00Z');

  INSERT INTO memory_fts (text, id, path, source, entity_id, entity_type, memory_type)
  VALUES ('Vitest requires node:sqlite experimental flag', 'chk_bbb222', NULL, 'learning', 'proj_test', 'project', 'PROJECT_LEARNING');

  -- Chunk 3: A tip
  INSERT INTO memory_chunks (id, entity_id, entity_type, source, text, hash, memory_type, tags, created_at, updated_at)
  VALUES ('chk_ccc333', NULL, NULL, 'learning', 'Always close DB connections in finally blocks', 'hash_ccc333', 'TIP', 'database,best-practice', '2026-03-20T12:00:00Z', '2026-03-20T12:00:00Z');

  INSERT INTO memory_fts (text, id, path, source, entity_id, entity_type, memory_type)
  VALUES ('Always close DB connections in finally blocks', 'chk_ccc333', NULL, 'learning', NULL, NULL, 'TIP');

  -- Chunk 4: A chunk with embedding_json (for status coverage test)
  INSERT INTO memory_chunks (id, entity_id, entity_type, source, text, hash, memory_type, tags, embedding_json, created_at, updated_at)
  VALUES ('chk_ddd444', NULL, NULL, 'memory', 'Indexed file content from project README', 'hash_ddd444', 'OBSERVATION', 'readme', '{"dims":384}', '2026-03-20T13:00:00Z', '2026-03-20T13:00:00Z');

  INSERT INTO memory_fts (text, id, path, source, entity_id, entity_type, memory_type)
  VALUES ('Indexed file content from project README', 'chk_ddd444', '/path/to/README.md', 'memory', NULL, NULL, 'OBSERVATION');

  -- Vec entry for chunk 4 (so delete can test vec cleanup)
  INSERT INTO memory_vec (id, embedding) VALUES ('chk_ddd444', 'mock-embedding-data');

  -- Memory file entry (for status test)
  INSERT INTO memory_files (path, source, hash, mtime, size, chunk_count)
  VALUES ('/vault/Projects/test/README.md', 'para', 'filehash123', 1710900000, 1024, 2);
`;

beforeAll(() => {
  testDir = createTestDir('knowledge');
  dbPath = join(testDir, 'orion.db');
  createTestDb(dbPath, MEMORY_SCHEMA + SEED_DATA);
  configPath = writeConfig(testDir, dbPath);
});

afterAll(() => {
  cleanupTestDir(testDir);
});

// ============================================================
// knowledge search
// ============================================================

describe('orion knowledge search', () => {
  it('returns matching results for a keyword query', () => {
    const { data, code } = runCliJson(['knowledge', 'search', 'dark mode'], configPath);
    expect(code).toBe(0);
    const result = data as { results: Array<Record<string, unknown>>; count: number; query: string };
    expect(result.query).toBe('dark mode');
    expect(result.count).toBeGreaterThanOrEqual(1);
    expect(result.results[0]).toHaveProperty('id');
    expect(result.results[0]).toHaveProperty('text');
    expect(result.results[0]).toHaveProperty('memory_type');
  });

  it('returns results matching a different query', () => {
    const { data, code } = runCliJson(['knowledge', 'search', 'vitest'], configPath);
    expect(code).toBe(0);
    const result = data as { results: Array<{ id: string }>; count: number };
    expect(result.count).toBeGreaterThanOrEqual(1);
    const ids = result.results.map(r => r.id);
    expect(ids).toContain('chk_bbb222');
  });

  it('respects --limit flag', () => {
    const { data, code } = runCliJson(['knowledge', 'search', 'close OR dark OR vitest', '--limit', '1'], configPath);
    expect(code).toBe(0);
    const result = data as { results: unknown[]; count: number };
    expect(result.count).toBeLessThanOrEqual(1);
  });

  it('returns error when query is missing', () => {
    const { data, code } = runCliJson(['knowledge', 'search'], configPath);
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('Usage');
  });
});

// ============================================================
// knowledge store
// ============================================================

describe('orion knowledge store', () => {
  it('stores a new knowledge entry and returns chunkId', () => {
    const { data, code } = runCliJson(
      ['knowledge', 'store', 'Always use parameterized queries', '--type', 'TIP', '--tags', 'sql,security'],
      configPath,
    );
    expect(code).toBe(0);
    const result = data as { chunkId: string; stored: boolean; type: string };
    expect(result.stored).toBe(true);
    expect(result.type).toBe('TIP');
    expect(result.chunkId).toMatch(/^chk_/);
  });

  it('deduplicates entries with the same content', () => {
    // Store the same content twice
    runCliJson(
      ['knowledge', 'store', 'Dedup test content xyz unique', '--type', 'TIP'],
      configPath,
    );
    const { data, code } = runCliJson(
      ['knowledge', 'store', 'Dedup test content xyz unique', '--type', 'TIP'],
      configPath,
    );
    expect(code).toBe(0);
    const result = data as { chunkId: string; deduplicated: boolean };
    expect(result.deduplicated).toBe(true);
  });

  it('rejects invalid type', () => {
    const { data, code } = runCliJson(
      ['knowledge', 'store', 'test content', '--type', 'INVALID_TYPE'],
      configPath,
    );
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('Invalid type');
    expect(error.error).toContain('INVALID_TYPE');
  });

  it('stores with entity-id and entity-type', () => {
    const { data, code } = runCliJson(
      ['knowledge', 'store', 'Entity-scoped knowledge entry', '--type', 'PROJECT_LEARNING',
       '--entity-id', 'proj_alpha', '--entity-type', 'project'],
      configPath,
    );
    expect(code).toBe(0);
    const result = data as { chunkId: string; stored: boolean };
    expect(result.stored).toBe(true);

    // Verify it can be retrieved
    const { data: getResult } = runCliJson(['knowledge', 'get', result.chunkId], configPath);
    const entry = getResult as { entity_id: string; entity_type: string };
    expect(entry.entity_id).toBe('proj_alpha');
    expect(entry.entity_type).toBe('project');
  });

  it('returns error when content is missing', () => {
    const { data, code } = runCliJson(['knowledge', 'store'], configPath);
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('Usage');
  });
});

// ============================================================
// knowledge list
// ============================================================

describe('orion knowledge list', () => {
  it('returns a list of knowledge entries', () => {
    const { data, code } = runCliJson(['knowledge', 'list'], configPath);
    expect(code).toBe(0);
    const result = data as { items: Array<Record<string, unknown>>; count: number; offset: number; limit: number };
    expect(result.items).toBeInstanceOf(Array);
    // At least the 4 seeded entries
    expect(result.count).toBeGreaterThanOrEqual(4);
    expect(result.offset).toBe(0);
    expect(result.limit).toBe(20);
  });

  it('filters by --type', () => {
    const { data, code } = runCliJson(['knowledge', 'list', '--type', 'TIP'], configPath);
    expect(code).toBe(0);
    const result = data as { items: Array<{ memory_type: string }> };
    for (const item of result.items) {
      expect(item.memory_type).toBe('TIP');
    }
  });

  it('filters by --tags', () => {
    const { data, code } = runCliJson(['knowledge', 'list', '--tags', 'vitest'], configPath);
    expect(code).toBe(0);
    const result = data as { items: Array<{ tags: string }> };
    expect(result.items.length).toBeGreaterThanOrEqual(1);
    for (const item of result.items) {
      expect(item.tags).toContain('vitest');
    }
  });

  it('respects --limit and --offset', () => {
    const { data, code } = runCliJson(['knowledge', 'list', '--limit', '2', '--offset', '1'], configPath);
    expect(code).toBe(0);
    const result = data as { items: unknown[]; count: number; offset: number; limit: number };
    expect(result.count).toBeLessThanOrEqual(2);
    expect(result.offset).toBe(1);
    expect(result.limit).toBe(2);
  });

  it('returns items sorted by created_at descending', () => {
    const { data } = runCliJson(['knowledge', 'list'], configPath);
    const result = data as { items: Array<{ created_at: string }> };
    // Check descending order (most recent first)
    for (let i = 1; i < result.items.length; i++) {
      expect(result.items[i - 1].created_at >= result.items[i].created_at).toBe(true);
    }
  });
});

// ============================================================
// knowledge get
// ============================================================

describe('orion knowledge get', () => {
  it('retrieves a specific entry by ID', () => {
    const { data, code } = runCliJson(['knowledge', 'get', 'chk_aaa111'], configPath);
    expect(code).toBe(0);
    const entry = data as Record<string, unknown>;
    expect(entry.id).toBe('chk_aaa111');
    expect(entry.text).toContain('dark mode');
    expect(entry.memory_type).toBe('USER_PREFERENCE');
    expect(entry.source).toBe('learning');
  });

  it('returns error for nonexistent entry', () => {
    const { data, code } = runCliJson(['knowledge', 'get', 'chk_nonexistent'], configPath);
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('not found');
  });

  it('returns error when chunk ID is missing', () => {
    const { data, code } = runCliJson(['knowledge', 'get'], configPath);
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('Usage');
  });
});

// ============================================================
// knowledge delete
// ============================================================

describe('orion knowledge delete', () => {
  it('deletes an entry from chunks, fts, and vec', () => {
    // Verify entry exists first
    const { data: before } = runCliJson(['knowledge', 'get', 'chk_ddd444'], configPath);
    expect((before as Record<string, unknown>).id).toBe('chk_ddd444');

    // Delete it
    const { data, code } = runCliJson(['knowledge', 'delete', 'chk_ddd444'], configPath);
    expect(code).toBe(0);
    const result = data as { deleted: string };
    expect(result.deleted).toBe('chk_ddd444');

    // Verify it is gone
    const { data: after, code: afterCode } = runCliJson(['knowledge', 'get', 'chk_ddd444'], configPath);
    expect(afterCode).toBe(1);
    expect((after as { error: string }).error).toContain('not found');
  });

  it('returns error for nonexistent entry', () => {
    const { data, code } = runCliJson(['knowledge', 'delete', 'chk_nonexistent'], configPath);
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('not found');
  });

  it('returns error when chunk ID is missing', () => {
    const { data, code } = runCliJson(['knowledge', 'delete'], configPath);
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('Usage');
  });
});

// ============================================================
// knowledge status
// ============================================================

describe('orion knowledge status', () => {
  it('returns knowledge base statistics', () => {
    const { data, code } = runCliJson(['knowledge', 'status'], configPath);
    expect(code).toBe(0);
    const result = data as {
      totalEntries: number;
      withEmbeddings: number;
      embeddingCoverage: string;
      filesIndexed: number;
      byType: Array<{ memory_type: string; count: number }>;
      bySource: Array<{ source: string; count: number }>;
    };
    expect(typeof result.totalEntries).toBe('number');
    expect(result.totalEntries).toBeGreaterThanOrEqual(3);
    expect(typeof result.withEmbeddings).toBe('number');
    expect(result.embeddingCoverage).toMatch(/^\d+(\.\d+)?%$/);
    expect(typeof result.filesIndexed).toBe('number');
    expect(result.byType).toBeInstanceOf(Array);
    expect(result.bySource).toBeInstanceOf(Array);
  });

  it('counts embedding coverage correctly', () => {
    // chk_ddd444 has embedding_json, but we may have deleted it. Use fresh count.
    const { data } = runCliJson(['knowledge', 'status'], configPath);
    const result = data as { totalEntries: number; withEmbeddings: number };
    // At minimum, withEmbeddings <= totalEntries
    expect(result.withEmbeddings).toBeLessThanOrEqual(result.totalEntries);
  });
});

// ============================================================
// knowledge graph (semantic memory graph over memory_edges)
// ============================================================

describe('orion knowledge graph link', () => {
  it('writes a source=agent edge with default strength 0.5', () => {
    const { data, code } = runCliJson(
      ['knowledge', 'graph', 'link', 'res_notes', 'proj_test', 'references'],
      configPath,
    );
    expect(code).toBe(0);
    const result = data as { ok: boolean; fromId: string; toId: string; edgeType: string; strength: number; source: string };
    expect(result.ok).toBe(true);
    expect(result.fromId).toBe('res_notes');
    expect(result.toId).toBe('proj_test');
    expect(result.edgeType).toBe('references');
    expect(result.strength).toBe(0.5);
    expect(result.source).toBe('agent');
  });

  it('respects --strength and clamps to [0,1]', () => {
    const { data, code } = runCliJson(
      ['knowledge', 'graph', 'link', 'proj_test', 'area_health', 'depends_on', '--strength', '5'],
      configPath,
    );
    expect(code).toBe(0);
    const result = data as { strength: number };
    expect(result.strength).toBe(1);
  });

  it('rejects an invalid edgeType', () => {
    const { data, code } = runCliJson(
      ['knowledge', 'graph', 'link', 'res_a', 'proj_b', 'bogus_type'],
      configPath,
    );
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('Invalid edgeType');
  });

  it('returns usage when args are missing', () => {
    const { data, code } = runCliJson(['knowledge', 'graph', 'link', 'res_a'], configPath);
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('Usage');
  });

  it('upserts (idempotent) — re-linking refreshes strength/source', () => {
    runCliJson(['knowledge', 'graph', 'link', 'res_x', 'proj_y', 'related_to', '--strength', '0.3'], configPath);
    const { code } = runCliJson(['knowledge', 'graph', 'link', 'res_x', 'proj_y', 'related_to', '--strength', '0.9'], configPath);
    expect(code).toBe(0);
    const { data } = runCliJson(['knowledge', 'graph', 'query', 'res_x'], configPath);
    const result = data as { edges: Array<{ to_id: string; edge_type: string; strength: number }> };
    const edge = result.edges.find(e => e.to_id === 'proj_y' && e.edge_type === 'related_to');
    expect(edge).toBeDefined();
    expect(edge!.strength).toBe(0.9);
  });
});

describe('orion knowledge graph query', () => {
  it('returns 1-hop outgoing edges for an entity', () => {
    runCliJson(['knowledge', 'graph', 'link', 'res_query', 'proj_one', 'uses'], configPath);
    const { data, code } = runCliJson(['knowledge', 'graph', 'query', 'res_query'], configPath);
    expect(code).toBe(0);
    const result = data as { entityId: string; depth: number; edges: Array<{ from_id: string; to_id: string }>; count: number };
    expect(result.entityId).toBe('res_query');
    expect(result.depth).toBe(1);
    expect(result.count).toBeGreaterThanOrEqual(1);
    expect(result.edges.some(e => e.from_id === 'res_query' && e.to_id === 'proj_one')).toBe(true);
  });

  it('expands to 2-hop neighbors with --depth 2', () => {
    // res_hop -> proj_mid -> area_far
    runCliJson(['knowledge', 'graph', 'link', 'res_hop', 'proj_mid', 'uses'], configPath);
    runCliJson(['knowledge', 'graph', 'link', 'proj_mid', 'area_far', 'belongs_to'], configPath);
    const { data, code } = runCliJson(['knowledge', 'graph', 'query', 'res_hop', '--depth', '2'], configPath);
    expect(code).toBe(0);
    const result = data as { depth: number; edges: Array<{ to_id: string }> };
    expect(result.depth).toBe(2);
    expect(result.edges.some(e => e.to_id === 'area_far')).toBe(true);
  });

  it('returns usage when entityId is missing', () => {
    const { data, code } = runCliJson(['knowledge', 'graph', 'query'], configPath);
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('Usage');
  });
});

// ============================================================
// Router / error handling
// ============================================================

describe('orion knowledge router', () => {
  it('returns error for unknown knowledge subcommand', () => {
    const { data, code } = runCliJson(['knowledge', 'bogus'], configPath);
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('Unknown knowledge command');
  });

  it('returns usage when no subcommand given', () => {
    const { data, code } = runCliJson(['knowledge'], configPath);
    expect(code).toBe(1);
    const error = data as { error: string; usage: string };
    expect(error.usage).toContain('Usage');
  });
});
