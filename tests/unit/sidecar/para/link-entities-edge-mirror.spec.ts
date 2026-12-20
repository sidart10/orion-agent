/**
 * VAL-011 — One link writer: the CLI linkEntities path mirrors memory_edges
 * identically to the frontend's upsertStructuralEdge (no dual-write drift).
 *
 * The frontend (src/lib/para/queries/relations.ts::upsertStructuralEdge) writes
 * BOTH the junction table AND a memory_edges mirror so a structural link is
 * visible to the graph (knowledge_graph / includeRelated). The CLI path
 * (cli/lib/para-inbox.mjs::linkEntities) historically wrote ONLY the junction
 * table — so a CLI-created link was invisible to the graph. This test pins the
 * fix: a CLI link MUST produce a memory_edges row identical in shape to the one
 * the frontend produces.
 *
 * Frontend edge shape (relations.ts:156-173, schema.rs:336-348):
 *   memory_edges(from_id, to_id, edge_type, strength=0.5, source, created_at, updated_at)
 *   - resource is always from_id (direction)
 *   - edge_type 'uses'       for resource->project
 *   - edge_type 'references' for resource->area
 *   - source 'user' for an explicit (CLI) link  (frontend: 'yaml'->'yaml_sync', 'user'->'user')
 *   - PK (from_id, to_id, edge_type), ON CONFLICT DO UPDATE
 *
 * Uses an in-memory SQLite database (node:sqlite DatabaseSync), DI-style.
 */
import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';
import { createRequire } from 'module';

const _require = createRequire(import.meta.url);
const { DatabaseSync } = _require('node:sqlite');

// para-entity.mjs is imported by para-inbox.mjs; mock to keep the import graph clean.
vi.mock('../../../../src-tauri/sidecar/cli/lib/para-entity.mjs', () => ({
  findEntityBySlugCli: vi.fn(),
}));

let mod: any;

beforeAll(async () => {
  mod = await import('../../../../src-tauri/sidecar/cli/lib/para-inbox.mjs');
});

// ---------------------------------------------------------------------------
// Schema setup — mirrors the real DDL these tables are born with.
// ---------------------------------------------------------------------------

const CREATE_PROJECTS_TABLE = `
  CREATE TABLE IF NOT EXISTS para_projects (
    id TEXT PRIMARY KEY, name TEXT, slug TEXT, status TEXT DEFAULT 'active',
    created_at TEXT, updated_at TEXT, kind TEXT
  )`;
const CREATE_AREAS_TABLE = `
  CREATE TABLE IF NOT EXISTS para_areas (
    id TEXT PRIMARY KEY, name TEXT, slug TEXT, status TEXT DEFAULT 'active',
    created_at TEXT, updated_at TEXT
  )`;
const CREATE_RESOURCES_TABLE = `
  CREATE TABLE IF NOT EXISTS para_resources (
    id TEXT PRIMARY KEY, name TEXT, slug TEXT, status TEXT DEFAULT 'active',
    created_at TEXT, updated_at TEXT
  )`;
// Exact memory_edges DDL from src-tauri/src/memory/schema.rs:336-348 (v20).
const CREATE_MEMORY_EDGES_TABLE = `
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
  )`;

function createDb(withEdges = true): any {
  const db = new DatabaseSync(':memory:');
  db.exec(CREATE_PROJECTS_TABLE);
  db.exec(CREATE_AREAS_TABLE);
  db.exec(CREATE_RESOURCES_TABLE);
  if (withEdges) db.exec(CREATE_MEMORY_EDGES_TABLE);
  return db;
}

function seedProject(db: any, id: string, name: string): void {
  db.prepare(
    `INSERT INTO para_projects (id, name, slug, status, created_at, updated_at)
     VALUES (?, ?, ?, 'active', datetime('now'), datetime('now'))`
  ).run(id, name, name.toLowerCase().replace(/\s+/g, '-'));
}
function seedArea(db: any, id: string, name: string): void {
  db.prepare(
    `INSERT INTO para_areas (id, name, slug, status, created_at, updated_at)
     VALUES (?, ?, ?, 'active', datetime('now'), datetime('now'))`
  ).run(id, name, name.toLowerCase().replace(/\s+/g, '-'));
}
function seedResource(db: any, id: string, name: string): void {
  db.prepare(
    `INSERT INTO para_resources (id, name, slug, status, created_at, updated_at)
     VALUES (?, ?, ?, 'active', datetime('now'), datetime('now'))`
  ).run(id, name, name.toLowerCase().replace(/\s+/g, '-'));
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('VAL-011 — CLI linkEntities mirrors memory_edges (one link writer)', () => {
  let db: any;

  beforeEach(() => {
    db = createDb();
    vi.clearAllMocks();
  });

  it('resource->project link produces a memory_edges row identical to the frontend shape', () => {
    seedProject(db, 'proj_abc123def4', 'My Project');
    seedResource(db, 'res_xyz789ghij', 'My Resource');

    mod.linkEntities(db, { fromId: 'res_xyz789ghij', toId: 'proj_abc123def4' });

    // Junction row present (back-compat sibling readers).
    const junction = db.prepare(
      'SELECT * FROM para_resource_projects WHERE resource_id = ? AND project_id = ?'
    ).get('res_xyz789ghij', 'proj_abc123def4');
    expect(junction).toBeTruthy();

    // memory_edges mirror present — matches the frontend's upsertStructuralEdge shape.
    const edge = db.prepare(
      'SELECT * FROM memory_edges WHERE from_id = ? AND to_id = ? AND edge_type = ?'
    ).get('res_xyz789ghij', 'proj_abc123def4', 'uses');
    expect(edge).toBeTruthy();
    expect(edge.from_id).toBe('res_xyz789ghij'); // resource is FROM
    expect(edge.to_id).toBe('proj_abc123def4');
    expect(edge.edge_type).toBe('uses'); // resource->project
    expect(edge.strength).toBe(0.5);
    expect(edge.source).toBe('user'); // explicit CLI link
    expect(edge.created_at).toBeTruthy();
    expect(edge.updated_at).toBeTruthy();
  });

  it('resource->area link produces a "references" memory_edges row with resource as from_id', () => {
    seedArea(db, 'area_abc123def4', 'My Area');
    seedResource(db, 'res_xyz789ghij', 'My Resource');

    // fromId is the AREA here — direction in the edge must still be resource->area.
    mod.linkEntities(db, { fromId: 'area_abc123def4', toId: 'res_xyz789ghij' });

    const edge = db.prepare(
      'SELECT * FROM memory_edges WHERE from_id = ? AND to_id = ? AND edge_type = ?'
    ).get('res_xyz789ghij', 'area_abc123def4', 'references');
    expect(edge).toBeTruthy();
    expect(edge.from_id).toBe('res_xyz789ghij'); // resource is FROM regardless of arg order
    expect(edge.to_id).toBe('area_abc123def4');
    expect(edge.edge_type).toBe('references'); // resource->area
    expect(edge.strength).toBe(0.5);
    expect(edge.source).toBe('user');
  });

  it('re-linking the same pair upserts (no duplicate edge row)', () => {
    seedProject(db, 'proj_abc123def4', 'My Project');
    seedResource(db, 'res_xyz789ghij', 'My Resource');

    mod.linkEntities(db, { fromId: 'res_xyz789ghij', toId: 'proj_abc123def4' });
    mod.linkEntities(db, { fromId: 'proj_abc123def4', toId: 'res_xyz789ghij' });

    const rows = db.prepare(
      'SELECT COUNT(*) AS cnt FROM memory_edges WHERE from_id = ? AND to_id = ? AND edge_type = ?'
    ).get('res_xyz789ghij', 'proj_abc123def4', 'uses');
    expect(rows.cnt).toBe(1);
  });

  it('tolerates a missing memory_edges table (pre-v20 / minimal DB) — junction write still succeeds', () => {
    db = createDb(/* withEdges */ false);
    seedProject(db, 'proj_abc123def4', 'My Project');
    seedResource(db, 'res_xyz789ghij', 'My Resource');

    expect(() =>
      mod.linkEntities(db, { fromId: 'res_xyz789ghij', toId: 'proj_abc123def4' })
    ).not.toThrow();

    const junction = db.prepare(
      'SELECT * FROM para_resource_projects WHERE resource_id = ? AND project_id = ?'
    ).get('res_xyz789ghij', 'proj_abc123def4');
    expect(junction).toBeTruthy();
  });
});
