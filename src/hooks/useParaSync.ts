/**
 * useParaSync Hook
 *
 * Phase 10: useParaSync Frontend Hook
 * Issue #1 (P0): Add database persistence for synced PARA entities
 *
 * Listens for orion://para/sync Tauri events and triggers the
 * sync_para_entity IPC command to sync PARA filesystem changes to SQLite.
 *
 * Flow:
 * 1. Receive paraSync event from Rust sidecar
 * 2. Call sync_para_entity to parse YAML and get entity data
 * 3. Upsert entity to SQLite database (P0 fix)
 * 4. Log success/failure
 *
 * Should be mounted at the app root level to ensure all PARA sync events
 * are captured regardless of which component triggered the file write.
 *
 * @example
 * ```tsx
 * function App() {
 *   useParaSync(); // Mount at app level
 *   return <MainContent />;
 * }
 * ```
 */

import { useEffect, useRef } from 'react';
import { listen, UnlistenFn } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { readDir } from '@tauri-apps/plugin-fs';
import { getOrionRoot, META_YAML } from '@/lib/path-service';
import { z } from 'zod';
import { db } from '@/db';
import { generateId, type IdPrefix } from '@/db/schema';
import { checkConflict } from '@/lib/para/conflict-detection';
import { getProjectDir } from '@/lib/para/project-path';
import { ensureJunctionSchema } from '@/lib/para/queries';
import { logger } from '@/lib/logger';

// =============================================================================
// Per-entity Zod schemas for validating `extra` JSON from Rust
// These validate the remaining YAML fields that pass through via the `extra` field.
// Using safeParse() — invalid data falls back to defaults, never crashes sync.
// =============================================================================

/** Coerce dates and values to strings safely */
const safeString = z.union([z.string(), z.number(), z.boolean()]).transform(String).optional();

const ProjectExtraSchema = z
  .object({
    priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
    deadline: safeString,
    area_id: safeString,
    tags: z.array(z.string()).optional(),
    slug: z.string().optional(),
    stakeholders: z.array(z.union([z.string(), z.object({}).passthrough()])).optional(),
    // Phase 2 enrichment
    description: z.string().optional(),
    owner: z.string().optional(),
    goal: z.string().optional(),
    start_date: safeString,
    estimated_completion: safeString,
    progress: z.number().optional(),
    heartbeat_cadence: z.string().optional(),
  })
  .passthrough();

const AreaExtraSchema = z
  .object({
    slug: z.string().optional(),
    review_cadence: z.string().optional(),
    tags: z.array(z.string()).optional(),
    // Phase 3 enrichment
    description: z.string().optional(),
    responsibility: z.string().optional(),
    goals: z.union([z.array(z.string()), z.string().transform((s) => [s])]).optional(),
    heartbeat_cadence: z.string().optional(),
  })
  .passthrough();

const InboxExtraSchema = z
  .object({
    type: z.string().optional(),
    source: z.string().optional(),
    priority_score: z.number().optional(),
    target_project: safeString,
    target_area: safeString,
    content: z.string().optional(),
    tags: z.array(z.string()).optional(),
  })
  .passthrough();

const ContactExtraSchema = z
  .object({
    type: z.string().optional(),
    email: z.string().optional(),
    relationship: z.string().optional(),
    projects: z.array(z.string()).optional(),
    tags: z.array(z.string()).optional(),
  })
  .passthrough();

const ResourceExtraSchema = z
  .object({
    category: z.string().optional(),
    related_projects: z.array(z.string()).optional(),
    related_areas: z.array(z.string()).optional(),
    tags: z.array(z.string()).optional(),
    // Phase 3 enrichment
    description: z.string().optional(),
    type: z.string().optional(),
    source_url: z.string().optional(),
  })
  .passthrough();

/**
 * Dispatch event to notify UI of PARA entity sync
 * Used by useProjectContext to reactively refresh the project list
 */
function dispatchParaEntitySynced(entityType: string, entity: { path: string; name: string }) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('para-entity-synced', {
        detail: { entityType, path: entity.path, entityName: entity.name },
      }),
    );
  }
}

/**
 * PARA sync event payload from Rust sidecar
 */
interface ParaSyncEvent {
  /** Request ID for correlation */
  id: string;
  /** Type of PARA entity: project, area, resource, inbox */
  entityType: string;
  /** Absolute path to the YAML file */
  filePath: string;
  /** File modification time in milliseconds since epoch */
  fileMtime: number;
}

/**
 * Result from sync_para_entity command
 *
 * IMPORTANT: Field names use camelCase because Rust ParaSyncEntity has
 * #[serde(rename_all = "camelCase")]. See docs/architecture/sdk-ipc-naming-convention.md
 */
interface ParaSyncResult {
  /** Whether sync succeeded */
  ok: boolean;
  /** Error message if ok=false */
  error?: string;
  /** Synced entity details if ok=true */
  entity?: {
    name: string;
    status?: string;
    description?: string;
    path: string;
    /** File modification time (camelCase from Rust serde) */
    fileMtime: number;
    /** Sync timestamp (camelCase from Rust serde) */
    syncedAt: number;
    /** YAML id field if present (e.g., "area_business", "proj_vcp2026abc") */
    id?: string;
    /** ALL remaining YAML fields as JSON string */
    extra?: string;
  };
}

/**
 * Table names for PARA entity types
 */
const PARA_TABLES: Record<string, string> = {
  project: 'para_projects',
  area: 'para_areas',
  resource: 'para_resources',
  inbox: 'para_inbox_items',
  contact: 'para_contacts',
};

/**
 * ID prefix mapping for PARA entity types
 */
const PARA_ID_PREFIXES: Record<string, IdPrefix> = {
  project: 'project',
  area: 'area',
  resource: 'resource',
  inbox: 'inboxItem',
  contact: 'contact',
};

/**
 * Remove stale row with same YAML id but different path.
 *
 * Handles vault migration where entity path changes from
 * ~/Orion/Projects/foo/ to ~/Orion/vaults/{uid}/Projects/foo/.
 * The same _meta.yaml `id` field exists at both paths, but the
 * INSERT ... ON CONFLICT(path) won't fire because the path differs,
 * causing a PRIMARY KEY constraint violation on `id`.
 *
 * Only runs when YAML provides a stable `id` — generated random IDs
 * won't conflict with existing rows.
 */
async function cleanStaleIdConflict(
  tableName: string,
  yamlId: string | undefined,
  newPath: string,
): Promise<void> {
  if (!yamlId) return;

  // Check if a stale row exists at a different path
  const stale = await db.select<{ id: string }[]>(
    `SELECT id FROM ${tableName} WHERE id = ? AND path != ?`,
    [yamlId, newPath],
  );
  if (!stale || stale.length === 0) return;

  // Update the path instead of delete+reinsert to preserve FK relationships
  // (junction tables like para_resource_projects have ON DELETE RESTRICT)
  await db.execute(`UPDATE ${tableName} SET path = ? WHERE id = ?`, [newPath, yamlId]);
  logger.debug(`[PARA] cleanStaleIdConflict: updated path for id=${yamlId} to ${newPath}`);
}

/**
 * Upsert a PARA entity to SQLite database
 *
 * Uses ON CONFLICT DO UPDATE pattern for idempotent upserts.
 * The path column is used as the conflict target (unique identifier).
 * A pre-DELETE step handles vault migration where the same entity id
 * exists at a different (legacy) path.
 *
 * @param entityType - Type of entity (project, area, resource, inbox)
 * @param entity - Entity data from sync_para_entity result
 */
async function upsertParaEntity(
  entityType: string,
  entity: {
    path: string;
    name: string;
    status?: string;
    description?: string;
    fileMtime: number;
    syncedAt: number;
    id?: string;
    extra?: string;
  },
): Promise<void> {
  logger.debug(`[PARA] upsertParaEntity called: ${entityType} "${entity.name}" at ${entity.path}`);

  const tableName = PARA_TABLES[entityType];
  if (!tableName) {
    logger.warn(`[PARA] Unknown entity type: ${entityType}`);
    return;
  }

  const idPrefix = PARA_ID_PREFIXES[entityType];
  if (!idPrefix) {
    logger.warn(`[PARA] No ID prefix for entity type: ${entityType}`);
    return;
  }

  logger.debug(`[PARA] Will write to table: ${tableName}`);

  // Query existing row to get syncedAt for conflict detection
  let existing: { synced_at: string | null }[];
  try {
    existing = await db.select<{ synced_at: string | null }>(
      `SELECT synced_at FROM ${tableName} WHERE path = ?`,
      [entity.path],
    );
    logger.debug(`[PARA] Existing record check: ${existing.length > 0 ? 'found' : 'not found'}`);
  } catch (selectError) {
    logger.error(`[PARA] db.select failed:`, selectError);
    throw selectError;
  }

  const dbSyncedAt = existing[0]?.synced_at ? new Date(existing[0].synced_at).getTime() : null;

  // Check for conflicts (file-wins policy - always syncs, but logs warning)
  const conflict = checkConflict(entity.fileMtime, dbSyncedAt);

  if (conflict.hasConflict) {
    logger.warn(`[PARA] Conflict detected for ${entity.path}, file wins`);
  }

  const now = new Date().toISOString();

  // Safely convert syncedAt to ISO string with fallback
  let syncedAtIso: string;
  try {
    const syncedAtDate = new Date(entity.syncedAt);
    if (isNaN(syncedAtDate.getTime())) {
      logger.warn(`[PARA] Invalid syncedAt value (${entity.syncedAt}), using current time`);
      syncedAtIso = now;
    } else {
      syncedAtIso = syncedAtDate.toISOString();
    }
  } catch {
    logger.warn(`[PARA] Failed to parse syncedAt, using current time`);
    syncedAtIso = now;
  }

  // Parse extra JSON and validate per entity type
  let rawExtra: Record<string, unknown> = {};
  if (entity.extra) {
    try {
      rawExtra = JSON.parse(entity.extra);
    } catch {
      logger.warn(`[PARA] Invalid extra JSON for ${entity.path}, using empty`);
    }
  }

  const extraResult =
    entityType === 'project'
      ? ProjectExtraSchema.safeParse(rawExtra)
      : entityType === 'area'
        ? AreaExtraSchema.safeParse(rawExtra)
        : entityType === 'resource'
          ? ResourceExtraSchema.safeParse(rawExtra)
          : entityType === 'inbox'
            ? InboxExtraSchema.safeParse(rawExtra)
            : entityType === 'contact'
              ? ContactExtraSchema.safeParse(rawExtra)
              : { success: true as const, data: rawExtra };

  if (!extraResult.success) {
    logger.warn('[PARA] Invalid extra fields, using defaults', {
      entityType,
      path: entity.path,
    });
  }
  const validExtra: Record<string, unknown> = extraResult.success ? extraResult.data : {};

  // Use YAML id when present, otherwise generate a new one
  const entityId = entity.id ?? generateId(idPrefix);

  // Determine default status based on entity type
  const status = entity.status ?? 'active';

  // Entity-specific INSERT statements (different columns per table)
  // NOTE: ON CONFLICT(path) does NOT update `id` — IDs are immutable after first insert.
  // Existing random IDs are fixed only by Phase 0D one-time migration.
  if (entityType === 'project') {
    const priority = (validExtra.priority as string) ?? 'medium';
    const deadline = (validExtra.deadline as string) ?? null;
    const areaId = (validExtra.area_id as string) ?? null;
    // Phase 2: promoted fields
    const description =
      (entity.description as string) ?? (validExtra.description as string) ?? null;
    const tags = validExtra.tags ? JSON.stringify(validExtra.tags) : null;
    const owner = (validExtra.owner as string) ?? null;
    const goal = (validExtra.goal as string) ?? null;
    const startDate = (validExtra.start_date as string) ?? null;
    const estimatedCompletion = (validExtra.estimated_completion as string) ?? null;
    const progress = (validExtra.progress as number) ?? null;
    const heartbeatCadence = (validExtra.heartbeat_cadence as string) ?? null;
    const externalPath = (validExtra.external_path as string) ?? null;
    const externalType = (validExtra.external_type as string) ?? null;
    const metadata = JSON.stringify({
      stakeholders: validExtra.stakeholders ?? null,
      slug: validExtra.slug ?? null,
    });

    try {
      // Pre-delete stale row with same id but different path (vault migration)
      await cleanStaleIdConflict(tableName, entity.id, entity.path);

      logger.debug(`[PARA] Executing INSERT for project: ${entity.name}`);
      await db.execute(
        `INSERT INTO ${tableName} (id, path, name, status, priority, deadline, area_id, description, tags, owner, goal, start_date, estimated_completion, progress, heartbeat_cadence, metadata, file_mtime, synced_at, created_at, updated_at, external_path, external_type)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(path) DO UPDATE SET
           name = excluded.name,
           status = excluded.status,
           priority = excluded.priority,
           deadline = excluded.deadline,
           area_id = excluded.area_id,
           description = excluded.description,
           tags = excluded.tags,
           owner = excluded.owner,
           goal = excluded.goal,
           start_date = excluded.start_date,
           estimated_completion = excluded.estimated_completion,
           progress = excluded.progress,
           heartbeat_cadence = excluded.heartbeat_cadence,
           metadata = excluded.metadata,
           file_mtime = excluded.file_mtime,
           synced_at = excluded.synced_at,
           updated_at = excluded.updated_at,
           external_path = excluded.external_path,
           external_type = excluded.external_type`,
        [
          entityId,
          entity.path,
          entity.name,
          status,
          priority,
          deadline,
          areaId,
          description,
          tags,
          owner,
          goal,
          startDate,
          estimatedCompletion,
          progress,
          heartbeatCadence,
          metadata,
          entity.fileMtime,
          syncedAtIso,
          now,
          now,
          externalPath,
          externalType,
        ],
      );
      logger.debug(`[PARA] INSERT successful for project: ${entity.name}`);
    } catch (insertError) {
      logger.error(`[PARA] INSERT failed for project ${entity.name}:`, insertError);
      throw insertError;
    }
  } else if (entityType === 'area') {
    const reviewCadence = (validExtra.review_cadence as string) ?? null;
    // Phase 3: promoted fields
    const description =
      (entity.description as string) ?? (validExtra.description as string) ?? null;
    const tags = validExtra.tags ? JSON.stringify(validExtra.tags) : null;
    const responsibility = (validExtra.responsibility as string) ?? null;
    const goals = validExtra.goals ? JSON.stringify(validExtra.goals) : null;
    const heartbeatCadence = (validExtra.heartbeat_cadence as string) ?? null;
    const metadata = JSON.stringify({
      slug: validExtra.slug ?? null,
    });

    // Pre-delete stale row with same id but different path (vault migration)
    await cleanStaleIdConflict(tableName, entity.id, entity.path);

    await db.execute(
      `INSERT INTO ${tableName} (id, path, name, status, review_cadence, description, tags, responsibility, goals, heartbeat_cadence, metadata, file_mtime, synced_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(path) DO UPDATE SET
         name = excluded.name,
         status = excluded.status,
         review_cadence = excluded.review_cadence,
         description = excluded.description,
         tags = excluded.tags,
         responsibility = excluded.responsibility,
         goals = excluded.goals,
         heartbeat_cadence = excluded.heartbeat_cadence,
         metadata = excluded.metadata,
         file_mtime = excluded.file_mtime,
         synced_at = excluded.synced_at,
         updated_at = excluded.updated_at`,
      [
        entityId,
        entity.path,
        entity.name,
        status,
        reviewCadence,
        description,
        tags,
        responsibility,
        goals,
        heartbeatCadence,
        metadata,
        entity.fileMtime,
        syncedAtIso,
        now,
        now,
      ],
    );
  } else if (entityType === 'resource') {
    // Phase 3: promoted fields
    const description =
      (entity.description as string) ?? (validExtra.description as string) ?? null;
    const tags = validExtra.tags ? JSON.stringify(validExtra.tags) : null;
    const resourceType = (validExtra.type as string) ?? null;
    const sourceUrl = (validExtra.source_url as string) ?? null;
    const metadata = JSON.stringify({
      category: validExtra.category ?? null,
      related_projects: validExtra.related_projects ?? null,
      related_areas: validExtra.related_areas ?? null,
    });

    // Pre-delete stale row with same id but different path (vault migration)
    await cleanStaleIdConflict(tableName, entity.id, entity.path);

    await db.execute(
      `INSERT INTO ${tableName} (id, path, name, status, description, tags, type, source_url, metadata, file_mtime, synced_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(path) DO UPDATE SET
         name = excluded.name,
         status = excluded.status,
         description = excluded.description,
         tags = excluded.tags,
         type = excluded.type,
         source_url = excluded.source_url,
         metadata = excluded.metadata,
         file_mtime = excluded.file_mtime,
         synced_at = excluded.synced_at,
         updated_at = excluded.updated_at`,
      [
        entityId,
        entity.path,
        entity.name,
        status,
        description,
        tags,
        resourceType,
        sourceUrl,
        metadata,
        entity.fileMtime,
        syncedAtIso,
        now,
        now,
      ],
    );
  } else if (entityType === 'inbox') {
    const inboxType = (validExtra.type as string) ?? 'capture';
    const source = (validExtra.source as string) ?? null;
    const priorityScore = (validExtra.priority_score as number) ?? null;
    const metadata = JSON.stringify({
      content: validExtra.content ?? null,
      target_project: validExtra.target_project ?? null,
      target_area: validExtra.target_area ?? null,
      tags: validExtra.tags ?? null,
    });

    // Pre-delete stale row with same id but different path (vault migration)
    await cleanStaleIdConflict(tableName, entity.id, entity.path);

    await db.execute(
      `INSERT INTO ${tableName} (id, path, type, source, priority_score, metadata, file_mtime, synced_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(path) DO UPDATE SET
         type = excluded.type,
         source = excluded.source,
         priority_score = excluded.priority_score,
         metadata = excluded.metadata,
         file_mtime = excluded.file_mtime,
         synced_at = excluded.synced_at,
         updated_at = excluded.updated_at`,
      [
        entityId,
        entity.path,
        inboxType,
        source,
        priorityScore,
        metadata,
        entity.fileMtime,
        syncedAtIso,
        now,
        now,
      ],
    );
  } else if (entityType === 'contact') {
    const contactType = (validExtra.type as string) ?? 'person';
    const email = (validExtra.email as string) ?? null;
    const relationship = (validExtra.relationship as string) ?? null;
    const metadata = JSON.stringify({
      projects: validExtra.projects ?? null,
      tags: validExtra.tags ?? null,
      phone: validExtra.phone ?? null,
      company: validExtra.company ?? null,
      role: validExtra.role ?? null,
      notes: validExtra.notes ?? null,
    });

    // Pre-delete stale row with same id but different path (vault migration)
    await cleanStaleIdConflict('para_contacts', entity.id, entity.path);

    await db.execute(
      `INSERT INTO para_contacts (id, path, name, type, email, relationship, metadata, file_mtime, synced_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(path) DO UPDATE SET
         name = excluded.name,
         type = excluded.type,
         email = excluded.email,
         relationship = excluded.relationship,
         metadata = excluded.metadata,
         file_mtime = excluded.file_mtime,
         synced_at = excluded.synced_at,
         updated_at = excluded.updated_at`,
      [
        entityId,
        entity.path,
        entity.name,
        contactType,
        email,
        relationship,
        metadata,
        entity.fileMtime,
        syncedAtIso,
        now,
        now,
      ],
    );
  }
}

// =============================================================================
// Initial Sync: Scan existing PARA files on startup
// =============================================================================

/**
 * PARA directories to scan for initial sync
 * Maps directory name to entity type
 */
const PARA_DIRS: Record<string, string> = {
  Projects: 'project', // Capital P - matches ~/Orion/Projects/
  Areas: 'area', // Capital A - matches ~/Orion/Areas/
  Resources: 'resource', // Capital R - matches ~/Orion/Resources/
  Archive: 'archive', // Capital A - matches ~/Orion/Archive/
};

/**
 * Perform initial scan of PARA directories and sync all _meta.yaml files
 *
 * This runs once on mount to ensure existing filesystem projects
 * are synced to the SQLite database for querying.
 */
async function performInitialSync(): Promise<void> {
  logger.debug('[PARA] Starting initial filesystem scan...');

  try {
    // Phase-2 2a: heal a divergent resource-junction schema once at startup so
    // cross-path link reads (getEntityRelations) see source/last_synced_at even
    // on a DB where the legacy {relationship}-shape table pre-existed 0013.
    await ensureJunctionSchema();

    // Vault System v1: Use vault-scoped root instead of hardcoded ~/Orion/.
    // getOrionRoot() returns _vaultRoot (e.g., ~/Orion/vaults/{uid}) when set
    // by VaultProvider, or falls back to ~/Orion/ for legacy mode.
    const orionRoot = getOrionRoot();
    logger.debug('[PARA] Orion root (vault-aware):', orionRoot);

    let syncedCount = 0;

    for (const [dirName, entityType] of Object.entries(PARA_DIRS)) {
      const dirPath = `${orionRoot}/${dirName}`;
      logger.debug(`[PARA] Scanning ${dirName} (${entityType}) at ${dirPath}...`);

      try {
        // Read directory contents using absolute vault-scoped path.
        // Cannot use BaseDirectory.Home + relative path because vault paths
        // (~/Orion/vaults/{uid}/Projects/) don't match the legacy relative
        // path pattern (Orion/Projects/).
        logger.debug(`[PARA] readDir('${dirPath}')`);
        const entries = await readDir(dirPath);
        logger.debug(`[PARA] Found ${entries.length} entries in ${dirName}`);

        for (const entry of entries) {
          // Skip non-directories and hidden files
          if (!entry.isDirectory || entry.name?.startsWith('.')) {
            logger.debug(`[PARA] Skipping: ${entry.name} (isDir=${entry.isDirectory})`);
            continue;
          }

          logger.debug(`[PARA] Processing folder: ${entry.name}`);

          // Build full path to _meta.yaml file (vault-scoped)
          const fullMetaPath = `${orionRoot}/${dirName}/${entry.name}/${META_YAML}`;

          try {
            // Call sync_para_entity - Rust command gets mtime internally via std::fs
            // This bypasses Tauri plugin-fs permissions issues with stat()
            logger.debug(`[PARA] Calling sync_para_entity(${entityType}, ${fullMetaPath})`);
            const result = await invoke<ParaSyncResult>('sync_para_entity', {
              entityType,
              filePath: fullMetaPath,
            });
            logger.debug(
              `[PARA] sync_para_entity result: ok=${result.ok}, entity=${result.entity?.name}`,
            );

            if (result.ok && result.entity) {
              logger.debug(`[PARA] Calling upsertParaEntity(${entityType}, ${result.entity.name})`);
              await upsertParaEntity(entityType, result.entity);
              dispatchParaEntitySynced(entityType, result.entity);
              syncedCount++;
              logger.debug(`[PARA] Initial sync: ${entityType} "${result.entity.name}"`);
            }
          } catch (syncError) {
            // No _meta.yaml in this folder or parse error - log for debugging
            logger.debug(`[PARA] Skipping ${entry.name}:`, syncError);
          }

          // Note: tasks.yaml sync removed in Phase 3D — tasks are written
          // directly to SQLite by Rust (task_invoke.rs). No frontend YAML round-trip needed.
        }
      } catch (readDirError) {
        // Directory doesn't exist or can't be read - log for debugging
        logger.error(`[PARA] Failed to read ${dirName}:`, readDirError);
      }
    }

    logger.debug(`[PARA] Initial sync complete: ${syncedCount} entities synced`);

    // Refresh project store after sync completes (fixes race condition where
    // loadAllProjects() runs before sync populates the database)
    if (syncedCount > 0) {
      try {
        const { useProjectStore } = await import('@/stores/projectStore');
        await useProjectStore.getState().loadAllProjects();
        logger.debug('[PARA] Refreshed project store after initial sync');
      } catch (refreshError) {
        logger.error('[PARA] Failed to refresh project store:', refreshError);
      }
    }

    // Run orphan detection after initial sync completes
    await checkForOrphans();
  } catch (error) {
    logger.error('[PARA] Initial sync failed:', error);
  }
}

// =============================================================================
// Orphan Detection: Archive DB entries whose filesystem dirs no longer exist
// =============================================================================

/** Minimum ratio of filesystem entries to DB entries before safety guardrail kicks in */
const ORPHAN_SAFETY_MIN_RATIO = 0.3;

/** Only apply safety guardrail when DB has more than this many active entries */
const ORPHAN_SAFETY_MIN_COUNT = 5;

/** Delay before first periodic orphan check (ms) */
const ORPHAN_CHECK_INITIAL_DELAY = 60_000;

/** Interval between periodic orphan checks (ms) */
const ORPHAN_CHECK_INTERVAL = 5 * 60_000;

/**
 * Tables to check for orphaned entries.
 * Maps DB table name to the filesystem directory name under ~/Orion/
 */
const ORPHAN_TABLES: Array<{ table: string; dir: string }> = [
  { table: 'para_projects', dir: 'Projects' },
  { table: 'para_areas', dir: 'Areas' },
];

/**
 * Check for orphaned PARA entries in the database and archive them.
 *
 * Queries para_projects and para_areas for status='active' entries,
 * scans the filesystem to see which directories still exist,
 * and archives any DB entries whose directories are missing.
 *
 * Safety guardrail (Phase 4): If the DB has >5 active entries but
 * less than 30% are found on disk, skip cleanup entirely (protects
 * against unmounted drives or permission issues).
 */
async function checkForOrphans(): Promise<void> {
  logger.debug('[PARA Orphan] Starting orphan detection...');

  try {
    // 1. Query DB for all active entries across projects and areas
    const dbEntries: Array<{ id: string; path: string; table: string }> = [];

    for (const { table } of ORPHAN_TABLES) {
      const rows = await db.select<{ id: string; path: string }>(
        `SELECT id, path FROM ${table} WHERE status = 'active'`,
      );
      for (const row of rows) {
        dbEntries.push({ ...row, table });
      }
    }

    if (dbEntries.length === 0) {
      logger.debug('[PARA Orphan] No active entries in DB, nothing to check.');
      return;
    }

    // 2. Scan filesystem for existing directories (vault-scoped).
    // Build the comparison set as bundle DIRECTORY paths (e.g.
    // /Users/example/Orion/vaults/{uid}/Projects/slug). The DB `path` column may be a
    // bundle dir (post-migration 0054) OR a legacy `<dir>/_meta.yaml` /
    // `<dir>/index.md` file-row — both are normalized to the dir via
    // getProjectDir() at compare time (step 4), so the two sides always match.
    const orionRoot = getOrionRoot();
    const fsPaths = new Set<string>();

    for (const { dir } of ORPHAN_TABLES) {
      try {
        const absDirPath = `${orionRoot}/${dir}`;
        const entries = await readDir(absDirPath);
        for (const entry of entries) {
          if (entry.isDirectory && entry.name && !entry.name.startsWith('.')) {
            fsPaths.add(`${orionRoot}/${dir}/${entry.name}`);
          }
        }
      } catch {
        // Directory doesn't exist or can't be read — treat as empty
        logger.debug(`[PARA Orphan] Could not read ${orionRoot}/${dir}, treating as empty.`);
      }
    }

    // 3. Safety guardrails (Phase 4)
    const dbActiveCount = dbEntries.length;
    const fsFoundCount = fsPaths.size;

    // If filesystem scan found NOTHING while DB has entries, always skip.
    // This protects against readDir failures, permission issues, unmounted drives, etc.
    if (fsFoundCount === 0 && dbActiveCount > 0) {
      logger.warn(
        `[PARA Orphan] Safety check: 0 entities found on disk but ${dbActiveCount} in DB. ` +
          `Skipping orphan cleanup (filesystem scan may have failed).`,
      );
      return;
    }

    // Ratio check: if fewer than 30% of DB entries exist on disk, something is wrong
    if (
      dbActiveCount > ORPHAN_SAFETY_MIN_COUNT &&
      fsFoundCount < dbActiveCount * ORPHAN_SAFETY_MIN_RATIO
    ) {
      logger.warn(
        `[PARA Orphan] Safety check: only ${fsFoundCount}/${dbActiveCount} entities found on disk. ` +
          `Skipping orphan cleanup (possible mount/permission issue).`,
      );
      return;
    }

    // 4. Find orphans: DB entries whose bundle dir is not on the filesystem.
    // Normalize each DB `path` to its bundle DIRECTORY before comparing, so a
    // legacy `<dir>/_meta.yaml` / `<dir>/index.md` file-row and a post-0054
    // bundle-dir row both match the dir-format fsPaths set. (Comparing a raw
    // `<dir>/_meta.yaml` path against the dir set is what previously flagged
    // EVERY active entity as a false orphan and mass-archived them.)
    const orphans = dbEntries.filter((entry) => !fsPaths.has(getProjectDir(entry.path)));

    if (orphans.length === 0) {
      logger.debug('[PARA Orphan] No orphans found.');
      return;
    }

    // Format-mismatch guardrail: a 100% orphan rate while the filesystem scan DID
    // find entries is never a legitimate state — it means the DB path format and
    // the scanned path format diverged (the migration-0054 regression). Abort
    // rather than mass-archive the user's entire active set.
    if (orphans.length === dbActiveCount && fsFoundCount > 0) {
      logger.warn(
        `[PARA Orphan] Safety check: ALL ${dbActiveCount} active entities flagged as orphans ` +
          `while ${fsFoundCount} dirs exist on disk — aborting (path-format mismatch, not real orphans).`,
      );
      return;
    }

    // 5. Archive each orphan
    const now = new Date().toISOString();
    for (const orphan of orphans) {
      try {
        await db.execute(
          `UPDATE ${orphan.table} SET status = 'archived', updated_at = ? WHERE id = ?`,
          [now, orphan.id],
        );
        logger.warn(`[PARA Orphan] Archived orphan: ${orphan.path} (id=${orphan.id})`);
      } catch (archiveError) {
        logger.error(`[PARA Orphan] Failed to archive ${orphan.path}:`, archiveError);
      }
    }

    // 6. Refresh project store so UI reflects changes
    try {
      const { useProjectStore } = await import('@/stores/projectStore');
      await useProjectStore.getState().loadAllProjects();
      logger.debug('[PARA Orphan] Refreshed project store after archiving orphans.');
    } catch (refreshError) {
      logger.error('[PARA Orphan] Failed to refresh project store:', refreshError);
    }

    logger.debug(`[PARA Orphan] Done. Archived ${orphans.length} orphan(s).`);
  } catch (error) {
    logger.error('[PARA Orphan] Orphan detection failed:', error);
  }
}

/**
 * Hook that listens for PARA filesystem sync events and triggers database sync.
 *
 * Should be mounted at the app root level to ensure all PARA sync events
 * are captured regardless of which component triggered the file write.
 *
 * @param enabled - Whether to enable the sync listener (default: true).
 *                  Use this to conditionally mount based on app state.
 *
 * @example
 * ```tsx
 * function App() {
 *   useParaSync(); // Mount at app level
 *   return <MainContent />;
 * }
 * ```
 *
 * @example
 * ```tsx
 * // Conditional mounting in ParaProvider
 * function ParaProvider({ children }) {
 *   const isReady = state.status === 'ready';
 *   useParaSync(isReady); // Only listen when PARA is ready
 *   return <>{children}</>;
 * }
 * ```
 */
export function useParaSync(enabled: boolean = true): void {
  // Track if initial sync has been performed (only once per app lifecycle)
  const initialSyncDone = useRef(false);

  logger.debug(
    `[PARA] useParaSync called with enabled=${enabled}, initialSyncDone=${initialSyncDone.current}`,
  );

  useEffect(() => {
    logger.debug(
      `[PARA] useParaSync effect running, enabled=${enabled}, initialSyncDone=${initialSyncDone.current}`,
    );

    // Early return when disabled - no listener setup
    if (!enabled) {
      logger.debug('[PARA] useParaSync disabled, skipping setup');
      return;
    }

    let unlisten: UnlistenFn | null = null;
    let orphanInitialTimer: ReturnType<typeof setTimeout> | null = null;
    let orphanIntervalTimer: ReturnType<typeof setInterval> | null = null;

    // Battery/IO: orphan detection (recursive readDir + DB queries) is pointless
    // while the window is hidden. Ticks are skipped (the interval keeps running —
    // no teardown/re-setup churn) and a single catch-up check runs when the
    // window becomes visible again if any tick was skipped.
    let orphanCheckSkippedWhileHidden = false;
    const runOrphanCheck = () => {
      if (document.hidden) {
        orphanCheckSkippedWhileHidden = true;
        logger.debug('[PARA Orphan] Window hidden — skipping periodic orphan check');
        return;
      }
      orphanCheckSkippedWhileHidden = false;
      checkForOrphans();
    };
    const onVisibilityChange = () => {
      if (!document.hidden && orphanCheckSkippedWhileHidden) {
        logger.debug('[PARA Orphan] Window visible again — running catch-up orphan check');
        runOrphanCheck();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    const setup = async () => {
      logger.debug(`[PARA] setup() called, initialSyncDone=${initialSyncDone.current}`);
      // Perform initial sync on first mount (populates DB from filesystem)
      if (!initialSyncDone.current) {
        initialSyncDone.current = true;
        logger.debug('[PARA] Calling performInitialSync()...');
        await performInitialSync();
        logger.debug('[PARA] performInitialSync() completed');
      } else {
        logger.debug('[PARA] Skipping performInitialSync (already done)');
      }

      // Set up event listener for ongoing file changes
      unlisten = await listen<ParaSyncEvent>('orion://para/sync', async (event) => {
        const { entityType, filePath } = event.payload;

        try {
          // Entity sync: _meta.yaml
          // Tasks are written directly to SQLite by Rust (task_invoke.rs).
          // Rust command gets mtime internally via std::fs
          const result = await invoke<ParaSyncResult>('sync_para_entity', {
            entityType,
            filePath,
          });

          if (result.ok && result.entity) {
            // P0 Fix: Persist entity to SQLite database
            await upsertParaEntity(entityType, result.entity);

            // Dispatch event for reactive UI updates (sidebar refresh)
            dispatchParaEntitySynced(entityType, result.entity);

            logger.debug(`[PARA] Synced ${entityType}: ${result.entity.name}`);
          } else if (!result.ok) {
            logger.error('[PARA] Sync failed:', result.error);
          }
        } catch (error) {
          // Issue #4: Improve error type safety
          const errorMsg = error instanceof Error ? error.message : String(error);
          logger.error('[PARA] Sync error:', errorMsg);
        }
      });

      // Set up periodic orphan detection
      // First check after 60s delay, then every 5 minutes
      // (both skip while hidden — see runOrphanCheck above)
      orphanInitialTimer = setTimeout(() => {
        runOrphanCheck();
        orphanIntervalTimer = setInterval(() => {
          runOrphanCheck();
        }, ORPHAN_CHECK_INTERVAL);
      }, ORPHAN_CHECK_INITIAL_DELAY);
    };

    setup().catch((err) => {
      logger.error('[PARA] useParaSync setup failed:', err);
    });

    return () => {
      if (unlisten) {
        unlisten();
      }
      if (orphanInitialTimer) {
        clearTimeout(orphanInitialTimer);
      }
      if (orphanIntervalTimer) {
        clearInterval(orphanIntervalTimer);
      }
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [enabled]);
}
