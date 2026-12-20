/**
 * Inbox Directory Initialization
 * Story 4.6: Create Inbox Directory
 *
 * Creates the Orion Inbox directory structure.
 * Uses @tauri-apps/plugin-fs for filesystem access.
 *
 * NOTE: _queue.yaml creation was removed in the Unified Inbox migration (Phase 0).
 * Existing _queue.yaml files in user vaults are left in place but no longer created.
 */

import { ok, err, Result } from 'neverthrow';
import { ensureDirectory } from './fs-helpers';
import { getInboxDir } from '@/lib/path-service';
import { logger } from '@/lib/logger';

// =============================================================================
// Constants
// =============================================================================

/** Items subdirectory for individual captures */
export const INBOX_ITEMS_DIR = 'items';

/** Get inbox paths (computed at call time, vault-aware) */
function getInboxPaths() {
  const inboxPath = getInboxDir();
  return {
    root: inboxPath,
    items: `${inboxPath}/${INBOX_ITEMS_DIR}`,
  };
}

// =============================================================================
// Types
// =============================================================================

/**
 * Result of Inbox initialization
 */
export interface InboxInitResult {
  /** List of directories/files that were created */
  created: string[];
  /** List of directories/files that already existed */
  skipped: string[];
}

/**
 * Error during Inbox initialization
 */
export interface InboxInitError {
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
 * Initialize the Inbox directory structure
 *
 * Creates the following if they don't exist:
 * - ~/Orion/Inbox/ (inbox root)
 * - ~/Orion/Inbox/items/ (subdirectory for individual captures)
 *
 * This function is idempotent - calling it multiple times will not error
 * if directories already exist.
 *
 * @returns Result with created directories info or error
 *
 * @example
 * const result = await initInboxDirectory();
 * if (result.isOk()) {
 *   // result.value.created → ['Orion/Inbox', 'Orion/Inbox/items']
 * } else {
 *   console.error('Failed:', result.error.message);
 * }
 */
export async function initInboxDirectory(): Promise<
  Result<InboxInitResult, InboxInitError>
> {
  const created: string[] = [];
  const skipped: string[] = [];

  try {
    const paths = getInboxPaths();

    // Create inbox directory (absolute vault-scoped path)
    const inboxCreated = await ensureDirectory(paths.root);
    if (inboxCreated) {
      created.push(paths.root);
    } else {
      skipped.push(paths.root);
    }

    // Create items subdirectory: {inbox}/items
    const itemsCreated = await ensureDirectory(paths.items);
    if (itemsCreated) {
      created.push(paths.items);
    } else {
      skipped.push(paths.items);
    }

    logger.debug(`[PARA] Inbox initialization complete. Created: ${created.length}, Skipped: ${skipped.length}`);

    return ok({
      created,
      skipped,
    });
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : String(error);

    logger.error(`[PARA] Inbox initialization failed: ${errorMessage}`);

    return err({
      code: 'FS_ERROR',
      message: `Failed to initialize Inbox directory: ${errorMessage}`,
      cause: error,
    });
  }
}
