/**
 * PARA Projects Directory Initialization
 * Story 4.2: Create Projects Directory
 *
 * Creates the Orion Projects directory and initializes the project index.
 * Uses @tauri-apps/plugin-fs for filesystem access.
 */

import { ok, err, Result } from 'neverthrow';
import { ensureDirectory } from './fs-helpers';
import { getProjectsDir } from '@/lib/path-service';
import { logger } from '@/lib/logger';

// =============================================================================
// Types
// =============================================================================

/**
 * Result of Projects directory initialization
 */
export interface ProjectsInitResult {
  /** List of paths that were created */
  created: string[];
  /** List of paths that already existed */
  skipped: string[];
}

/**
 * Error during Projects initialization
 */
export interface ProjectsInitError {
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
 * Initialize the PARA Projects directory structure
 *
 * Creates the following if they don't exist:
 * - ~/Orion/Projects/ (directory)
 *
 * This function is idempotent - calling it multiple times will not error
 * if the directory already exists.
 *
 * @returns Result with created paths info or error
 *
 * @example
 * const result = await initProjectsDirectory();
 * if (result.isOk()) {
 *   // result.value.created → ['Orion/Projects']
 * } else {
 *   console.error('Failed:', result.error.message);
 * }
 */
export async function initProjectsDirectory(): Promise<Result<ProjectsInitResult, ProjectsInitError>> {
  const created: string[] = [];
  const skipped: string[] = [];

  try {
    const projectsPath = getProjectsDir();

    // Create Projects directory (absolute vault-scoped path)
    const dirCreated = await ensureDirectory(projectsPath);
    if (dirCreated) {
      created.push(projectsPath);
    } else {
      skipped.push(projectsPath);
    }

    logger.debug(`[PARA] Projects initialization complete. Created: ${created.length}, Skipped: ${skipped.length}`);

    return ok({ created, skipped });
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : String(error);

    logger.error(`[PARA] Projects initialization failed: ${errorMessage}`);

    return err({
      code: 'FS_ERROR',
      message: `Failed to initialize Projects directory: ${errorMessage}`,
      cause: error,
    });
  }
}
