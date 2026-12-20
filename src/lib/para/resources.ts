/**
 * Resources Directory Initialization
 * Story 4.4: Create Resources Directory
 *
 * Creates the Orion Resources directory structure with subdirectories and initializes the index file.
 * Uses @tauri-apps/plugin-fs for filesystem access.
 */

import { ok, err, Result } from 'neverthrow';
import { ensureDirectory } from './fs-helpers';
import { getResourcesDir } from '@/lib/path-service';
import { logger } from '@/lib/logger';

// =============================================================================
// Constants
// =============================================================================

/** Contacts subdirectory for storing contact information */
export const RESOURCES_CONTACTS_DIR = 'contacts';

/** All resource subdirectories */
const RESOURCE_SUBDIRS = [
  RESOURCES_CONTACTS_DIR,
] as const;


// =============================================================================
// Types
// =============================================================================

/**
 * Result of Resources directory initialization
 */
export interface ResourcesInitResult {
  /** List of directories/files that were created */
  created: string[];
  /** List of directories/files that already existed */
  skipped: string[];
  /** Path to the index file */
  indexPath: string;
}

/**
 * Error during Resources initialization
 */
export interface ResourcesInitError {
  /** Error code for categorization */
  code: 'FS_ERROR' | 'WRITE_ERROR' | 'UNKNOWN_ERROR';
  /** Human-readable error message */
  message: string;
  /** Original error, if any */
  cause?: Error | unknown;
}

// =============================================================================
// Main Initialization Function
// =============================================================================

/**
 * Initialize the Resources directory structure
 *
 * Creates the following if they don't exist:
 * - ~/Orion/Resources/ (resources root)
 * - ~/Orion/Resources/contacts/ (contact information)
 *
 * This function is idempotent - calling it multiple times will not error
 * if directories or files already exist.
 *
 * @returns Result with created directories info or error
 *
 * @example
 * const result = await initResourcesDirectory();
 * if (result.isOk()) {
 *   // result.value.created → ['Orion/Resources', 'Orion/Resources/contacts']
 *   // result.value.skipped → [] (if first run)
 * } else {
 *   console.error('Failed:', result.error.message);
 * }
 */
export async function initResourcesDirectory(): Promise<
  Result<ResourcesInitResult, ResourcesInitError>
> {
  const created: string[] = [];
  const skipped: string[] = [];

  try {
    const resourcesPath = getResourcesDir();

    // Create main resources directory (absolute vault-scoped path)
    const mainCreated = await ensureDirectory(resourcesPath);
    if (mainCreated) {
      created.push(resourcesPath);
    } else {
      skipped.push(resourcesPath);
    }

    // Create all subdirectories
    for (const subdir of RESOURCE_SUBDIRS) {
      const subdirPath = `${resourcesPath}/${subdir}`;
      const subdirCreated = await ensureDirectory(subdirPath);
      if (subdirCreated) {
        created.push(subdirPath);
      } else {
        skipped.push(subdirPath);
      }
    }

    logger.debug(`[PARA] Resources initialization complete. Created: ${created.length}, Skipped: ${skipped.length}`);

    return ok({
      created,
      skipped,
      indexPath: `${resourcesPath}/_index.yaml`,
    });
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : String(error);

    logger.error(`[PARA] Resources initialization failed: ${errorMessage}`);

    return err({
      code: 'FS_ERROR',
      message: `Failed to initialize Resources directory: ${errorMessage}`,
      cause: error,
    });
  }
}
