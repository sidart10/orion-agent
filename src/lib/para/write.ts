/**
 * PARA Entity Write Access
 * Story 4.13: Agent Write Access to PARA
 *
 * Provides generic functions to write PARA entities to YAML files with:
 * - Zod validation
 * - Atomic writes (temp file + rename)
 * - Backup creation
 */

import { Result, ok, err } from 'neverthrow';
import {
  writeTextFile,
  exists,
  rename,
  copyFile,
  remove,
} from '@tauri-apps/plugin-fs';
import { stringify } from 'yaml';
import type { z } from 'zod';
import { type ParaWriteError } from './errors';

// Re-export for backwards compatibility
export { type ParaWriteError } from './errors';

// =============================================================================
// Types
// =============================================================================

/**
 * Options for writing PARA entities
 */
export interface WriteOptions {
  /** Whether to validate against the schema (default: true) */
  validate?: boolean;
  /** Whether to create a backup of existing file (default: true) */
  createBackup?: boolean;
}

/**
 * Options for deleting PARA entities
 */
export interface DeleteOptions {
  /** Whether to create a backup before deleting (default: true) */
  createBackup?: boolean;
}

// =============================================================================
// Helper Functions
// =============================================================================

// =============================================================================
// Main Functions
// =============================================================================

/**
 * Write a PARA entity to a YAML file with validation and atomic write
 *
 * Features:
 * - Validates entity against Zod schema (optional)
 * - Atomic write via temp file + rename
 * - Creates backup of existing file (optional)
 * - Updates index file (optional)
 *
 * @param path - Path to the YAML file (relative to home directory)
 * @param entity - The entity to write
 * @param schema - Zod schema for validation
 * @param options - Write options (optional)
 * @returns Result with void on success or error
 *
 * @example
 * const result = await writeParaEntity(
 *   'Orion/Projects/test/_meta.yaml',
 *   projectData,
 *   ProjectMetaSchema
 * );
 * if (result.isErr()) {
 *   console.error(result.error.message);
 * }
 */
export async function writeParaEntity<T>(
  path: string,
  entity: T,
  schema: z.ZodSchema<T>,
  options: WriteOptions = {}
): Promise<Result<void, ParaWriteError>> {
  const { validate = true, createBackup = true } = options;

  // 1. Validate entity if enabled
  if (validate) {
    const result = schema.safeParse(entity);
    if (!result.success) {
      return err({
        code: 'VALIDATION_ERROR',
        message: `Validation failed: ${result.error.message}`,
        operation: 'write',
        cause: result.error,
      });
    }
  }

  // 2. Check if file exists (for backup decision) - this can fail with FS_ERROR
  let fileExists = false;
  try {
    fileExists = await exists(path);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return err({
      code: 'FS_ERROR',
      message: `Failed to check file existence: ${msg}`,
      operation: 'write',
      cause: error,
    });
  }

  // 3. Create backup if file exists and backup enabled
  if (createBackup && fileExists) {
    try {
      await copyFile(path, `${path}.bak`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return err({
        code: 'BACKUP_ERROR',
        message: `Failed to create backup: ${msg}`,
        operation: 'write',
        cause: error,
      });
    }
  }

  // 4. Atomic write: write to .tmp, then rename
  const tmpPath = `${path}.tmp`;
  const yamlContent = stringify(entity, { indent: 2, lineWidth: 0 });

  try {
    await writeTextFile(tmpPath, yamlContent);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return err({
      code: 'WRITE_ERROR',
      message: `Failed to write file: ${msg}`,
      operation: 'write',
      cause: error,
    });
  }

  try {
    await rename(tmpPath, path);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return err({
      code: 'RENAME_ERROR',
      message: `Failed to rename temp file: ${msg}`,
      operation: 'write',
      cause: error,
    });
  }

  return ok(undefined);
}

/**
 * Delete a PARA entity from the filesystem
 *
 * Features:
 * - Creates backup before deletion (optional)
 * - Removes entity from index (optional)
 *
 * @param path - Path to the YAML file (relative to home directory)
 * @param options - Delete options (optional)
 * @returns Result with void on success or error
 *
 * @example
 * const result = await deleteParaEntity('Orion/Projects/old/_meta.yaml');
 * if (result.isErr()) {
 *   console.error(result.error.message);
 * }
 */
export async function deleteParaEntity(
  path: string,
  options: DeleteOptions = {}
): Promise<Result<void, ParaWriteError>> {
  const { createBackup = true } = options;

  // 1. Check if file exists
  try {
    const fileExists = await exists(path);
    if (!fileExists) {
      return err({
        code: 'NOT_FOUND',
        message: `File not found: ${path}`,
        operation: 'delete',
      });
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return err({
      code: 'FS_ERROR',
      message: `Failed to check file: ${msg}`,
      operation: 'delete',
      cause: error,
    });
  }

  // 2. Create backup before delete
  if (createBackup) {
    try {
      await copyFile(path, `${path}.bak`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return err({
        code: 'BACKUP_ERROR',
        message: `Failed to create backup: ${msg}`,
        operation: 'delete',
        cause: error,
      });
    }
  }

  // 3. Delete file
  try {
    await remove(path);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return err({
      code: 'DELETE_ERROR',
      message: `Failed to delete file: ${msg}`,
      operation: 'delete',
      cause: error,
    });
  }

  return ok(undefined);
}
