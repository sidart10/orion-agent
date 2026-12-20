/**
 * PARA Relation Queries
 *
 * Junction-based queries and link/unlink operations for resource-project/area relationships.
 */

import { db } from '@/db';
import type { ParaProject, ParaArea, ParaInboxItem } from '@/db/schema';
import { logger } from '@/lib/logger';
import type { ParaResource } from './resources';

// =============================================================================
// Junction schema reconcile (Phase 2 — 2a)
// =============================================================================

/**
 * Ensure the resource<->project / resource<->area junction tables carry the
 * UNION column set ({@link source}/`last_synced_at` written here AND the CLI's
 * `relationship`), so neither the frontend nor the Rust/JS link paths hit a
 * "no such column" error on the shared orion.db.
 *
 * The three historical creation paths (migration 0013 `{source}`, Rust/JS
 * `{relationship}`) diverged; on a DB where the `{relationship}` table
 * pre-existed 0013's `CREATE IF NOT EXISTS`, the frontend's `source` writes
 * threw and its reads silently returned `[]`. This heals it via idempotent,
 * NON-DESTRUCTIVE `ALTER ADD COLUMN` (COLUMN parity only — FK/cascade is 2f).
 *
 * Idempotent + cheap after the first call (module-scoped guard).
 */
let junctionSchemaEnsured = false;
export async function ensureJunctionSchema(force = false): Promise<void> {
  if (junctionSchemaEnsured && !force) return;
  for (const table of ['para_resource_projects', 'para_resource_areas'] as const) {
    try {
      const cols = await db.select<{ name: string }>(`PRAGMA table_info(${table})`);
      const have = new Set(cols.map((c) => c.name));
      const adds: Array<[string, string]> = [
        ['source', `ALTER TABLE ${table} ADD COLUMN source TEXT NOT NULL DEFAULT 'yaml'`],
        ['last_synced_at', `ALTER TABLE ${table} ADD COLUMN last_synced_at TEXT`],
        ['relationship', `ALTER TABLE ${table} ADD COLUMN relationship TEXT DEFAULT 'related'`],
      ];
      for (const [col, ddl] of adds) {
        if (have.has(col)) continue;
        try {
          await db.execute(ddl);
        } catch {
          /* concurrent ALTER from the Rust/JS path already added it */
        }
      }
    } catch (error) {
      logger.error(`[PARA] ensureJunctionSchema(${table}) failed:`, error);
    }
  }
  junctionSchemaEnsured = true;
}

// =============================================================================
// Junction-Based Queries (Phase 2 — requires Migration 0013)
// =============================================================================

/** Get resources linked to a project (via junction table) */
export async function getResourcesForProject(projectId: string): Promise<ParaResource[]> {
  try {
    return await db.select<ParaResource>(
      `SELECT r.* FROM para_resources r
       JOIN para_resource_projects rp ON r.id = rp.resource_id
       WHERE rp.project_id = ?`,
      [projectId]
    );
  } catch (error) {
    logger.error(`[PARA] Failed to fetch resources for project ${projectId}:`, error);
    return [];
  }
}

/** Get resources linked to an area (via junction table) */
export async function getResourcesForArea(areaId: string): Promise<ParaResource[]> {
  try {
    return await db.select<ParaResource>(
      `SELECT r.* FROM para_resources r
       JOIN para_resource_areas ra ON r.id = ra.resource_id
       WHERE ra.area_id = ?`,
      [areaId]
    );
  } catch (error) {
    logger.error(`[PARA] Failed to fetch resources for area ${areaId}:`, error);
    return [];
  }
}

/** Reverse lookup: get projects linked to a resource */
export async function getProjectsForResource(resourceId: string): Promise<ParaProject[]> {
  try {
    return await db.select<ParaProject>(
      `SELECT p.* FROM para_projects p
       JOIN para_resource_projects rp ON p.id = rp.project_id
       WHERE rp.resource_id = ?`,
      [resourceId]
    );
  } catch (error) {
    logger.error(`[PARA] Failed to fetch projects for resource ${resourceId}:`, error);
    return [];
  }
}

/** Reverse lookup: get areas linked to a resource */
export async function getAreasForResource(resourceId: string): Promise<ParaArea[]> {
  try {
    return await db.select<ParaArea>(
      `SELECT a.* FROM para_areas a
       JOIN para_resource_areas ra ON a.id = ra.area_id
       WHERE ra.resource_id = ?`,
      [resourceId]
    );
  } catch (error) {
    logger.error(`[PARA] Failed to fetch areas for resource ${resourceId}:`, error);
    return [];
  }
}

/** Get inbox items targeting a specific project */
export async function getInboxItemsForProject(projectId: string): Promise<ParaInboxItem[]> {
  try {
    return await db.select<ParaInboxItem>(
      `SELECT * FROM para_inbox_items WHERE target_project_id = ?`,
      [projectId]
    );
  } catch (error) {
    logger.error(`[PARA] Failed to fetch inbox items for project ${projectId}:`, error);
    return [];
  }
}

/** Get inbox items targeting a specific area */
export async function getInboxItemsForArea(areaId: string): Promise<ParaInboxItem[]> {
  try {
    return await db.select<ParaInboxItem>(
      `SELECT * FROM para_inbox_items WHERE target_area_id = ?`,
      [areaId]
    );
  } catch (error) {
    logger.error(`[PARA] Failed to fetch inbox items for area ${areaId}:`, error);
    return [];
  }
}

// =============================================================================
// Link/Unlink Operations (source-aware)
// =============================================================================

// Phase-2 2g — every structural link is ALSO an edge in the unified store.
// The junction stays (back-compat for sibling readers); `getEntityRelations`
// now reads these edges. Non-fatal: the junction write is primary.

/** Upsert the structural `memory_edges` mirror of a junction link (2g). */
async function upsertStructuralEdge(
  fromId: string, toId: string, edgeType: 'uses' | 'references', source: 'yaml' | 'user'
): Promise<void> {
  // LinkMeta 'yaml' ↔ edge 'yaml_sync' (auto-synced); 'user' ↔ 'user' (explicit, unlinkable).
  const edgeSource = source === 'yaml' ? 'yaml_sync' : 'user';
  const now = new Date().toISOString();
  try {
    await db.execute(
      `INSERT INTO memory_edges (from_id, to_id, edge_type, strength, source, created_at, updated_at)
       VALUES (?, ?, ?, 0.5, ?, ?, ?)
       ON CONFLICT(from_id, to_id, edge_type) DO UPDATE SET
         strength = excluded.strength, source = excluded.source, updated_at = excluded.updated_at`,
      [fromId, toId, edgeType, edgeSource, now, now]
    );
  } catch (error) {
    logger.error(`[PARA] structural edge upsert ${fromId}->${toId} (${edgeType}) failed (non-fatal):`, error);
  }
}

/** Delete the structural `memory_edges` mirror when a junction link is removed (2g). */
async function deleteStructuralEdge(
  fromId: string, toId: string, edgeType: 'uses' | 'references'
): Promise<void> {
  try {
    await db.execute(
      `DELETE FROM memory_edges WHERE from_id = ? AND to_id = ? AND edge_type = ?`,
      [fromId, toId, edgeType]
    );
  } catch (error) {
    logger.error(`[PARA] structural edge delete ${fromId}->${toId} (${edgeType}) failed (non-fatal):`, error);
  }
}

/** Link a resource to a project */
export async function linkResourceToProject(
  resourceId: string, projectId: string, source: 'yaml' | 'user' = 'user'
): Promise<void> {
  const now = new Date().toISOString();
  await db.execute(
    `INSERT OR IGNORE INTO para_resource_projects (resource_id, project_id, source, last_synced_at, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    [resourceId, projectId, source, source === 'yaml' ? now : null, now]
  );
  await upsertStructuralEdge(resourceId, projectId, 'uses', source);
}

/** Unlink a resource from a project */
export async function unlinkResourceFromProject(resourceId: string, projectId: string): Promise<void> {
  await db.execute(
    `DELETE FROM para_resource_projects WHERE resource_id = ? AND project_id = ?`,
    [resourceId, projectId]
  );
  await deleteStructuralEdge(resourceId, projectId, 'uses');
}

/** Link a resource to an area */
export async function linkResourceToArea(
  resourceId: string, areaId: string, source: 'yaml' | 'user' = 'user'
): Promise<void> {
  const now = new Date().toISOString();
  await db.execute(
    `INSERT OR IGNORE INTO para_resource_areas (resource_id, area_id, source, last_synced_at, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    [resourceId, areaId, source, source === 'yaml' ? now : null, now]
  );
  await upsertStructuralEdge(resourceId, areaId, 'references', source);
}

/** Unlink a resource from an area */
export async function unlinkResourceFromArea(resourceId: string, areaId: string): Promise<void> {
  await db.execute(
    `DELETE FROM para_resource_areas WHERE resource_id = ? AND area_id = ?`,
    [resourceId, areaId]
  );
  await deleteStructuralEdge(resourceId, areaId, 'references');
}
