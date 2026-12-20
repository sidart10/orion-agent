/**
 * One-time YAML ID Migration
 * Fixes random DB IDs to match YAML `id` fields in _meta.yaml files.
 * Runs once at startup BEFORE store hydration.
 * Extracted from init.ts (Phase 0D).
 */

import type { IDatabase } from '../types';
import { logger } from '@/lib/logger';
import { readTextFile, exists } from '@tauri-apps/plugin-fs';
import { BaseDirectory } from '@tauri-apps/api/path';
import { readManifest } from '@/lib/para/manifest-frontmatter';

/** Strict ID format: matches id-generator.ts prefixes */
const PARA_ID_PATTERN = /^(proj|area|res|inbox|cont)_[a-z0-9_]{2,64}$/;

function isValidParaId(id: string): boolean {
  return PARA_ID_PATTERN.test(id);
}

/**
 * Read the entity `id` from a PARA manifest file path.
 * Path is relative to home directory.
 *
 * Reads BOTH manifest formats via the block-aware {@link readManifest}:
 *  - NEW `index.md` (frontmatter fence only — a markdown body line like
 *    `id: NOT-this` is never mis-parsed as the entity id), preferred;
 *  - LEGACY `_meta.yaml` (whole-file YAML), fallback.
 *
 * When the stored path already names a manifest file (`index.md` /
 * `_meta.yaml`) it is read as-is; otherwise it is treated as the entity
 * directory and `index.md` is tried first, then `_meta.yaml`.
 *
 * Returns null if no manifest exists, it has no id, or the id is invalid.
 * Tolerant: any error swallows to null (same as before the retarget).
 *
 * @internal Exported for unit testing of the both-format read contract.
 */
export async function readYamlIdFromPath(dbPath: string): Promise<string | null> {
  try {
    const homePath = dbPath.replace(/^~\//, '').replace(/^\/Users\/[^/]+\//, '');

    // Candidate manifest paths, in preference order (index.md before _meta.yaml).
    let candidates: string[];
    if (homePath.endsWith('index.md') || homePath.endsWith('_meta.yaml')) {
      candidates = [homePath];
    } else {
      candidates = [`${homePath}/index.md`, `${homePath}/_meta.yaml`];
    }

    for (const manifestPath of candidates) {
      const fileExists = await exists(manifestPath, { baseDir: BaseDirectory.Home });
      if (!fileExists) continue;

      const content = await readTextFile(manifestPath, { baseDir: BaseDirectory.Home });
      const id = readManifest(content).data?.id;
      if (typeof id === 'string') {
        return isValidParaId(id) ? id : null;
      }
      // Manifest existed but carried no usable id — stop (don't fall through
      // to a stale sibling manifest of the other format).
      return null;
    }

    return null;
  } catch {
    return null;
  }
}

/**
 * One-time migration: fix random DB IDs to match YAML IDs.
 *
 * Reads _meta.yaml files, extracts YAML `id`, updates DB primary keys
 * + all FK references. Idempotent and resumable on partial failure.
 */
export async function migrateYamlIds(db: IDatabase): Promise<void> {
  // Check if already done
  const migrated = await db.select<{ value: string }>(
    `SELECT value FROM user_preferences WHERE key = 'yaml_ids_migrated'`
  );
  if (migrated[0]?.value === 'true') return;

  // Verify required tables exist
  const requiredTables = ['para_projects', 'para_areas', 'conversations', 'session_index'];
  for (const table of requiredTables) {
    const tableExists = await db.select<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type='table' AND name=?`, [table]
    );
    if (tableExists.length === 0) {
      logger.warn(`[ID-MIGRATION] Table ${table} does not exist — skipping migration`);
      return;
    }
  }

  // Build old→new ID map by reading all _meta.yaml files
  const idMap = new Map<string, { newId: string; entityType: 'project' | 'area' }>();

  for (const entityType of ['project', 'area'] as const) {
    const tableName = entityType === 'project' ? 'para_projects' : 'para_areas';
    const rows = await db.select<{ id: string; path: string }>(
      `SELECT id, path FROM ${tableName}`
    );

    for (const row of rows) {
      const yamlId = await readYamlIdFromPath(row.path);
      if (yamlId && yamlId !== row.id && isValidParaId(yamlId)) {
        idMap.set(row.id, { newId: yamlId, entityType });
      }
    }
  }

  if (idMap.size === 0) {
    logger.info('[ID-MIGRATION] No ID changes needed');
    await db.execute(
      `INSERT OR REPLACE INTO user_preferences (key, value) VALUES ('yaml_ids_migrated', 'true')`
    );
    return;
  }

  logger.info(`[ID-MIGRATION] Migrating ${idMap.size} entity IDs`);

  // Apply per-entity: update referencing tables FIRST (children before parents)
  for (const [oldId, { newId, entityType }] of idMap) {
    try {
      if (entityType === 'project') {
        await db.execute(`UPDATE conversations SET project_id = ? WHERE project_id = ?`, [newId, oldId]);
        try { await db.execute(`UPDATE para_inbox_items SET target_project_id = ? WHERE target_project_id = ?`, [newId, oldId]); } catch { /* column may not exist yet */ }
        try { await db.execute(`UPDATE para_resource_projects SET project_id = ? WHERE project_id = ?`, [newId, oldId]); } catch { /* table may not exist yet */ }
      }

      if (entityType === 'area') {
        await db.execute(`UPDATE para_projects SET area_id = ? WHERE area_id = ?`, [newId, oldId]);
        try { await db.execute(`UPDATE para_inbox_items SET target_area_id = ? WHERE target_area_id = ?`, [newId, oldId]); } catch { /* column may not exist yet */ }
        try { await db.execute(`UPDATE para_resource_areas SET area_id = ? WHERE area_id = ?`, [newId, oldId]); } catch { /* table may not exist yet */ }
      }

      // Update the primary entity (parent) LAST
      const tableName = entityType === 'project' ? 'para_projects' : 'para_areas';
      await db.execute(`UPDATE ${tableName} SET id = ? WHERE id = ?`, [newId, oldId]);

      logger.debug(`[ID-MIGRATION] ${oldId} → ${newId}`);
    } catch (error) {
      logger.error(`[ID-MIGRATION] Failed to migrate ${oldId} → ${newId}:`, error);
      throw error;
    }
  }

  // Verify no orphaned references
  const orphanedConversations = await db.select<{ count: number }>(
    `SELECT COUNT(*) as count FROM conversations
     WHERE project_id IS NOT NULL
     AND project_id NOT IN (SELECT id FROM para_projects)`
  );
  if (orphanedConversations[0]?.count > 0) {
    logger.error(`[ID-MIGRATION] Verification failed: ${orphanedConversations[0].count} orphaned conversation references`);
    throw new Error('ID migration verification failed — orphaned conversation references');
  }

  // Set migration flag (only on full success + verification pass)
  await db.execute(
    `INSERT OR REPLACE INTO user_preferences (key, value) VALUES ('yaml_ids_migrated', 'true')`
  );

  // Emit event to force store re-hydration
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('para-ids-migrated', {
      detail: { migratedCount: idMap.size }
    }));
  }

  logger.info(`[ID-MIGRATION] Successfully migrated ${idMap.size} entity IDs`);
}
