/**
 * PARA Aggregate / Dashboard Queries
 *
 * Summary queries for areas and projects, plus metadata parsing.
 */

import { db } from '@/db';
import type { ParaProject, ParaArea, ParaInboxItem } from '@/db/schema';
import { logger } from '@/lib/logger';
import { z } from 'zod';
import type { ParaResource } from './resources';
import { getAreaById } from './areas';
import { getProjectById, getProjectsByArea } from './projects';
import { getResourcesForArea, getResourcesForProject, getInboxItemsForProject } from './relations';

// =============================================================================
// Aggregate / Dashboard Queries (Phase 3)
// =============================================================================

/** Full area summary with counts */
export interface AreaSummary {
  area: ParaArea;
  projectCount: number;
  activeProjects: ParaProject[];
  resourceCount: number;
  pendingInboxCount: number;
}

/** Get a complete area summary */
export async function getAreaSummary(areaId: string): Promise<AreaSummary | null> {
  try {
    const area = await getAreaById(areaId);
    if (!area) return null;

    const activeProjects = await getProjectsByArea(areaId);
    const [projectCountResult] = await db.select<{ count: number }>(
      `SELECT COUNT(*) as count FROM para_projects WHERE area_id = ?`, [areaId]
    );
    const resources = await getResourcesForArea(areaId);
    const [inboxResult] = await db.select<{ count: number }>(
      `SELECT COUNT(*) as count FROM para_inbox_items WHERE target_area_id = ? AND processed = 0`,
      [areaId]
    );

    return {
      area,
      projectCount: projectCountResult?.count ?? 0,
      activeProjects,
      resourceCount: resources.length,
      pendingInboxCount: inboxResult?.count ?? 0,
    };
  } catch (error) {
    logger.error(`[PARA] Failed to fetch area summary ${areaId}:`, error);
    return null;
  }
}

/** Full project summary with relations */
export interface ProjectSummary {
  project: ParaProject;
  area: ParaArea | null;
  resources: ParaResource[];
  conversationCount: number;
  pendingInboxItems: ParaInboxItem[];
}

/** Get a complete project summary */
export async function getProjectSummary(projectId: string): Promise<ProjectSummary | null> {
  try {
    const project = await getProjectById(projectId);
    if (!project) return null;

    const area = project.areaId ? await getAreaById(project.areaId) : null;
    const resources = await getResourcesForProject(projectId);
    const [convResult] = await db.select<{ count: number }>(
      `SELECT COUNT(*) as count FROM conversations WHERE project_id = ?`, [projectId]
    );
    const pendingInboxItems = await getInboxItemsForProject(projectId);

    return {
      project,
      area,
      resources,
      conversationCount: convResult?.count ?? 0,
      pendingInboxItems: pendingInboxItems.filter(i => !i.processed),
    };
  } catch (error) {
    logger.error(`[PARA] Failed to fetch project summary ${projectId}:`, error);
    return null;
  }
}

/** Find resources not linked to any project or area */
export async function getOrphanedResources(): Promise<ParaResource[]> {
  try {
    return await db.select<ParaResource>(
      `SELECT r.* FROM para_resources r
       WHERE r.id NOT IN (SELECT resource_id FROM para_resource_projects)
       AND r.id NOT IN (SELECT resource_id FROM para_resource_areas)
       ORDER BY r.updated_at DESC`
    );
  } catch (error) {
    logger.error('[PARA] Failed to fetch orphaned resources:', error);
    return [];
  }
}

/** Get conversations linked to a project */
export async function getConversationsForProject(
  projectId: string
): Promise<{ id: string; title: string; startedAt: string }[]> {
  try {
    return await db.select<{ id: string; title: string; startedAt: string }>(
      `SELECT id, title, started_at as startedAt FROM conversations WHERE project_id = ? ORDER BY started_at DESC`,
      [projectId]
    );
  } catch (error) {
    logger.error(`[PARA] Failed to fetch conversations for project ${projectId}:`, error);
    return [];
  }
}

// =============================================================================
// Metadata Parsing Helpers (Phase 3)
// =============================================================================

const ProjectMetadataSchema = z.object({
  tags: z.array(z.string()).optional(),
  stakeholders: z.array(z.union([z.string(), z.object({}).passthrough()])).optional(),
  slug: z.string().optional(),
}).passthrough();

type ProjectMetadata = z.infer<typeof ProjectMetadataSchema>;

/** Parse project metadata JSON safely */
export function parseProjectMetadata(raw: string | null): ProjectMetadata {
  if (!raw) return {};
  try {
    return ProjectMetadataSchema.parse(JSON.parse(raw));
  } catch {
    return {};
  }
}
