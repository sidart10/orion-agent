/**
 * PARA Mutation Operations
 *
 * Upsert, delete, and safe deletion helpers.
 */

import { db } from '@/db';
import { logger } from '@/lib/logger';

// =============================================================================
// Upsert Operations (Phase 4: Database Rebuild)
// =============================================================================

/** Upsert a project to SQLite from parsed _meta.yaml data */
export async function upsertProject(data: {
  id: string;
  name: string;
  status: string;
  priority: string;
  path: string;
  deadline?: string | null;
  areaId?: string | null;
  metadata?: string | null;
  heartbeatCadence?: string | null;
  createdAt: string;
  updatedAt: string;
  externalPath?: string | null;
  externalType?: string | null;
}): Promise<void> {
  const now = new Date().toISOString();
  // Pre-delete stale row with same id but different path (vault migration)
  await db.execute(
    `DELETE FROM para_projects WHERE id = ? AND path != ?`,
    [data.id, data.path]
  );
  await db.execute(
    `INSERT INTO para_projects (id, name, status, priority, path, deadline, area_id, metadata, heartbeat_cadence, created_at, updated_at, synced_at, external_path, external_type)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(path) DO UPDATE SET
       name = excluded.name,
       status = excluded.status,
       priority = excluded.priority,
       deadline = excluded.deadline,
       area_id = excluded.area_id,
       metadata = excluded.metadata,
       heartbeat_cadence = excluded.heartbeat_cadence,
       updated_at = excluded.updated_at,
       synced_at = excluded.synced_at,
       external_path = excluded.external_path,
       external_type = excluded.external_type`,
    [
      data.id,
      data.name,
      data.status,
      data.priority,
      data.path,
      data.deadline ?? null,
      data.areaId ?? null,
      data.metadata ?? null,
      data.heartbeatCadence ?? null,
      data.createdAt,
      data.updatedAt,
      now,
      data.externalPath ?? null,
      data.externalType ?? null,
    ]
  );
}

/** Upsert an area to SQLite from parsed _meta.yaml data */
export async function upsertArea(data: {
  id: string;
  name: string;
  status: string;
  path: string;
  reviewCadence?: string | null;
  heartbeatCadence?: string | null;
  metadata?: string | null;
  createdAt: string;
  updatedAt: string;
}): Promise<void> {
  const now = new Date().toISOString();
  // Pre-delete stale row with same id but different path (vault migration)
  await db.execute(
    `DELETE FROM para_areas WHERE id = ? AND path != ?`,
    [data.id, data.path]
  );
  await db.execute(
    `INSERT INTO para_areas (id, name, status, path, review_cadence, heartbeat_cadence, metadata, created_at, updated_at, synced_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(path) DO UPDATE SET
       name = excluded.name,
       status = excluded.status,
       review_cadence = excluded.review_cadence,
       heartbeat_cadence = excluded.heartbeat_cadence,
       metadata = excluded.metadata,
       updated_at = excluded.updated_at,
       synced_at = excluded.synced_at`,
    [
      data.id,
      data.name,
      data.status,
      data.path,
      data.reviewCadence ?? null,
      data.heartbeatCadence ?? null,
      data.metadata ?? null,
      data.createdAt,
      data.updatedAt,
      now,
    ]
  );
}

/** Get all project paths in SQLite (for orphan detection) */
export async function getAllProjectPaths(): Promise<string[]> {
  try {
    const rows = await db.select<{ path: string }>(
      `SELECT path FROM para_projects`
    );
    return rows.map(r => r.path);
  } catch (error) {
    logger.error('[PARA] Failed to fetch project paths:', error);
    return [];
  }
}

/** Get all area paths in SQLite (for orphan detection) */
export async function getAllAreaPaths(): Promise<string[]> {
  try {
    const rows = await db.select<{ path: string }>(
      `SELECT path FROM para_areas`
    );
    return rows.map(r => r.path);
  } catch (error) {
    logger.error('[PARA] Failed to fetch area paths:', error);
    return [];
  }
}

/** Delete a project row by path (for orphan cleanup) */
export async function deleteProjectByPath(path: string): Promise<void> {
  await db.execute(`DELETE FROM para_projects WHERE path = ?`, [path]);
}

/** Delete an area row by path (for orphan cleanup) */
export async function deleteAreaByPath(path: string): Promise<void> {
  await db.execute(`DELETE FROM para_areas WHERE path = ?`, [path]);
}

// =============================================================================
// Safe Deletion Helpers
// =============================================================================

/** Entity type for deletion checks */
export type EntityType = 'project' | 'area' | 'resource';

/** SECURITY: Table names are compile-time constants, never user input */
const ENTITY_TABLES = {
  project: 'para_projects',
  area: 'para_areas',
  resource: 'para_resources',
} as const;

/**
 * Check if an entity can be safely deleted (no user-created links referencing it).
 * Call before DELETE to avoid RESTRICT FK violation.
 */
export async function canDeleteEntity(
  entityType: EntityType, entityId: string
): Promise<{ canDelete: boolean; blockers: string[] }> {
  const blockers: string[] = [];

  try {
    if (entityType === 'project') {
      const userLinks = await db.select<{ count: number }>(
        `SELECT COUNT(*) as count FROM para_resource_projects WHERE project_id = ? AND source = 'user'`,
        [entityId]
      );
      if (userLinks[0]?.count > 0) {
        blockers.push(`${userLinks[0].count} user-created resource link(s)`);
      }
    }

    if (entityType === 'area') {
      const userLinks = await db.select<{ count: number }>(
        `SELECT COUNT(*) as count FROM para_resource_areas WHERE area_id = ? AND source = 'user'`,
        [entityId]
      );
      if (userLinks[0]?.count > 0) {
        blockers.push(`${userLinks[0].count} user-created resource link(s)`);
      }
      const projects = await db.select<{ count: number }>(
        `SELECT COUNT(*) as count FROM para_projects WHERE area_id = ?`,
        [entityId]
      );
      if (projects[0]?.count > 0) {
        blockers.push(`${projects[0].count} project(s) linked to this area`);
      }
    }

    if (entityType === 'resource') {
      for (const table of ['para_resource_projects', 'para_resource_areas'] as const) {
        const userLinks = await db.select<{ count: number }>(
          `SELECT COUNT(*) as count FROM ${table} WHERE resource_id = ? AND source = 'user'`,
          [entityId]
        );
        if (userLinks[0]?.count > 0) {
          blockers.push(`${userLinks[0].count} user-created link(s) in ${table}`);
        }
      }
    }
  } catch (error) {
    logger.error(`[PARA] canDeleteEntity check failed for ${entityType} ${entityId}:`, error);
    blockers.push('Unable to verify — check failed');
  }

  return { canDelete: blockers.length === 0, blockers };
}

/**
 * Delete an entity and its sync-derived junction rows.
 * Fails if user-created links exist (call canDeleteEntity first).
 */
export async function deleteEntityWithCleanup(
  entityType: EntityType, entityId: string
): Promise<void> {
  const { canDelete, blockers } = await canDeleteEntity(entityType, entityId);
  if (!canDelete) {
    throw new Error(`Cannot delete ${entityType} ${entityId}: ${blockers.join(', ')}`);
  }

  // Remove yaml-sourced junction rows first
  if (entityType === 'resource') {
    await db.execute(`DELETE FROM para_resource_projects WHERE resource_id = ? AND source = 'yaml'`, [entityId]);
    await db.execute(`DELETE FROM para_resource_areas WHERE resource_id = ? AND source = 'yaml'`, [entityId]);
  } else if (entityType === 'project') {
    await db.execute(`DELETE FROM para_resource_projects WHERE project_id = ? AND source = 'yaml'`, [entityId]);
  } else if (entityType === 'area') {
    await db.execute(`DELETE FROM para_resource_areas WHERE area_id = ? AND source = 'yaml'`, [entityId]);
  }

  // Now safe to delete the entity itself
  const table = ENTITY_TABLES[entityType];
  await db.execute(`DELETE FROM ${table} WHERE id = ?`, [entityId]);

  // VAL-012: `memory_edges` has NO foreign key, so the entity's graph edges
  // would dangle after a TRUE-delete. Prune both directions (from_id OR to_id)
  // so zero edges reference the deleted entity. This mirrors the per-delete
  // prune the CLI (para-write.mjs::deleteTask) and Rust (task_invoke.rs
  // ::handle_task_delete) already perform for tasks; here it covers the
  // frontend project/area/resource hard-delete path. ARCHIVE never flows
  // through this function (archival.ts only UPDATEs status), so archived
  // entities keep their edges (AD4). Non-fatal — the one-time dangling-edge
  // prune (memory schema reconcile_orphans, VAL-009) heals any miss.
  try {
    await db.execute(
      `DELETE FROM memory_edges WHERE from_id = ? OR to_id = ?`,
      [entityId, entityId]
    );
  } catch (error) {
    logger.error(
      `[PARA] memory_edges prune for deleted ${entityType} ${entityId} failed (non-fatal):`,
      error
    );
  }
}
