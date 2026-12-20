/**
 * PARA Conflict Detection Module
 *
 * Implements file-wins conflict detection for PARA filesystem sync.
 * The filesystem is always the source of truth.
 *
 * @module para/conflict-detection
 */

import { logger } from '@/lib/logger'

// =============================================================================
// Constants (Issue #7: Extract magic numbers)
// =============================================================================

/**
 * Clock skew tolerance in milliseconds.
 * Handles filesystem timing variations between different systems.
 * A 1-second tolerance accounts for:
 * - FAT32 timestamp granularity (2 seconds)
 * - Network filesystem delays
 * - System clock variations
 */
export const CLOCK_SKEW_TOLERANCE_MS = 1000;

// =============================================================================
// Types
// =============================================================================

/**
 * Result of a conflict check between file and database timestamps.
 */
export interface ConflictCheckResult {
  /** Whether sync should proceed (always true with file-wins policy) */
  shouldSync: boolean;
  /** Whether a conflict was detected (DB newer than file) */
  hasConflict: boolean;
  /** File modification time in Unix milliseconds */
  fileMtime: number;
  /** Last DB sync time in Unix milliseconds, or null if never synced */
  dbSyncedAt: number | null;
}

// =============================================================================
// Functions
// =============================================================================

/**
 * Check for conflicts between file and database timestamps.
 *
 * File-wins policy: Filesystem is source of truth.
 * Even if DB is newer, we sync from file (with a warning).
 *
 * @param fileMtime - File modification time (Unix ms timestamp)
 * @param dbSyncedAt - Last sync time in DB (Unix ms timestamp or null)
 * @returns ConflictCheckResult with shouldSync always true
 */
export function checkConflict(
  fileMtime: number,
  dbSyncedAt: number | null,
): ConflictCheckResult {
  // Determine if there's a conflict: DB is newer than file
  // Note: dbSyncedAt === null means first sync (no conflict)
  // Note: dbSyncedAt === 0 is a valid timestamp (Unix epoch), not null
  // Issue #7: Use clock skew tolerance to handle filesystem timing variations
  const hasConflict =
    dbSyncedAt !== null &&
    (fileMtime + CLOCK_SKEW_TOLERANCE_MS) < dbSyncedAt;

  // Log warning when conflict detected (DB newer than file)
  if (hasConflict) {
    logger.warn(
      `[PARA] Sync conflict detected: file mtime (${fileMtime}) < db sync time (${dbSyncedAt}). ` +
        `File-wins policy: proceeding with file data.`,
    );
  }

  return {
    shouldSync: true, // File-wins policy: always sync
    hasConflict,
    fileMtime,
    dbSyncedAt,
  };
}
