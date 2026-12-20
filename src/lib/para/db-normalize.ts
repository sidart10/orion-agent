/**
 * PARA Database Path Normalization
 * Phase 4.5: Vault-Aware PARA Init
 *
 * Normalizes legacy PARA entity paths in the database to absolute
 * vault-scoped paths. Handles 4 historical path formats:
 *
 * 1. "Orion/Areas/slug" (relative, from seedDefaultAreas)
 * 2. "~/Orion/Projects/slug" (tilde-prefixed, from rebuild.ts)
 * 3. "/Users/.../Projects/slug/_meta.yaml" (absolute with _meta.yaml suffix)
 * 4. "/Users/.../Areas/slug" (absolute, correct -- no change needed)
 *
 * Idempotent: already-normalized paths don't match any UPDATE pattern.
 * Called from database initialization after seedDefaultAreas.
 */

import { getOrionRoot } from '@/lib/path-service';
import { logger } from '@/lib/logger';
import type { IDatabase } from '@/db/types';

// Tables that store PARA entity paths
const PARA_TABLES = [
  'para_projects',
  'para_areas',
  'para_resources',
  'para_inbox_items',
  'para_contacts',
] as const;

export interface NormalizeResult {
  /** Number of tables that were processed */
  tablesProcessed: number;
  /** Number of tables skipped (did not exist) */
  tablesSkipped: number;
}

/**
 * Normalize PARA entity paths in the database.
 * Converts legacy relative/tilde paths to absolute vault-scoped paths.
 * Idempotent -- already-normalized paths don't match any update pattern.
 *
 * @param db - Database connection (IDatabase interface)
 * @returns Summary of normalization results
 */
export async function normalizeDbPaths(db: IDatabase): Promise<NormalizeResult> {
  const vaultRoot = getOrionRoot();
  let tablesProcessed = 0;
  let tablesSkipped = 0;

  for (const table of PARA_TABLES) {
    try {
      // Check if table exists before running updates
      const tableExists = await db.select<{ name: string }>(
        `SELECT name FROM sqlite_master WHERE type='table' AND name=?`,
        [table]
      );

      if (tableExists.length === 0) {
        tablesSkipped++;
        continue;
      }

      // Step 1: Strip /_meta.yaml suffix (from useParaSync absolute paths)
      // Must run BEFORE relative path fixes to avoid double transformation
      await db.execute(
        `UPDATE ${table} SET path = REPLACE(path, '/_meta.yaml', '')
         WHERE path LIKE '%/_meta.yaml'`
      );

      // Step 2: Fix relative paths: "Orion/Areas/slug" -> absolute
      // substr(path, 6) skips "Orion" (5 chars) + the following character
      // to get "/Areas/slug", then prepends vault root
      await db.execute(
        `UPDATE ${table} SET path = ? || substr(path, 6) WHERE path LIKE 'Orion/%'`,
        [vaultRoot]
      );

      // Step 3: Fix tilde paths: "~/Orion/Areas/slug" -> absolute
      // substr(path, 8) skips "~/Orion" (7 chars) + the following character
      // to get "/Areas/slug", then prepends vault root
      await db.execute(
        `UPDATE ${table} SET path = ? || substr(path, 8) WHERE path LIKE '~/Orion/%'`,
        [vaultRoot]
      );

      // Step 4: Dedup -- after normalization, same path may appear twice
      // Keep the row with the highest rowid (most recently inserted)
      await db.execute(
        `DELETE FROM ${table} WHERE rowid NOT IN (
          SELECT MAX(rowid) FROM ${table} GROUP BY path
        )`
      );

      tablesProcessed++;
    } catch (error) {
      // Non-fatal: log and continue to next table
      const msg = error instanceof Error ? error.message : String(error);
      logger.warn(`[PARA] Path normalization failed for ${table}: ${msg}`);
    }
  }

  logger.info(
    `[PARA] Path normalization complete: ${tablesProcessed} tables processed, ${tablesSkipped} skipped`
  );

  return { tablesProcessed, tablesSkipped };
}
