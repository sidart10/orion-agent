/**
 * PARA Path Constants and Helpers
 * Story 4.1a: Create PARA Root Directory Structure
 * Story 4.14: PARA Path Resolver
 *
 * Defines the directory structure for the Orion PARA filesystem.
 * Path helpers return absolute vault-scoped paths via getOrionRoot().
 */

import { Result, ok, err } from 'neverthrow';
import { type PathResolveError } from './errors';
import { getOrionRoot } from '@/lib/path-service';

// Re-export for backwards compatibility
export { type PathResolveError } from './errors';

// =============================================================================
// Path Constants
// =============================================================================

/** Root directory name for Orion (relative to $HOME) */
export const ORION_ROOT = 'Orion';

/** System directory name (hidden, stores Orion metadata) */
export const ORION_SYSTEM_DIR = '.orion';

// =============================================================================
// PARA Directory Names
// =============================================================================

/** Projects directory - active work with deadlines */
export const PROJECTS_DIR = 'Projects';

/** Areas directory - ongoing responsibilities */
export const AREAS_DIR = 'Areas';

/** Resources directory - reference materials */
export const RESOURCES_DIR = 'Resources';

/** Archive directory - completed/inactive items */
export const ARCHIVE_DIR = 'Archive';

/** Inbox directory - unsorted incoming items */
export const INBOX_DIR = 'Inbox';

// =============================================================================
// Well-Known File Names
// =============================================================================

/** Standard metadata file name used in every PARA entity */
export const META_YAML = '_meta.yaml';

/**
 * New per-entity manifest file name (migration window: `_meta.yaml` -> `index.md`).
 * An `index.md` is a markdown doc with a leading `---` YAML frontmatter fence
 * plus a body; read via {@link readManifest}.
 */
export const INDEX_MD = 'index.md';

/** Claude context file for entity-specific knowledge */
export const CLAUDE_MD = 'CLAUDE.md';

// =============================================================================
// Types
// =============================================================================

/**
 * All Orion directory paths (absolute vault-scoped paths)
 */
export interface OrionPaths {
  /** Root directory: absolute vault root (e.g., /Users/example/Orion/vaults/uid123) */
  root: string;
  /** System directory: {root}/.orion */
  system: string;
  /** Projects directory: {root}/Projects */
  projects: string;
  /** Areas directory: {root}/Areas */
  areas: string;
  /** Resources directory: {root}/Resources */
  resources: string;
  /** Archive directory: {root}/Archive */
  archive: string;
  /** Inbox directory: {root}/Inbox */
  inbox: string;
}

// =============================================================================
// Path Helpers
// =============================================================================

/**
 * Get all Orion directory paths (absolute vault-scoped)
 *
 * @returns Object containing all PARA directory paths as absolute paths
 *
 * @example
 * const paths = getOrionPaths();
 * // paths.root === '/Users/example/Orion/vaults/uid123'
 * // paths.projects === '/Users/example/Orion/vaults/uid123/Projects'
 */
export function getOrionPaths(): OrionPaths {
  const root = getOrionRoot();
  return {
    root,
    system: `${root}/${ORION_SYSTEM_DIR}`,
    projects: `${root}/${PROJECTS_DIR}`,
    areas: `${root}/${AREAS_DIR}`,
    resources: `${root}/${RESOURCES_DIR}`,
    archive: `${root}/${ARCHIVE_DIR}`,
    inbox: `${root}/${INBOX_DIR}`,
  };
}

/**
 * Build a path under the Orion root (absolute vault-scoped)
 *
 * @param segments - Path segments to join under Orion root
 * @returns Absolute path under the active vault root
 *
 * @example
 * buildOrionPath('Projects', 'my-project')
 * // returns '/Users/example/Orion/vaults/uid123/Projects/my-project'
 */
export function buildOrionPath(...segments: string[]): string {
  return [getOrionRoot(), ...segments].join('/');
}

// =============================================================================
// Path Resolver (Story 4.14)
// =============================================================================

/**
 * Build mapping from para:// category names to actual directory paths (absolute vault-scoped).
 * This is a function rather than a constant because the vault root can change at runtime.
 */
function getPathMappings(): Record<string, string> {
  const root = getOrionRoot();
  return {
    projects: `${root}/${PROJECTS_DIR}`,
    areas: `${root}/${AREAS_DIR}`,
    resources: `${root}/${RESOURCES_DIR}`,
    archive: `${root}/${ARCHIVE_DIR}`,
    inbox: `${root}/${INBOX_DIR}`,
    contacts: `${root}/${RESOURCES_DIR}/contacts`,
  };
}

/** Categories that should have .yaml auto-appended for entity files */
const YAML_ENTITY_CATEGORIES = new Set([
  'contacts',
]);

/** Valid category names (static - does not depend on vault root) */
const VALID_CATEGORIES = [
  'projects', 'areas', 'resources', 'archive', 'inbox',
  'contacts',
];

// =============================================================================
// Path Sanitization (Security)
// =============================================================================

/**
 * Sanitize a path to prevent directory traversal and other attacks
 *
 * @param path - The raw path input
 * @returns Result with sanitized path or error
 *
 * Security checks:
 * - Rejects path traversal attempts (..)
 * - Rejects null byte injection
 * - Rejects absolute paths (starting with /)
 * - Normalizes multiple consecutive slashes (preserving para:// scheme)
 */
function sanitizePath(path: string): Result<string, PathResolveError> {
  // Check if this is a para:// scheme URL
  const isParaScheme = /^para:\/\//i.test(path);

  // Reject empty or whitespace-only paths (but allow bare para://)
  if (!path || !path.trim()) {
    return err({
      code: 'NOT_PARA_PATH',
      message: 'Path cannot be empty',
      path,
    });
  }

  // Reject null byte injection (can be used to truncate paths)
  if (path.includes('\0')) {
    return err({
      code: 'NOT_PARA_PATH',
      message: 'Path contains invalid characters (null byte)',
      path,
    });
  }

  // Reject path traversal attempts
  // Check for ".." as a path segment (not as part of a filename like "file..txt")
  // For para:// URLs, check the path portion after the scheme
  const pathToCheck = isParaScheme ? path.replace(/^para:\/\//i, '') : path;
  const segments = pathToCheck.split('/');
  for (const segment of segments) {
    if (segment === '..') {
      return err({
        code: 'NOT_PARA_PATH',
        message: 'Path traversal (..) is not allowed',
        path,
      });
    }
  }

  // Reject absolute paths (except for para:// scheme which we handle)
  if (path.startsWith('/') && !isParaScheme) {
    return err({
      code: 'NOT_PARA_PATH',
      message: 'Absolute paths are not allowed - use para:// or relative paths',
      path,
    });
  }

  // Normalize multiple consecutive slashes to single slash
  // But preserve the para:// scheme (don't collapse to para:/)
  let normalized: string;
  if (isParaScheme) {
    const schemeMatch = path.match(/^para:\/\//i);
    const scheme = schemeMatch ? schemeMatch[0] : 'para://';
    const afterScheme = path.slice(scheme.length);
    const normalizedAfter = afterScheme.replace(/\/+/g, '/');
    normalized = `${scheme}${normalizedAfter}`;
  } else {
    normalized = path.replace(/\/+/g, '/');
  }

  return ok(normalized);
}

/**
 * Resolve a para:// URI or relative path to an actual filesystem path
 *
 * @param path - A para:// URI, Orion-relative path, or category-relative path
 * @returns Result with resolved path or error
 *
 * @example
 * resolveParaPath('para://projects/q1')  // Ok('Orion/Projects/q1')
 * resolveParaPath('Orion/Projects/q1')   // Ok('Orion/Projects/q1')
 * resolveParaPath('projects/q1')         // Ok('Orion/Projects/q1')
 * resolveParaPath('para://contacts/john') // Ok('Orion/Resources/contacts/john.yaml')
 */
export function resolveParaPath(path: string): Result<string, PathResolveError> {
  // Security: Sanitize path before processing
  const sanitizeResult = sanitizePath(path);
  if (sanitizeResult.isErr()) {
    return sanitizeResult;
  }
  const sanitizedPath = sanitizeResult.value;

  // Handle para:// scheme (case-insensitive)
  const paraMatch = sanitizedPath.match(/^para:\/\//i);
  if (paraMatch) {
    const afterScheme = sanitizedPath.slice(paraMatch[0].length);
    return resolveParaScheme(afterScheme);
  }

  // Handle Orion/ passthrough
  if (sanitizedPath === ORION_ROOT || sanitizedPath.startsWith(`${ORION_ROOT}/`)) {
    return ok(sanitizedPath);
  }

  // Handle relative paths starting with a category
  const firstSegment = sanitizedPath.split('/')[0].toLowerCase();
  const mappings = getPathMappings();
  if (mappings[firstSegment]) {
    const rest = sanitizedPath.slice(firstSegment.length);
    return resolveParaScheme(firstSegment + rest);
  }

  // Not a PARA path
  return err({
    code: 'NOT_PARA_PATH',
    message: `Path '${sanitizedPath}' is not a valid PARA path`,
    path: sanitizedPath,
  });
}

/**
 * Resolve path after para:// scheme
 */
function resolveParaScheme(afterScheme: string): Result<string, PathResolveError> {
  const root = getOrionRoot();

  // Handle empty path (para://)
  if (!afterScheme || afterScheme === '/') {
    return ok(root);
  }

  // Normalize: remove leading slash, multiple slashes, trailing slash
  const normalized = afterScheme
    .replace(/^\/+/, '')
    .replace(/\/+/g, '/')
    .replace(/\/+$/, '');

  if (!normalized) {
    return ok(root);
  }

  // Extract category (case-insensitive)
  const segments = normalized.split('/');
  const category = segments[0].toLowerCase();
  const restSegments = segments.slice(1);

  // Check if category is valid
  const mappings = getPathMappings();
  if (!mappings[category]) {
    return err({
      code: 'INVALID_CATEGORY',
      message: `Invalid category '${category}'. Valid categories: ${VALID_CATEGORIES.join(', ')}`,
      category,
      valid: VALID_CATEGORIES,
    });
  }

  // Build the resolved path
  let resolvedPath = mappings[category];
  if (restSegments.length > 0) {
    const restPath = restSegments.join('/');
    resolvedPath = `${resolvedPath}/${restPath}`;

    // Auto-append .yaml for entity categories (if not already present)
    if (YAML_ENTITY_CATEGORIES.has(category) && !restPath.endsWith('.yaml')) {
      resolvedPath = `${resolvedPath}.yaml`;
    }
  }

  return ok(resolvedPath);
}

// =============================================================================
// Entity Type Detection
// =============================================================================

/**
 * Valid entity types for PARA entity detection
 */
export type ParaEntityType =
  | 'project'
  | 'area'
  | 'archive'
  | 'inbox'
  | 'contact';
