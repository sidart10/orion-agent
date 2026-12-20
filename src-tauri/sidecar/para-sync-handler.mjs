/**
 * PARA Sync Handler Module
 *
 * Handles toolComplete events and emits paraSync events for PARA filesystem writes.
 * This enables the Rust backend to sync YAML file changes to SQLite.
 *
 * Exports:
 * - handleToolCompleteWithParaSync(event, requestId, emitFn) - Check and emit paraSync
 */

import { homedir } from 'os';
import { stat as fsStat } from 'fs/promises';
import { join, basename } from 'path';
import { getOrionHome, normalizePath, isWithinOrion } from './lib/paths.mjs';

/**
 * PARA directory names for entity type detection.
 * These map to the ~/Orion/ subdirectory structure.
 *
 * Issue #2 (P1): Use capitalized directory names to match macOS filesystem.
 * The Orion directory structure uses: Projects/, Areas/, Resources/, etc.
 */
const PARA_DIRECTORIES = {
  Projects: 'project',
  Areas: 'area',
  Resources: 'resource',
  Inbox: 'inbox',
  Archive: 'archive',
};

/**
 * Tools that perform write operations.
 * Only these tools trigger paraSync events.
 */
const WRITE_TOOLS = ['Write', 'Edit'];

/**
 * Handle toolComplete events and emit paraSync if applicable.
 *
 * @param {Object} event - The toolComplete event
 * @param {string} event.toolName - Tool name (Write, Edit, etc.)
 * @param {boolean} event.isError - Whether tool execution failed
 * @param {Object} event.input - Tool input containing file_path
 * @param {string} requestId - The request ID to include in event
 * @param {Function} emitFn - Function to emit events (called with paraSync event)
 * @param {Object} [options] - Optional configuration
 * @param {Function} [options.statFn] - Function to stat files (defaults to fs/promises stat)
 * @returns {Promise<void>}
 */
export async function handleToolCompleteWithParaSync(event, requestId, emitFn, options = {}) {
  const stat = options.statFn || fsStat;
  // Only handle Write or Edit tools
  if (!event || !WRITE_TOOLS.includes(event.toolName)) {
    return;
  }

  // Skip if the tool had an error
  if (event.isError) {
    return;
  }

  // Get file_path from input, handle missing input gracefully
  const input = event.input;
  if (!input || typeof input.file_path !== 'string') {
    return;
  }

  const rawPath = input.file_path;

  // Expand tilde to home directory
  const expandedPath = rawPath.startsWith('~/')
    ? rawPath.replace(/^~/, homedir())
    : rawPath;

  // Check if this is a PARA path
  const paraInfo = detectParaPath(expandedPath);
  if (!paraInfo) {
    return;
  }

  // Issue #3 (P1): Get actual file mtime instead of using Date.now()
  // This is critical for conflict detection to work correctly
  try {
    const stats = await stat(expandedPath);
    const paraSyncEvent = {
      type: 'paraSync',
      id: requestId,
      entityType: paraInfo.entityType,
      filePath: expandedPath,
      fileMtime: Math.floor(stats.mtimeMs), // Actual file mtime in milliseconds
    };

    emitFn(paraSyncEvent);
  } catch (error) {
    // File may have been deleted between write completion and sync
    // This is rare but can happen - don't emit sync event for non-existent files
    console.warn(`[PARA] Could not stat ${expandedPath}: ${error.message}`);
    // Don't emit sync event - file no longer exists or is inaccessible
  }
}

/**
 * Detect if a path is within the PARA filesystem.
 *
 * @param {string} filePath - Absolute file path
 * @returns {{ entityType: string } | null} - Entity info or null if not PARA
 */
function detectParaPath(filePath) {
  // Must be in ~/Orion/ (separator-safe for Windows)
  if (!isWithinOrion(filePath)) {
    return null;
  }

  // Get the path relative to ~/Orion/ (normalize to forward slashes for consistent parsing)
  const normalizedBase = normalizePath(getOrionHome());
  const relativePath = normalizePath(filePath).slice(normalizedBase.length + 1);

  // Skip .orion/ system directory
  if (relativePath.startsWith('.orion/')) {
    return null;
  }

  // Sync the entity MANIFEST only: the OKF `index.md` (frontmatter fence + body)
  // or the legacy `_meta.yaml`. Everything else (tasks.yaml — SQLite-only since
  // Phase 3, _index.yaml, other YAML/markdown) is not synced.
  //   NOTE: there is no `.yaml/.yml` extension pre-gate anymore — `index.md` IS
  //   the manifest now, so an extension gate would wrongly skip it. The Rust
  //   ParaSync handler only signals "entity changed, refresh from DB" (it does
  //   NOT parse the file), so emitting for an index.md fence is safe.
  const manifestName = basename(normalizePath(filePath));
  if (manifestName !== '_meta.yaml' && manifestName !== 'index.md') {
    return null;
  }

  // Detect entity type from first path segment
  // Issue #2 (P1): Don't lowercase - match exact directory names (Projects, Areas, etc.)
  const firstSegment = relativePath.split('/')[0];
  const entityType = PARA_DIRECTORIES[firstSegment];

  if (!entityType) {
    return null;
  }

  return { entityType };
}
