/**
 * PARA Area Queries
 *
 * Area CRUD, status-filtered queries, and archived entities.
 */

import { db } from '@/db';
import type { ParaArea } from '@/db/schema';
import type { ParaProject } from '@/db/schema';
import { logger } from '@/lib/logger';
import { getProjectsByStatus } from './projects';

/** Get all active areas ordered by name */
export async function getActiveAreas(): Promise<ParaArea[]> {
  try {
    return await db.select<ParaArea>(
      `SELECT * FROM para_areas WHERE status = 'active' ORDER BY name ASC`
    );
  } catch (error) {
    logger.error('[PARA] Failed to fetch active areas:', error);
    return [];
  }
}

/** Get a single area by ID */
export async function getAreaById(id: string): Promise<ParaArea | null> {
  try {
    const results = await db.select<ParaArea>(
      `SELECT * FROM para_areas WHERE id = ?`, [id]
    );
    return results[0] ?? null;
  } catch (error) {
    logger.error(`[PARA] Failed to fetch area ${id}:`, error);
    return null;
  }
}

/** Find an area by filesystem path */
export async function findAreaByPath(path: string): Promise<ParaArea | null> {
  try {
    const results = await db.select<ParaArea>(
      `SELECT * FROM para_areas WHERE path = ?`, [path]
    );
    return results[0] ?? null;
  } catch (error) {
    logger.error(`[PARA] Failed to find area by path ${path}:`, error);
    return null;
  }
}

/** Get ALL areas regardless of status, ordered by name ASC */
export async function getAllAreas(): Promise<ParaArea[]> {
  try {
    return await db.select<ParaArea>(
      `SELECT * FROM para_areas ORDER BY name ASC`
    );
  } catch (error) {
    logger.error('[PARA] Failed to fetch all areas:', error);
    return [];
  }
}

/** Get areas by specific status */
export async function getAreasByStatus(
  status: 'active' | 'dormant' | 'archived'
): Promise<ParaArea[]> {
  try {
    return await db.select<ParaArea>(
      `SELECT * FROM para_areas WHERE status = ? ORDER BY name ASC`,
      [status]
    );
  } catch (error) {
    logger.error(`[PARA] Failed to fetch areas by status ${status}:`, error);
    return [];
  }
}

/** Get all archived entities (projects + areas) */
export async function getArchivedEntities(): Promise<{
  projects: ParaProject[];
  areas: ParaArea[];
}> {
  const [projects, areas] = await Promise.all([
    getProjectsByStatus('archived'),
    getAreasByStatus('archived'),
  ]);
  return { projects, areas };
}
