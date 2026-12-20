/**
 * PARA Directory Initialization
 * Story 4.1a: Create PARA Root Directory Structure
 *
 * Creates the Orion PARA filesystem structure in the user's home directory.
 * Uses @tauri-apps/plugin-fs for filesystem access.
 */

import { ok, err, Result } from 'neverthrow';
import { ORION_SYSTEM_DIR } from './paths';
import { ensureDirectory } from './fs-helpers';
import { getOrionRoot } from '@/lib/path-service';
import { logger } from '@/lib/logger';

// =============================================================================
// Types
// =============================================================================

/**
 * Result of PARA initialization
 */
export interface ParaInitResult {
  /** List of directories that were created */
  created: string[];
  /** List of directories that already existed */
  skipped: string[];
}

/**
 * Error during PARA initialization
 */
export interface ParaInitError {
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
 * Initialize the PARA root directory structure
 *
 * Creates the following directories if they don't exist:
 * - ~/Orion/ (root)
 * - ~/Orion/.orion/ (system metadata)
 *
 * This function is idempotent - calling it multiple times will not error
 * if directories already exist.
 *
 * @returns Result with created directories info or error
 *
 * @example
 * const result = await initParaRoot();
 * if (result.isOk()) {
 *   // result.value.created → ['Orion', 'Orion/.orion']
 * } else {
 *   console.error('Failed:', result.error.message);
 * }
 */
export async function initParaRoot(): Promise<Result<ParaInitResult, ParaInitError>> {
  const created: string[] = [];
  const skipped: string[] = [];

  try {
    const root = getOrionRoot();

    // Create root directory (absolute vault-scoped path)
    const rootCreated = await ensureDirectory(root);
    if (rootCreated) {
      created.push(root);
    } else {
      skipped.push(root);
    }

    // Create system directory: {root}/.orion
    const systemPath = `${root}/${ORION_SYSTEM_DIR}`;
    const systemCreated = await ensureDirectory(systemPath);
    if (systemCreated) {
      created.push(systemPath);
    } else {
      skipped.push(systemPath);
    }

    logger.debug(`[PARA] Initialization complete. Created: ${created.length}, Skipped: ${skipped.length}`);

    return ok({ created, skipped });
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : String(error);

    logger.error(`[PARA] Initialization failed: ${errorMessage}`);

    return err({
      code: 'FS_ERROR',
      message: `Failed to initialize PARA directories: ${errorMessage}`,
      cause: error,
    });
  }
}
