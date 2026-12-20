/**
 * PARA Sync IPC Wrappers
 *
 * Frontend functions for PARA filesystem sync IPC calls.
 * Handles sync events from sidecar -> Rust -> frontend.
 *
 * Phase 3.5: PARA Filesystem Sync Infrastructure
 */

import { invoke } from '@tauri-apps/api/core';

// =============================================================================
// Types
// =============================================================================

/**
 * Supported PARA entity types for sync operations.
 * Note: 'archive' is handled separately and may not trigger active sync.
 *
 * @remarks Issue #9 (P3): Added JSDoc documentation
 */
export type ParaEntityType = 'project' | 'area' | 'resource' | 'inbox';

/**
 * Parameters for syncing a PARA entity from filesystem to database.
 *
 * @example
 * ```typescript
 * const params: ParaSyncParams = {
 *   entityType: 'project',
 *   filePath: '/Users/example/Orion/Projects/my-project/_meta.yaml',
 *   fileMtime: Date.now(),
 * };
 * ```
 */
export interface ParaSyncParams {
  /** Type of PARA entity being synced */
  entityType: ParaEntityType;
  /** Absolute path to the YAML file (expanded, no tilde) */
  filePath: string;
  /** File modification time in milliseconds since Unix epoch */
  fileMtime: number;
}

/**
 * Discriminated union for PARA sync errors.
 * Each error type includes type-specific context for better error handling.
 *
 * @remarks Issue #11 (P3): Discriminated union pattern for type-safe error handling
 *
 * @example
 * ```typescript
 * function handleError(error: ParaSyncError) {
 *   switch (error.type) {
 *     case 'YAML_PARSE_ERROR':
 *       console.error(`Parse error at line ${error.line}: ${error.message}`);
 *       break;
 *     case 'FILE_NOT_FOUND':
 *       console.error(`File not found: ${error.filePath}`);
 *       break;
 *     case 'DATABASE_ERROR':
 *       console.error(`DB error: ${error.dbError}`);
 *       break;
 *     case 'PERMISSION_DENIED':
 *       console.error(`Access denied: ${error.filePath}`);
 *       break;
 *   }
 * }
 * ```
 */
export type ParaSyncError =
  | { type: 'YAML_PARSE_ERROR'; message: string; filePath: string; line?: number }
  | { type: 'FILE_NOT_FOUND'; message: string; filePath: string }
  | { type: 'DATABASE_ERROR'; message: string; filePath: string; dbError: string }
  | { type: 'PERMISSION_DENIED'; message: string; filePath: string };

/**
 * Result from sync_para_entity Rust command.
 *
 * @remarks
 * The `ok` field indicates overall success/failure.
 * When `ok` is false, `error` contains typed error details.
 * When `ok` is true, the entity data may be available (not modeled here
 * as it's handled by useParaSync hook directly).
 */
export interface ParaSyncResult {
  /** Whether the sync operation succeeded */
  ok: boolean;
  /** Error details when ok=false, undefined when ok=true */
  error?: ParaSyncError;
}

// =============================================================================
// IPC Commands
// =============================================================================

/**
 * Sync a PARA entity from filesystem to SQLite database.
 *
 * Called when sidecar emits a paraSync event indicating a YAML file was modified.
 * The Rust command reads the file, parses YAML, and upserts to the database.
 *
 * @param params - Sync parameters including entity type, file path, and mtime
 * @returns Promise resolving to result with ok status or error details
 * @throws Error if Tauri IPC channel fails (network/process issues)
 */
export async function syncParaEntity(
  params: ParaSyncParams
): Promise<ParaSyncResult> {
  return invoke<ParaSyncResult>('sync_para_entity', {
    entityType: params.entityType,
    filePath: params.filePath,
    fileMtime: params.fileMtime,
  });
}

// =============================================================================
// PARA Search (Gap #3)
// =============================================================================

/**
 * Result from a PARA FTS5 search query
 */
export interface ParaSearchResult {
  entityType: string;
  entityId: string;
  name: string;
  snippet: string;
  rank: number;
}

/**
 * Options for PARA search queries
 */
export interface ParaSearchOptions {
  /** Filter to specific entity types */
  entityTypes?: Array<'project' | 'area' | 'resource' | 'inbox' | 'contact'>;
  /** Maximum results to return (default: 50) */
  maxResults?: number;
}

/**
 * Search PARA entities using FTS5 full-text search
 *
 * @param query - FTS5 query string (supports AND, OR, NOT, phrases, prefix*)
 * @param options - Optional search filters
 * @returns Array of matching entities with snippets
 *
 * @example
 * ```typescript
 * // Simple search
 * const results = await paraSearch('meeting notes');
 *
 * // Phrase search
 * const results = await paraSearch('"weekly review"');
 *
 * // Boolean search
 * const results = await paraSearch('marketing AND campaign');
 *
 * // Filter by type
 * const results = await paraSearch('budget', { entityTypes: ['project'] });
 * ```
 */
export async function paraSearch(
  query: string,
  options?: ParaSearchOptions
): Promise<ParaSearchResult[]> {
  return invoke<ParaSearchResult[]>('para_search', {
    query,
    entityTypes: options?.entityTypes,
    maxResults: options?.maxResults ?? 50,
  });
}

// =============================================================================
// Project Rename
// =============================================================================

/**
 * Rename a PARA project — moves the project folder (when the slug changes),
 * rewrites `_meta.yaml`, and updates the `para_projects` DB row atomically.
 *
 * The project `id` is stable across rename, so sessions (which link via
 * `conversations.project_id`, never name/path) keep resolving with no
 * session-row update.
 *
 * `newSlug` is computed by the caller via `slugify(newName)` — the SAME helper
 * used at create time — so folder naming cannot drift between create and rename.
 *
 * @param projectId - The project id (`proj_…`)
 * @param newName - The new display name (already trimmed by the caller)
 * @param newSlug - `slugify(newName)`; becomes the new `Projects/<slug>/` folder
 * @throws Error if the rename fails (e.g. a folder with `newSlug` already exists)
 */
export async function renameProject(
  projectId: string,
  newName: string,
  newSlug: string
): Promise<void> {
  await invoke('rename_project', { projectId, newName, newSlug });
}

// =============================================================================
// Directory file listing (project Files tab)
// =============================================================================

/**
 * One file from `list_directory_files` (Rust `FileEntry`,
 * serde rename_all = "camelCase"). Flat (non-recursive) listing of a directory,
 * sorted by name, dotfiles skipped, path validated within the vault root.
 */
export interface DirectoryFileEntry {
  name: string;
  /** Absolute path — openable via canvasStore.openFile / shell open. */
  path: string;
  /** Size in bytes. */
  size: number;
  /** Last-modified, unix SECONDS. */
  modified: number;
  /** Lowercase extension without the dot (e.g. "png"), or "" if none. */
  extension: string;
  isDirectory: boolean;
}

/**
 * List files in an absolute directory path (must be within the vault root).
 * Flat / non-recursive — the project Files tab groups the result by type.
 */
export async function listDirectoryFiles(path: string): Promise<DirectoryFileEntry[]> {
  return invoke<DirectoryFileEntry[]>('list_directory_files', { path });
}

// =============================================================================
// Relation Management (Phase 4 — convenience re-exports from relations.ts)
// All operations are frontend-only via db.select/execute, no Rust IPC needed.
// =============================================================================

export {
  linkProjectToArea,
  unlinkProjectFromArea,
  setInboxTarget,
  getEntityRelations,
} from '../para/relations';

export type {
  RelationGraph,
  LinkMeta,
  LinkedEntity,
} from '../para/relations';

// Aggregate summaries (re-export from queries.ts for consistent import path)
export {
  getProjectSummary,
  getAreaSummary,
} from '../para/queries';

export type {
  ProjectSummary,
  AreaSummary,
} from '../para/queries';
