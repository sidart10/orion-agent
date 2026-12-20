/**
 * PARA Entity Read Access
 * Story 4.12: Agent Read Access to PARA
 *
 * Provides a generic function to read and validate PARA entities from YAML files.
 */

import { Result, ok, err } from 'neverthrow';
import { readTextFile, exists } from '@tauri-apps/plugin-fs';
import { parse } from 'yaml';
import type { z } from 'zod';
import { type ParaReadError } from './errors';
import { readManifest } from './manifest-frontmatter';

// Re-export for backwards compatibility
export { type ParaReadError } from './errors';

// =============================================================================
// Types
// =============================================================================

/**
 * Options for reading PARA entities
 */
export interface ReadOptions {
  /** Whether to validate against the schema (default: true) */
  validate?: boolean;
}

// =============================================================================
// Functions
// =============================================================================

/**
 * Read and validate a PARA entity from a YAML file
 *
 * @param path - Absolute path to the YAML file
 * @param schema - Zod schema for validation
 * @param options - Read options (optional)
 * @returns Result with parsed entity or error
 *
 * @example
 * const result = await readParaEntity(
 *   'Orion/Projects/test/_meta.yaml',
 *   ProjectMetaSchema
 * );
 * if (result.isOk()) {
 *   // result.value.name → 'test-project'
 * }
 */
export async function readParaEntity<S extends z.ZodTypeAny>(
  path: string,
  schema: S,
  options: ReadOptions = {}
): Promise<Result<z.output<S>, ParaReadError>> {
  const { validate = true } = options;

  try {
    // 1. Check if file exists
    const fileExists = await exists(path);
    if (!fileExists) {
      return err({ code: 'NOT_FOUND', message: `File not found: ${path}` });
    }

    // 2. Read file content
    let content: string;
    try {
      content = await readTextFile(path);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return err({
        code: 'READ_ERROR',
        message: `Failed to read file: ${errorMessage}`,
        cause: error,
      });
    }

    // 3. Parse manifest (both formats: index.md frontmatter fence OR legacy
    //    whole-file _meta.yaml). readManifest is tolerant and never throws —
    //    for an index.md it parses the frontmatter fence ONLY, so a body line
    //    that merely looks like `id:` is never surfaced.
    let parsed: unknown;
    const manifest = readManifest(content);
    if (manifest.data !== null) {
      // index.md (frontmatter) OR legacy whole-file _meta.yaml object.
      parsed = manifest.data;
    } else {
      // readManifest yields null for BOTH malformed YAML and a content that
      // legitimately parses to a non-object (e.g. whitespace -> null). Preserve
      // the legacy semantics: distinguish a hard YAML syntax error (PARSE_ERROR
      // with cause) from an empty/null document (fall through to validation).
      try {
        parsed = parse(content); // null for empty/whitespace; throws on bad syntax
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        return err({
          code: 'PARSE_ERROR',
          message: `Failed to parse YAML: ${errorMessage}`,
          cause: error,
        });
      }
    }

    // 4. Validate against schema (optional)
    if (validate) {
      const result = schema.safeParse(parsed);
      if (!result.success) {
        return err({
          code: 'VALIDATION_ERROR',
          message: `Validation failed: ${result.error.message}`,
          cause: result.error,
        });
      }
      return ok(result.data);
    }

    return ok(parsed as z.output<S>);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    return err({
      code: 'FS_ERROR',
      message: `Unexpected error: ${errorMessage}`,
      cause: error,
    });
  }
}
