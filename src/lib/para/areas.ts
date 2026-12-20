/**
 * Areas Directory Initialization
 * Story 4.3: Create Areas Directory
 *
 * Creates the ~/Orion/Areas directory and initializes the _index.yaml file.
 * Uses @tauri-apps/plugin-fs for filesystem access.
 */

import { ok, err, Result } from 'neverthrow';
import { mkdir, exists, writeTextFile } from '@tauri-apps/plugin-fs';
import { stringify } from 'yaml';
import { ensureDirectory } from './fs-helpers';
import { getAreasDir } from '@/lib/path-service';
import { logger } from '@/lib/logger';
import type { IDatabase } from '@/db';

// =============================================================================
// Types
// =============================================================================

/**
 * Result of Areas directory initialization
 */
export interface AreasInitResult {
  /** List of items that were created */
  created: string[];
  /** List of items that already existed (skipped) */
  skipped: string[];
}

/**
 * Error during Areas initialization
 */
export interface AreasInitError {
  /** Error code for categorization */
  code: 'FS_ERROR' | 'PERMISSION_ERROR' | 'UNKNOWN_ERROR';
  /** Human-readable error message */
  message: string;
  /** Original error, if any */
  cause?: Error | unknown;
}

// =============================================================================
// Main Initialization Function
// =============================================================================

/**
 * Initialize the Areas directory
 *
 * Creates the following if they don't exist:
 * - ~/Orion/Areas/ (directory)
 *
 * This function is idempotent - calling it multiple times will not error
 * if the directory already exists.
 *
 * @returns Result with created items info or error
 *
 * @example
 * const result = await initAreasDirectory();
 * if (result.isOk()) {
 *   // result.value.created → ['Orion/Areas']
 * } else {
 *   console.error('Failed:', result.error.message);
 * }
 */
export async function initAreasDirectory(): Promise<Result<AreasInitResult, AreasInitError>> {
  const created: string[] = [];
  const skipped: string[] = [];

  try {
    // Create areas directory (absolute vault-scoped path)
    const dirPath = getAreasDir();
    const dirCreated = await ensureDirectory(dirPath);
    if (dirCreated) {
      created.push(dirPath);
    } else {
      skipped.push(dirPath);
    }

    logger.debug(`[PARA] Areas initialization complete. Created: ${created.length}, Skipped: ${skipped.length}`);

    return ok({ created, skipped });
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : String(error);

    logger.error(`[PARA] Areas initialization failed: ${errorMessage}`);

    return err({
      code: 'FS_ERROR',
      message: `Failed to initialize Areas directory: ${errorMessage}`,
      cause: error,
    });
  }
}

// =============================================================================
// Default Area Seeding
// =============================================================================

/**
 * Default areas seeded on first run for all users.
 * Stable IDs ensure cross-machine consistency.
 */
export const DEFAULT_AREAS = [
  { id: 'area_health_fitness', name: 'Health & Fitness', slug: 'health-fitness' },
  { id: 'area_finances', name: 'Finances', slug: 'finances' },
  { id: 'area_relationships', name: 'Relationships', slug: 'relationships' },
  { id: 'area_career', name: 'Career & Professional', slug: 'career' },
  { id: 'area_business', name: 'Business', slug: 'business' },
  { id: 'area_learning', name: 'Learning & Education', slug: 'learning' },
  { id: 'area_home', name: 'Home & Living', slug: 'home' },
  { id: 'area_personal_dev', name: 'Personal Development', slug: 'personal-development' },
] as const;

/**
 * Seed default areas on first run.
 *
 * Creates both filesystem `index.md` manifests AND direct DB inserts so areas
 * are available immediately (no sync delay).
 *
 * VAL-1C: fresh areas emit a single `index.md` manifest (frontmatter fence +
 * markdown body) — NOT a legacy `_meta.yaml`. Areas collapse to the single
 * `index.md` (no separate CLAUDE.md for non-projects).
 *
 * Idempotent: checks `areas_seeded` flag in user_preferences.
 * If user already has areas (from previous use), sets flag and skips.
 * If user deletes a default area, it does NOT re-appear.
 */
export async function seedDefaultAreas(db: IDatabase): Promise<void> {
  // Check if already seeded
  const seeded = await db.select<{ value: string }>(
    `SELECT value FROM user_preferences WHERE key = 'areas_seeded'`
  );
  if (seeded[0]?.value === 'true') return;

  // Check if user already has areas
  const existingAreas = await db.select<{ count: number }>(
    `SELECT COUNT(*) as count FROM para_areas`
  );
  if (existingAreas[0]?.count > 0) {
    await db.execute(
      `INSERT OR REPLACE INTO user_preferences (key, value) VALUES ('areas_seeded', 'true')`
    );
    return;
  }

  const areasDir = getAreasDir();
  const now = new Date().toISOString();

  for (const area of DEFAULT_AREAS) {
    // 1. Write index.md manifest to filesystem (VAL-1C — single manifest;
    //    frontmatter fence + minimal markdown body). Never a legacy _meta.yaml.
    const areaDir = `${areasDir}/${area.slug}`;
    try {
      const dirExists = await exists(areaDir);
      if (!dirExists) {
        await mkdir(areaDir, { recursive: true });
      }

      const indexPath = `${areaDir}/index.md`;
      const indexExists = await exists(indexPath);
      if (!indexExists) {
        const frontmatter = stringify({
          id: area.id,
          name: area.name,
          status: 'active',
          slug: area.slug,
        });
        const indexMd = `---\n${frontmatter}---\n# ${area.name}\n`;
        await writeTextFile(indexPath, indexMd);
      }
    } catch (fsError) {
      logger.warn(`[PARA] Failed to write area files for ${area.name}:`, fsError);
      // Continue — DB insert below still works
    }

    // 2. Insert directly to DB (available immediately)
    await db.execute(
      `INSERT OR IGNORE INTO para_areas (id, name, status, path, file_mtime, synced_at, created_at, updated_at)
       VALUES (?, ?, 'active', ?, 0, ?, ?, ?)`,
      [area.id, area.name, `${areasDir}/${area.slug}`, now, now, now]
    );
  }

  // Set flag to prevent re-seeding
  await db.execute(
    `INSERT OR REPLACE INTO user_preferences (key, value) VALUES ('areas_seeded', 'true')`
  );

  logger.info(`[PARA] Seeded ${DEFAULT_AREAS.length} default areas`);
}
