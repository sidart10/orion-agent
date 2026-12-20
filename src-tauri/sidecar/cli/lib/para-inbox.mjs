/**
 * PARA Inbox & Link Operations
 *
 * Direct SQLite + filesystem operations for inbox management and entity linking.
 * Counterpart to para-write.mjs (task ops). Replicates the logic from
 * Rust handle_add_to_inbox / handle_process_inbox / handle_link_entities.
 *
 * All functions accept a DatabaseSync instance as the first argument
 * (dependency injection for testability).
 */

import { join, basename } from 'path';
import { existsSync, mkdirSync, writeFileSync, renameSync } from 'fs';
import { stringify as stringifyYaml } from 'yaml';
import { toSlug, generateId } from '../../para/constants.mjs';
import { findEntityBySlugCli } from './para-entity.mjs';
import { upsertStructuralEdge } from '../../para/structural-edges.mjs';

// ---------------------------------------------------------------------------
// ensureJunctionSchema — Phase-2 2a junction-DDL reconcile
// ---------------------------------------------------------------------------

/**
 * Ensure the resource<->project / resource<->area junction tables exist with the
 * UNION column set ({@link source}/{@link last_synced_at} from migration 0013 AND
 * the CLI's {@link relationship}) and heal any pre-existing divergent table by
 * adding the missing columns. Non-destructive (never drops/recreates); COLUMN
 * parity only — the FK is intentionally omitted (FK/cascade parity is Phase-2 2f,
 * and migration 0013 already created the FK-bearing table first on real DBs).
 *
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function ensureJunctionSchema(db) {
  // 1. Tables (fresh tables born with the full union column set).
  db.exec(`CREATE TABLE IF NOT EXISTS para_resource_projects (
    resource_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'yaml',
    last_synced_at TEXT,
    relationship TEXT DEFAULT 'related',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (resource_id, project_id)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS para_resource_areas (
    resource_id TEXT NOT NULL,
    area_id TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'yaml',
    last_synced_at TEXT,
    relationship TEXT DEFAULT 'related',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (resource_id, area_id)
  )`);
  // 2. Columns — heal a pre-existing divergent table BEFORE the source index is
  //    created (a legacy `{relationship}` table has no `source` column yet).
  ensureJunctionColumns(db, 'para_resource_projects');
  ensureJunctionColumns(db, 'para_resource_areas');
  // 3. Indexes (now `source` is guaranteed present on both tables).
  db.exec(`CREATE INDEX IF NOT EXISTS idx_res_proj_resource ON para_resource_projects(resource_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_res_proj_project ON para_resource_projects(project_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_res_proj_source ON para_resource_projects(source)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_res_area_resource ON para_resource_areas(resource_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_res_area_area ON para_resource_areas(area_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_res_area_source ON para_resource_areas(source)`);
}

/**
 * Add any of {source, last_synced_at, relationship} missing from an existing
 * junction table. Each ALTER is guarded — a concurrent ALTER from another
 * process (Rust registry / frontend share this orion.db) may add it first.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} table
 */
function ensureJunctionColumns(db, table) {
  const existing = new Set(
    db.prepare(`PRAGMA table_info(${table})`).all().map((r) => r.name),
  );
  const adds = [
    ['source', "ADD COLUMN source TEXT NOT NULL DEFAULT 'yaml'"],
    ['last_synced_at', 'ADD COLUMN last_synced_at TEXT'],
    ['relationship', "ADD COLUMN relationship TEXT DEFAULT 'related'"],
  ];
  for (const [col, ddl] of adds) {
    if (existing.has(col)) continue;
    try {
      db.exec(`ALTER TABLE ${table} ${ddl}`);
    } catch {
      /* concurrent ALTER from another process already added it */
    }
  }
}

// ---------------------------------------------------------------------------
// addToInbox
// ---------------------------------------------------------------------------

/**
 * Add a new item to the PARA Inbox (filesystem + DB).
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {object} opts
 * @param {string|null} opts.vaultRoot - Vault root directory (null = no vault)
 * @param {string} opts.type - Inbox item type (task, note, idea, reference, capture)
 * @param {string} opts.content - Item content (markdown body)
 * @param {string} [opts.title] - Display title (derived from content if omitted)
 * @param {string} [opts.source='conversation'] - Source of the item
 * @param {number} [opts.priorityScore] - Priority score (integer)
 * @returns {{ id: string, filename: string, path: string, type: string }}
 */
export function addToInbox(db, { vaultRoot, type, content, title, source, priorityScore }) {
  if (!vaultRoot) {
    throw new Error('Cannot add to inbox: no active vault. Sign in first.');
  }

  const inboxDir = join(vaultRoot, 'Inbox');
  mkdirSync(inboxDir, { recursive: true });

  const id = generateId('inbox_');
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const displayTitle = title || content.split('\n')[0].slice(0, 60).replace(/[^a-zA-Z0-9 -]/g, '');
  const slug = toSlug(displayTitle);
  const filename = `${timestamp}-${type}-${slug}.md`;
  const filePath = join(inboxDir, filename);

  // Build YAML frontmatter
  const frontmatter = {
    id,
    type,
    ...(source ? { source } : {}),
    ...(priorityScore != null ? { priority_score: priorityScore } : {}),
    created_at: new Date().toISOString(),
  };
  const fileContent = `---\n${stringifyYaml(frontmatter)}---\n\n${content}\n`;

  writeFileSync(filePath, fileContent, 'utf-8');

  // DB INSERT (matches Rust SQL)
  const now = new Date().toISOString();
  const metadata = JSON.stringify({ title: displayTitle });
  const stmt = db.prepare(
    `INSERT OR REPLACE INTO para_inbox_items
     (id, type, source, priority_score, processed, path, metadata, created_at, updated_at)
     VALUES (?, ?, ?, ?, 0, ?, ?,
             COALESCE((SELECT created_at FROM para_inbox_items WHERE id = ?), ?),
             ?)`
  );
  stmt.run(
    id, type, source || 'conversation', priorityScore ?? null,
    filePath, metadata, id, now, now,
  );

  return { id, filename, path: filePath, type };
}

// ---------------------------------------------------------------------------
// processInboxItem
// ---------------------------------------------------------------------------

/**
 * Process (mark as done) an inbox item, optionally filing it to a PARA entity.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {object} opts
 * @param {string} opts.vaultRoot - Vault root directory
 * @param {string} opts.itemId - Inbox item ID
 * @param {string} [opts.targetEntitySlug] - Target entity slug to file the item into
 * @returns {{ ok: boolean, id: string, processed: boolean, filedTo?: string }}
 */
export function processInboxItem(db, { vaultRoot, itemId, targetEntitySlug }) {
  // Fetch the item to get its path
  const row = db.prepare('SELECT path FROM para_inbox_items WHERE id = ?').get(itemId);
  if (!row) {
    throw new Error(`No inbox item found with id: ${itemId}`);
  }
  const itemPath = row.path;

  // Mark as processed
  db.prepare(
    "UPDATE para_inbox_items SET processed = 1, updated_at = datetime('now') WHERE id = ?"
  ).run(itemId);

  const result = { ok: true, id: itemId, processed: true };

  // If target entity provided and file exists, move it
  if (targetEntitySlug && itemPath && existsSync(itemPath)) {
    const { entityDir } = findEntityBySlugCli(targetEntitySlug, vaultRoot);
    const filename = basename(itemPath);
    const targetDir = join(entityDir, 'inbox');
    const targetPath = join(targetDir, filename);
    mkdirSync(targetDir, { recursive: true });
    renameSync(itemPath, targetPath);
    result.filedTo = targetEntitySlug;
  }

  return result;
}

// ---------------------------------------------------------------------------
// linkEntities
// ---------------------------------------------------------------------------

/**
 * Determine entity type from an ID prefix.
 * @param {string} id
 * @returns {string} 'project' | 'area' | 'resource'
 */
function entityTypeFromId(id) {
  if (id.startsWith('proj_')) return 'project';
  if (id.startsWith('area_')) return 'area';
  if (id.startsWith('res_')) return 'resource';
  throw new Error(`Cannot determine entity type from id: ${id}`);
}

/**
 * Validate that the link pair is supported.
 * Only resource<->project and resource<->area are allowed.
 * @param {string} fromType
 * @param {string} toType
 * @returns {string} 'resource_project' | 'resource_area'
 */
function validateLinkPair(fromType, toType) {
  const pair = [fromType, toType].sort().join('_');
  if (pair === 'project_resource') return 'resource_project';
  if (pair === 'area_resource') return 'resource_area';
  throw new Error(
    `Unsupported link: ${fromType} <-> ${toType}. Only resource<->project and resource<->area links are supported.`
  );
}

/**
 * Get the DB table name for an entity type.
 * Returns a hardcoded string from a map — safe for SQL interpolation.
 * @param {string} type
 * @returns {string}
 */
function entityTable(type) {
  const tables = {
    project: 'para_projects',
    area: 'para_areas',
    resource: 'para_resources',
  };
  return tables[type];
}

/**
 * Link two PARA entities (pure DB, no filesystem).
 * Replicates Rust handle_link_entities logic.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {object} opts
 * @param {string} opts.fromId - First entity ID
 * @param {string} opts.toId - Second entity ID
 * @param {string} [opts.relationship='related'] - Relationship label
 * @returns {{ fromId: string, toId: string, relationship: string, linkType: string }}
 */
export function linkEntities(db, { fromId, toId, relationship }) {
  const fromType = entityTypeFromId(fromId);
  const toType = entityTypeFromId(toId);
  const linkType = validateLinkPair(fromType, toType);

  // Validate both entities exist
  const fromTable = entityTable(fromType);
  const toTable = entityTable(toType);

  const fromCount = db.prepare(`SELECT COUNT(*) as cnt FROM ${fromTable} WHERE id = ?`).get(fromId);
  if (!fromCount || fromCount.cnt === 0) {
    throw new Error(`Entity not found in ${fromTable}: ${fromId}`);
  }

  const toCount = db.prepare(`SELECT COUNT(*) as cnt FROM ${toTable} WHERE id = ?`).get(toId);
  if (!toCount || toCount.cnt === 0) {
    throw new Error(`Entity not found in ${toTable}: ${toId}`);
  }

  // Ensure junction tables exist with the UNION column set + heal any divergent
  // table by ADD COLUMN (non-destructive). Phase-2 2a — reconciles the frontend
  // (`source`/`last_synced_at`) and CLI (`relationship`) shapes on a shared DB.
  ensureJunctionSchema(db);

  const rel = relationship || 'related';

  if (linkType === 'resource_project') {
    const [resourceId, projectId] = fromType === 'resource' ? [fromId, toId] : [toId, fromId];
    db.prepare(
      `INSERT OR REPLACE INTO para_resource_projects
       (resource_id, project_id, relationship, created_at)
       VALUES (?, ?, ?,
               COALESCE((SELECT created_at FROM para_resource_projects
                         WHERE resource_id = ? AND project_id = ?),
                        datetime('now')))`
    ).run(resourceId, projectId, rel, resourceId, projectId);
    // Phase-2 2g — mirror into memory_edges so the link is graph-visible.
    // IDENTICAL in shape to the frontend's upsertStructuralEdge (VAL-011):
    // resource is FROM, edge_type 'uses', explicit CLI link => source 'user'.
    upsertStructuralEdge(db, resourceId, projectId, 'uses', 'user');
  } else if (linkType === 'resource_area') {
    const [resourceId, areaId] = fromType === 'resource' ? [fromId, toId] : [toId, fromId];
    db.prepare(
      `INSERT OR REPLACE INTO para_resource_areas
       (resource_id, area_id, relationship, created_at)
       VALUES (?, ?, ?,
               COALESCE((SELECT created_at FROM para_resource_areas
                         WHERE resource_id = ? AND area_id = ?),
                        datetime('now')))`
    ).run(resourceId, areaId, rel, resourceId, areaId);
    // Phase-2 2g — mirror into memory_edges (resource is FROM, edge_type
    // 'references', explicit CLI link => source 'user'). Matches relations.ts.
    upsertStructuralEdge(db, resourceId, areaId, 'references', 'user');
  }

  return { fromId, toId, relationship: rel, linkType };
}
