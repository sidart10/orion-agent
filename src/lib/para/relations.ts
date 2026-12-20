/**
 * PARA Relation Management
 * Phase 4: High-level, type-safe functions for managing cross-entity relations.
 *
 * All operations are frontend-only (via tauri-plugin-sql db.select/execute).
 * No new Rust commands needed — this is a pure TypeScript abstraction over queries.ts.
 *
 * @example
 * ```typescript
 * import { getEntityRelations, linkProjectToArea } from '@/lib/para/relations';
 *
 * const graph = await getEntityRelations('project', 'proj_abc');
 * await linkProjectToArea('proj_abc', 'area_business');
 * ```
 */

import { db } from '@/db';
import { logger } from '@/lib/logger';
import type { EntityType } from './queries';
import {
  getProjectById,
  getAreaById,
  getResourceById,
  getInboxItemById,
  getContactById,
  getInboxItemsForProject,
  getInboxItemsForArea,
  getConversationsForProject,
} from './queries';

// =============================================================================
// Types
// =============================================================================

/**
 * Link metadata distinguishes yaml vs user-created links.
 * yaml-sourced links reappear on sync — unlinking requires editing YAML.
 * user-sourced links persist across syncs — deletable from UI.
 */
export interface LinkMeta {
  source: 'yaml' | 'user';
  lastSyncedAt?: string;
  /** false if yaml-sourced (requires YAML edit, not DB delete) */
  canUnlink: boolean;
}

/** A linked entity with its link metadata */
export interface LinkedEntity {
  id: string;
  name: string;
  linkMeta: LinkMeta;
}

/** A minimal entity reference (no link metadata) */
export interface EntityRef {
  id: string;
  name: string;
}

/**
 * Complete relation graph for any PARA entity.
 * Assembles all connections from junction tables, FK columns, and conversation links.
 */
export interface RelationGraph {
  entity: { type: EntityType | 'inbox' | 'contact'; id: string; name: string };
  /** Parent area (for projects only, via area_id FK) */
  parentArea: EntityRef | null;
  /** Projects linked to this resource (via junction table) */
  linkedProjects: LinkedEntity[];
  /** Areas linked to this resource (via junction table) */
  linkedAreas: LinkedEntity[];
  /** Resources linked to this project/area (via junction table) */
  linkedResources: LinkedEntity[];
  /** Unprocessed inbox items targeting this entity */
  pendingInboxItems: EntityRef[];
  /** Conversations linked to this entity (projects only) */
  conversations: { id: string; title: string }[];
}

// =============================================================================
// Junction Table Link Metadata Queries
// =============================================================================

/**
 * Edge row backing a structural PARA link (Phase-2 2g — unified edge store).
 *
 * The resource↔project / resource↔area junctions are now read from
 * `memory_edges` (the single edge store), filtered to the STRUCTURAL edge
 * types only — `uses` (resource→project) and `references` (resource→area).
 * Semantic edges (`related_to`/`depends_on`/...) never appear here.
 *
 * NOTE on field names: `db.select` camelCases result keys, so we alias to
 * `source`/`updatedAt` explicitly. `updatedAt` doubles as the link's
 * "last synced" stamp (this also fixes the pre-2g latent bug where the junction
 * reader keyed `last_synced_at` after the camelCase transform → always undefined).
 *
 * SOURCE FILTER (FIX-4 / VAL-013): all four structural reads below constrain
 * `e.source IN ('yaml_sync','yaml','user')` — the exact set
 * `upsertStructuralEdge` writes (`yaml`→`yaml_sync`, `user`→`user`) plus the
 * legacy `'yaml'` literal. This EXCLUDES `source='wikilink'` edges, which the
 * indexer's `reconcile_wikilink_edges` (VAL-013) writes at `edge_type='references'`
 * with strength 0.5 for resolved `[[wikilinks]]`. Without the filter a resource
 * whose body contains `[[Some Area]]` (resolving to a real area) would surface a
 * PHANTOM junction-backed link with no junction row — and `edgeToLinkedEntity`
 * would offer to "unlink" it (canUnlink:true) even though there is no junction to
 * delete and the next reindex re-creates it. Structural reads are junction-backed
 * only; wikilink-origin edges never count as structural links.
 */
interface EdgeLinkRow {
  id: string;
  name: string;
  source: string;
  updatedAt: string | null;
}

/**
 * Get resources linked to a project, WITH link metadata (2g: via `uses` edges).
 * Reads the unified `memory_edges` store instead of `para_resource_projects`.
 */
async function getLinkedResourcesForProject(projectId: string): Promise<LinkedEntity[]> {
  try {
    const rows = await db.select<EdgeLinkRow>(
      `SELECT r.id, r.name, e.source AS source, e.updated_at AS updatedAt
       FROM memory_edges e
       JOIN para_resources r ON r.id = e.from_id
       WHERE e.to_id = ? AND e.edge_type = 'uses'
         AND e.source IN ('yaml_sync', 'yaml', 'user')`,
      [projectId]
    );
    return rows.map(edgeToLinkedEntity);
  } catch (error) {
    logger.error(`[PARA] Failed to get linked resources for project ${projectId}:`, error);
    return [];
  }
}

/** Get resources linked to an area, WITH link metadata (2g: via `references` edges). */
async function getLinkedResourcesForArea(areaId: string): Promise<LinkedEntity[]> {
  try {
    const rows = await db.select<EdgeLinkRow>(
      `SELECT r.id, r.name, e.source AS source, e.updated_at AS updatedAt
       FROM memory_edges e
       JOIN para_resources r ON r.id = e.from_id
       WHERE e.to_id = ? AND e.edge_type = 'references'
         AND e.source IN ('yaml_sync', 'yaml', 'user')`,
      [areaId]
    );
    return rows.map(edgeToLinkedEntity);
  } catch (error) {
    logger.error(`[PARA] Failed to get linked resources for area ${areaId}:`, error);
    return [];
  }
}

/** Get projects linked to a resource, WITH link metadata (2g: via `uses` edges). */
async function getLinkedProjectsForResource(resourceId: string): Promise<LinkedEntity[]> {
  try {
    const rows = await db.select<EdgeLinkRow>(
      `SELECT p.id, p.name, e.source AS source, e.updated_at AS updatedAt
       FROM memory_edges e
       JOIN para_projects p ON p.id = e.to_id
       WHERE e.from_id = ? AND e.edge_type = 'uses'
         AND e.source IN ('yaml_sync', 'yaml', 'user')`,
      [resourceId]
    );
    return rows.map(edgeToLinkedEntity);
  } catch (error) {
    logger.error(`[PARA] Failed to get linked projects for resource ${resourceId}:`, error);
    return [];
  }
}

/** Get areas linked to a resource, WITH link metadata (2g: via `references` edges). */
async function getLinkedAreasForResource(resourceId: string): Promise<LinkedEntity[]> {
  try {
    const rows = await db.select<EdgeLinkRow>(
      `SELECT a.id, a.name, e.source AS source, e.updated_at AS updatedAt
       FROM memory_edges e
       JOIN para_areas a ON a.id = e.to_id
       WHERE e.from_id = ? AND e.edge_type = 'references'
         AND e.source IN ('yaml_sync', 'yaml', 'user')`,
      [resourceId]
    );
    return rows.map(edgeToLinkedEntity);
  } catch (error) {
    logger.error(`[PARA] Failed to get linked areas for resource ${resourceId}:`, error);
    return [];
  }
}

/**
 * Convert a structural edge row to a LinkedEntity with metadata (2g).
 *
 * LinkMeta reconstruction: an auto-synced structural edge (`source='yaml_sync'`,
 * written by the indexer backfill) maps to the user-facing `'yaml'` source and
 * is NOT user-unlinkable; any other source (`'user'` from an explicit link, or
 * `'agent'`) maps to `'user'` and IS unlinkable.
 */
function edgeToLinkedEntity(row: EdgeLinkRow): LinkedEntity {
  const source: 'yaml' | 'user' = row.source === 'yaml_sync' ? 'yaml' : 'user';
  return {
    id: row.id,
    name: row.name,
    linkMeta: {
      source,
      lastSyncedAt: row.updatedAt ?? undefined,
      canUnlink: source !== 'yaml',
    },
  };
}

// =============================================================================
// Structural belongs_to edge reads (VAL-014 — edges = single source of truth)
// =============================================================================

/**
 * Edge-resolved entity row for a structural `belongs_to` relation (VAL-014).
 *
 * `db.select` camelCases result keys, so we select bare `id`/`name` columns
 * (already camelCase-safe) — a snake_case alias would silently come back
 * `undefined` after the camelCase transform (the documented `@/db` gotcha).
 */
interface EdgeEntityRow {
  id: string;
  name: string;
}

/**
 * Resolve a project's parent area from the `belongs_to` memory_edges row,
 * replacing the former `getProjectById().areaId` + `getAreaById()` FK reads
 * (VAL-014). The edge shape matches `reconcile_para_edges`:
 *   from_id = project, to_id = area, edge_type = 'belongs_to'.
 * A project belongs to exactly one area, so this returns at most one ref.
 */
async function getParentAreaFromEdge(projectId: string): Promise<EntityRef | null> {
  try {
    const rows = await db.select<EdgeEntityRow>(
      `SELECT a.id, a.name
       FROM memory_edges e
       JOIN para_areas a ON a.id = e.to_id
       WHERE e.from_id = ? AND e.edge_type = 'belongs_to'
       LIMIT 1`,
      [projectId]
    );
    const row = rows[0];
    return row ? { id: row.id, name: row.name } : null;
  } catch (error) {
    logger.error(`[PARA] Failed to resolve parent area for project ${projectId} (edge):`, error);
    return null;
  }
}

/**
 * Resolve an area's child projects from `belongs_to` memory_edges rows,
 * replacing the former `getProjectsByArea()` FK read (VAL-014). The edge shape
 * matches `reconcile_para_edges`:
 *   from_id = project, to_id = area, edge_type = 'belongs_to'.
 * Filtering by `to_id = areaId` (an area id) + the `para_projects` join on
 * `from_id` guarantees only project→area edges match (task→project edges have a
 * project — not an area — as their `to_id`).
 */
async function getProjectsForAreaFromEdges(areaId: string): Promise<EntityRef[]> {
  try {
    const rows = await db.select<EdgeEntityRow>(
      `SELECT p.id, p.name
       FROM memory_edges e
       JOIN para_projects p ON p.id = e.from_id
       WHERE e.to_id = ? AND e.edge_type = 'belongs_to'`,
      [areaId]
    );
    return rows.map((r) => ({ id: r.id, name: r.name }));
  } catch (error) {
    logger.error(`[PARA] Failed to resolve child projects for area ${areaId} (edge):`, error);
    return [];
  }
}

// =============================================================================
// Relation Graph Assembly
// =============================================================================

/**
 * Assemble the full relation graph for any PARA entity.
 *
 * For projects: parent area, linked resources, inbox items, conversations
 * For areas: child projects (as linkedProjects with no junction meta), linked resources, inbox items
 * For resources: linked projects, linked areas
 * For inbox/contacts: minimal graph (just the entity itself)
 */
export async function getEntityRelations(
  entityType: EntityType | 'inbox' | 'contact',
  entityId: string
): Promise<RelationGraph | null> {
  try {
    // Load the entity itself
    const entity = await loadEntity(entityType, entityId);
    if (!entity) return null;

    const graph: RelationGraph = {
      entity: { type: entityType, id: entity.id, name: entity.name },
      parentArea: null,
      linkedProjects: [],
      linkedAreas: [],
      linkedResources: [],
      pendingInboxItems: [],
      conversations: [],
    };

    if (entityType === 'project') {
      // Parent area — VAL-014: resolved from the `belongs_to` memory_edge
      // (from_id=project, to_id=area), NOT the project.area_id FK. The edge
      // store is the single source of truth for this relation.
      graph.parentArea = await getParentAreaFromEdge(entityId);

      // Linked resources (via junction)
      graph.linkedResources = await getLinkedResourcesForProject(entityId);

      // Pending inbox items
      const inboxItems = await getInboxItemsForProject(entityId);
      graph.pendingInboxItems = inboxItems
        .filter(i => !i.processed)
        .map(i => ({ id: i.id, name: i.type }));

      // Conversations
      graph.conversations = await getConversationsForProject(entityId);
    }

    if (entityType === 'area') {
      // Child projects — VAL-014: resolved from `belongs_to` memory_edges
      // (to_id=area, from_id=project), NOT the para_projects.area_id FK. The
      // edge store is the single source of truth for this relation.
      const projects = await getProjectsForAreaFromEdges(entityId);
      graph.linkedProjects = projects.map(p => ({
        id: p.id,
        name: p.name,
        linkMeta: { source: 'yaml' as const, canUnlink: true },
      }));

      // Linked resources (via junction)
      graph.linkedResources = await getLinkedResourcesForArea(entityId);

      // Pending inbox items
      const inboxItems = await getInboxItemsForArea(entityId);
      graph.pendingInboxItems = inboxItems
        .filter(i => !i.processed)
        .map(i => ({ id: i.id, name: i.type }));
    }

    if (entityType === 'resource') {
      graph.linkedProjects = await getLinkedProjectsForResource(entityId);
      graph.linkedAreas = await getLinkedAreasForResource(entityId);
    }

    return graph;
  } catch (error) {
    logger.error(`[PARA] Failed to build relation graph for ${entityType} ${entityId}:`, error);
    return null;
  }
}

// =============================================================================
// Link Management Operations
// =============================================================================

/**
 * Link a project to an area (sets project.area_id).
 * This is a 1:many relationship — a project belongs to exactly one area.
 */
export async function linkProjectToArea(projectId: string, areaId: string): Promise<void> {
  // Verify both entities exist
  const project = await getProjectById(projectId);
  if (!project) throw new Error(`Project not found: ${projectId}`);
  const area = await getAreaById(areaId);
  if (!area) throw new Error(`Area not found: ${areaId}`);

  await db.execute(
    `UPDATE para_projects SET area_id = ?, updated_at = ? WHERE id = ?`,
    [areaId, new Date().toISOString(), projectId]
  );
}

/**
 * Unlink a project from its area (sets area_id = NULL).
 */
export async function unlinkProjectFromArea(projectId: string): Promise<void> {
  await db.execute(
    `UPDATE para_projects SET area_id = NULL, updated_at = ? WHERE id = ?`,
    [new Date().toISOString(), projectId]
  );
}

/**
 * Set inbox item target project and/or area.
 * Either or both can be set. Pass undefined to leave unchanged, null to clear.
 */
export async function setInboxTarget(
  inboxId: string,
  target: { projectId?: string | null; areaId?: string | null }
): Promise<void> {
  const item = await getInboxItemById(inboxId);
  if (!item) throw new Error(`Inbox item not found: ${inboxId}`);

  const updates: string[] = [];
  const params: (string | null)[] = [];

  if (target.projectId !== undefined) {
    updates.push('target_project_id = ?');
    params.push(target.projectId);
  }
  if (target.areaId !== undefined) {
    updates.push('target_area_id = ?');
    params.push(target.areaId);
  }

  if (updates.length === 0) return;

  updates.push('updated_at = ?');
  params.push(new Date().toISOString());
  params.push(inboxId);

  await db.execute(
    `UPDATE para_inbox_items SET ${updates.join(', ')} WHERE id = ?`,
    params
  );
}

// =============================================================================
// Internal Helpers
// =============================================================================

/** Load any entity by type and ID */
async function loadEntity(
  entityType: EntityType | 'inbox' | 'contact',
  entityId: string
): Promise<{ id: string; name: string } | null> {
  switch (entityType) {
    case 'project': return getProjectById(entityId);
    case 'area': return getAreaById(entityId);
    case 'resource': return getResourceById(entityId);
    case 'inbox': {
      const item = await getInboxItemById(entityId);
      return item ? { id: item.id, name: item.type } : null;
    }
    case 'contact': return getContactById(entityId);
    default:
      return null;
  }
}
