/**
 * Contacts Subdirectory Initialization
 * Story 4.10: Initialize Contacts Subdirectory
 *
 * Creates the contacts subdirectory index file within ~/Orion/Resources/contacts/.
 * The directory itself is created by resources.ts (Story 4.4).
 * Uses @tauri-apps/plugin-fs for filesystem access.
 */

import { ok, err, Result } from 'neverthrow';
import { stringify } from 'yaml';
import { ensureFile } from './fs-helpers';
import { getResourcesDir } from '@/lib/path-service';
import { logger } from '@/lib/logger';
import { RESOURCES_CONTACTS_DIR } from './resources';
import type { ContactsSubdirIndex } from './schemas/contact';

// =============================================================================
// Constants
// =============================================================================

/** Index filename for the contacts subdirectory */
export const CONTACTS_INDEX_FILENAME = '_index.yaml';

/** Get contacts paths (computed at call time, vault-aware) */
function getContactsPaths() {
  const contactsPath = `${getResourcesDir()}/${RESOURCES_CONTACTS_DIR}`;
  return {
    root: contactsPath,
    index: `${contactsPath}/${CONTACTS_INDEX_FILENAME}`,
  };
}

// =============================================================================
// Types
// =============================================================================

/**
 * Result of Contacts index initialization
 */
export interface ContactsIndexInitResult {
  /** Whether the index file was created (false if already existed) */
  created: boolean;
  /** Path to the index file */
  indexPath: string;
}

/**
 * Error during Contacts index initialization
 */
export interface ContactsIndexInitError {
  /** Error code for categorization */
  code: 'FS_ERROR' | 'WRITE_ERROR' | 'UNKNOWN_ERROR';
  /** Human-readable error message */
  message: string;
  /** Original error, if any */
  cause?: Error | unknown;
}

// =============================================================================
// Helper Functions
// =============================================================================

/**
 * Get the default empty contacts subdirectory index
 *
 * Creates a new index object with:
 * - version: 1
 * - generated_at: current timestamp
 * - contacts: empty array
 * - stats: all zeros
 *
 * @returns A valid ContactsSubdirIndex object
 */
function getDefaultContactsIndex(): ContactsSubdirIndex {
  return {
    version: 1,
    generated_at: new Date().toISOString(),
    contacts: [],
    stats: {
      total: 0,
      people: 0,
      organizations: 0,
    },
  };
}

// =============================================================================
// Main Initialization Function
// =============================================================================

/**
 * Initialize the Contacts subdirectory index file
 *
 * Creates ~/Orion/Resources/contacts/_index.yaml if it doesn't exist.
 * The contacts directory itself is created by initResourcesDirectory() in resources.ts.
 *
 * This function is idempotent - calling it multiple times will not error
 * if the index file already exists.
 *
 * @returns Result with creation info or error
 *
 * @example
 * const result = await initContactsIndex();
 * if (result.isOk()) {
 *   // result.value.indexPath → 'Orion/Resources/_contacts.yaml'
 *   // result.value.created → true
 * } else {
 *   console.error('Failed:', result.error.message);
 * }
 */
export async function initContactsIndex(): Promise<
  Result<ContactsIndexInitResult, ContactsIndexInitError>
> {
  try {
    const paths = getContactsPaths();

    // Create default index
    const index = getDefaultContactsIndex();
    const yamlContent = stringify(index);

    try {
      const fileCreated = await ensureFile(paths.index, yamlContent);
      if (fileCreated) {
        logger.debug(`[PARA] Created contacts index: ${paths.index}`);
        return ok({
          created: true,
          indexPath: paths.index,
        });
      } else {
        logger.debug(`[PARA] Contacts index already exists: ${paths.index}`);
        return ok({
          created: false,
          indexPath: paths.index,
        });
      }
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);

      logger.error(`[PARA] Contacts index write failed: ${errorMessage}`);

      return err({
        code: 'WRITE_ERROR',
        message: `Failed to write contacts index file: ${errorMessage}`,
        cause: error,
      });
    }
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : String(error);

    logger.error(`[PARA] Contacts index initialization failed: ${errorMessage}`);

    return err({
      code: 'FS_ERROR',
      message: `Failed to initialize contacts index: ${errorMessage}`,
      cause: error,
    });
  }
}
