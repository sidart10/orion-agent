/**
 * PARA Project Queries
 *
 * Project CRUD, status-filtered, and cross-entity queries.
 */

import { db } from '@/db';
import type { ParaProject } from '@/db/schema';
import { logger } from '@/lib/logger';

/** Project with joined area name */
export interface ProjectWithArea extends ParaProject {
  areaName: string | null;
}

/**
 * Get all active projects ordered by updatedAt DESC
 *
 * Used by the project dropdown to show available projects.
 * Returns empty array on error for graceful degradation.
 *
 * @returns Array of active ParaProject objects, most recently updated first
 */
export async function getActiveProjects(): Promise<ParaProject[]> {
  logger.debug('[PARA] getActiveProjects: querying para_projects WHERE status=active');
  try {
    const results = await db.select<ParaProject>(
      `SELECT * FROM para_projects WHERE status = ? ORDER BY updated_at DESC`,
      ['active']
    );
    logger.debug(`[PARA] getActiveProjects: found ${results.length} active projects`);
    return results;
  } catch (error) {
    logger.error('[PARA] Failed to fetch active projects - error:', error);
    return [];
  }
}

/** Active project with its open-task count + a single "hot" flag. */
export interface ProjectWithOpenCount extends ParaProject {
  openCount: number;
  hot: boolean;
}

/**
 * Active projects with their open-task counts, for the Command Center
 * "Active projects" rail.
 *
 * Open = human-actionable, non-archived tasks (status IN the actionable set:
 * todo / in_progress / planned / queued / paused). One grouped LEFT JOIN +
 * GROUP BY (no N+1). The status filter lives in the JOIN condition so a
 * project with zero open tasks still appears (openCount 0).
 *
 * Ordered by openCount DESC then updatedAt DESC. The single project with the
 * highest openCount > 0 is flagged hot=true (none if every project is empty).
 * Degrades to [] on error.
 *
 * @param limit - Maximum number of projects to return (default 6)
 */
export async function getActiveProjectsWithOpenCounts(
  limit = 6
): Promise<ProjectWithOpenCount[]> {
  try {
    const rows = await db.select<ParaProject & { openCount: number }>(
      `SELECT p.*, COUNT(t.id) AS open_count
       FROM para_projects p
       LEFT JOIN para_tasks t
         ON t.project_id = p.id
         AND t.is_archived = 0
         AND t.status IN ('todo','queued','in_progress','blocked')
       WHERE p.status = 'active'
       GROUP BY p.id
       ORDER BY open_count DESC, p.updated_at DESC
       LIMIT ?`,
      [limit]
    );

    // hot = the single highest open count (> 0). Rows are already ordered by
    // open_count DESC, so the first row wins when it has open work.
    return rows.map((row, i) => ({
      ...row,
      openCount: row.openCount ?? 0,
      hot: i === 0 && (row.openCount ?? 0) > 0,
    }));
  } catch (error) {
    logger.error('[PARA] Failed to fetch active projects with open counts:', error);
    return [];
  }
}

/**
 * Get a single project by ID
 *
 * Used when loading project details from stored projectId.
 * Returns null if not found or on error.
 *
 * @param id - Project ID (e.g., 'proj_abc123')
 * @returns ParaProject object or null if not found
 */
export async function getProjectById(id: string): Promise<ParaProject | null> {
  try {
    const results = await db.select<ParaProject>(
      `SELECT * FROM para_projects WHERE id = ?`,
      [id]
    );
    return results[0] ?? null;
  } catch (error) {
    logger.error(`[PARA] Failed to fetch project ${id} - error:`, error);
    return null;
  }
}

/**
 * Find a project by filesystem path
 *
 * Used when determining project from file context.
 * Returns null if not found or on error.
 *
 * @param path - Filesystem path (e.g., 'Orion/projects/website-redesign')
 * @returns ParaProject object or null if not found
 */
export async function findProjectByPath(path: string): Promise<ParaProject | null> {
  try {
    const results = await db.select<ParaProject>(
      `SELECT * FROM para_projects WHERE path = ?`,
      [path]
    );
    return results[0] ?? null;
  } catch (error) {
    logger.error(`[PARA] Failed to find project by path ${path} - error:`, error);
    return null;
  }
}

/** Get ALL projects regardless of status, ordered by updatedAt DESC */
export async function getAllProjects(): Promise<ParaProject[]> {
  try {
    return await db.select<ParaProject>(
      `SELECT * FROM para_projects ORDER BY updated_at DESC`
    );
  } catch (error) {
    logger.error('[PARA] Failed to fetch all projects:', error);
    return [];
  }
}

/** Get projects by specific status */
export async function getProjectsByStatus(
  status: 'active' | 'paused' | 'completed' | 'cancelled' | 'archived'
): Promise<ParaProject[]> {
  try {
    return await db.select<ParaProject>(
      `SELECT * FROM para_projects WHERE status = ? ORDER BY updated_at DESC`,
      [status]
    );
  } catch (error) {
    logger.error(`[PARA] Failed to fetch projects by status ${status}:`, error);
    return [];
  }
}

/** Get all projects belonging to a specific area */
export async function getProjectsByArea(areaId: string): Promise<ParaProject[]> {
  try {
    return await db.select<ParaProject>(
      `SELECT * FROM para_projects WHERE area_id = ? ORDER BY updated_at DESC`,
      [areaId]
    );
  } catch (error) {
    logger.error(`[PARA] Failed to fetch projects for area ${areaId}:`, error);
    return [];
  }
}

/** Get a project with its area name via LEFT JOIN */
export async function getProjectWithArea(projectId: string): Promise<ProjectWithArea | null> {
  try {
    const results = await db.select<ProjectWithArea>(
      `SELECT p.*, a.name as areaName
       FROM para_projects p
       LEFT JOIN para_areas a ON p.area_id = a.id
       WHERE p.id = ?`,
      [projectId]
    );
    return results[0] ?? null;
  } catch (error) {
    logger.error(`[PARA] Failed to fetch project with area ${projectId}:`, error);
    return null;
  }
}

/** Get projects that have no area assigned */
export async function getProjectsWithoutArea(): Promise<ParaProject[]> {
  try {
    return await db.select<ParaProject>(
      `SELECT * FROM para_projects WHERE area_id IS NULL AND status = 'active' ORDER BY updated_at DESC`
    );
  } catch (error) {
    logger.error('[PARA] Failed to fetch projects without area:', error);
    return [];
  }
}
