/**
 * Archive Directory Initialization
 * Story 4.5: Create Archive Directory
 *
 * Creates and manages the Archive directory structure for completed/inactive items.
 * Uses @tauri-apps/plugin-fs for filesystem access and YAML for serialization.
 */

import { ok, err, Result } from 'neverthrow';
import { ArchiveIndexSchema, type ArchiveIndex } from './schemas/archive';
import { ensureDirectory } from './fs-helpers';
import { getArchiveDir } from '@/lib/path-service';
import { logger } from '@/lib/logger';
import { readParaEntity, type ParaReadError } from './read';

// =============================================================================
// Path Helpers
// =============================================================================

/** Get archive paths (computed at call time, vault-aware) */
function getArchivePaths() {
  const archivePath = getArchiveDir();
  return {
    root: archivePath,
    projects: `${archivePath}/projects`,
    areas: `${archivePath}/areas`,
    index: `${archivePath}/_index.yaml`,
  };
}

// =============================================================================
// Types
// =============================================================================

/**
 * Result of archive initialization
 */
export interface ArchiveInitResult {
  /** List of directories that were created */
  created: string[];
  /** List of directories that already existed */
  skipped: string[];
  /** Whether the index file was created */
  indexCreated: boolean;
}

/**
 * Error during archive operations
 */
export interface ArchiveError {
  /** Error code for categorization */
  code:
    | 'FS_ERROR'
    | 'WRITE_ERROR'
    | 'READ_ERROR'
    | 'NOT_FOUND'
    | 'PARSE_ERROR'
    | 'VALIDATION_ERROR';
  /** Human-readable error message */
  message: string;
  /** Original error, if any */
  cause?: Error | unknown;
}

// =============================================================================
// Default Index Generator
// =============================================================================

/**
 * Get the default archive index
 *
 * Creates a new index object with:
 * - version: 1
 * - generated_at: current timestamp
 * - archived_items: empty array
 * - stats: all zeroed
 *
 * @returns A valid ArchiveIndex object
 *
 * @example
 * const index = getDefaultArchiveIndex();
 * // index.version → 1
 */
export function getDefaultArchiveIndex(): ArchiveIndex {
  return {
    version: 1,
    generated_at: new Date().toISOString(),
    archived_items: [],
    stats: {
      total: 0,
      projects: 0,
      areas: 0,
    },
  };
}

// =============================================================================
// Main Initialization Function
// =============================================================================

/**
 * Initialize the Archive directory structure
 *
 * Creates the following directories and files if they don't exist:
 * - ~/Orion/Archive/ (root archive directory)
 * - ~/Orion/Archive/projects/ (archived projects)
 * - ~/Orion/Archive/areas/ (archived areas)
 *
 * The archive structure is flat (no YYYY-MM/ date-based subdirectories).
 *
 * This function is idempotent - calling it multiple times will not error
 * if directories/files already exist.
 *
 * @returns Result with created directories info or error
 *
 * @example
 * const result = await initArchiveDirectory();
 * if (result.isOk()) {
 *   // result.value.created → ['Orion/Archive', 'Orion/Archive/projects']
 * } else {
 *   console.error('Failed:', result.error.message);
 * }
 */
export async function initArchiveDirectory(): Promise<
  Result<ArchiveInitResult, ArchiveError>
> {
  const created: string[] = [];
  const skipped: string[] = [];
  const indexCreated = false;

  try {
    const paths = getArchivePaths();

    // Create archive root directory (absolute vault-scoped path)
    const archiveCreated = await ensureDirectory(paths.root);
    if (archiveCreated) {
      created.push(paths.root);
    } else {
      skipped.push(paths.root);
    }

    // Create projects subdirectory: {archive}/projects
    const projectsCreated = await ensureDirectory(paths.projects);
    if (projectsCreated) {
      created.push(paths.projects);
    } else {
      skipped.push(paths.projects);
    }

    // Create areas subdirectory: {archive}/areas
    const areasCreated = await ensureDirectory(paths.areas);
    if (areasCreated) {
      created.push(paths.areas);
    } else {
      skipped.push(paths.areas);
    }

    logger.debug(`[PARA] Archive initialization complete. Created: ${created.length}, Skipped: ${skipped.length}`);

    return ok({ created, skipped, indexCreated });
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : String(error);

    logger.error(`[PARA] Archive initialization failed: ${errorMessage}`);

    return err({
      code: 'FS_ERROR',
      message: `Failed to initialize archive directories: ${errorMessage}`,
      cause: error,
    });
  }
}

// =============================================================================
// Load Archive Index
// =============================================================================

/**
 * Load and validate the archive index file
 *
 * Reads ~/Orion/Archive/_index.yaml, parses YAML, and validates against schema.
 *
 * Uses the generic readParaEntity() abstraction (Story 4.12 refactor).
 *
 * @returns Result with validated index or error
 *
 * @example
 * const result = await loadArchiveIndex();
 * if (result.isOk()) {
 *   // result.value.archived_items.length → 5
 * }
 */
export async function loadArchiveIndex(): Promise<
  Result<ArchiveIndex, ArchiveError>
> {
  const indexPath = getArchivePaths().index;
  const result = await readParaEntity(indexPath, ArchiveIndexSchema);

  if (result.isOk()) {
    logger.debug(`[PARA] Loaded archive index from ${indexPath}`);
  }

  // Map ParaReadError to ArchiveError (same structure, just different type name)
  return result.mapErr((error: ParaReadError): ArchiveError => ({
    code: error.code,
    message: error.message,
    cause: error.cause,
  }));
}
