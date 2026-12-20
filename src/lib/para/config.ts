/**
 * Orion Config Functions
 * Story 4.1b: Initialize Orion Config
 *
 * Provides functions for creating, loading, and managing the Orion config file.
 * Uses @tauri-apps/plugin-fs for filesystem access and YAML for serialization.
 */

import { ok, err, Result } from 'neverthrow';
import { stringify } from 'yaml';
import { OrionConfigSchema, type OrionConfig } from './schemas/config';
import { ORION_SYSTEM_DIR } from './paths';
import { ensureFile } from './fs-helpers';
import { getOrionRoot } from '@/lib/path-service';
import { logger } from '@/lib/logger';
import { readParaEntity, type ParaReadError } from './read';

// =============================================================================
// Constants
// =============================================================================

/** Config filename */
export const CONFIG_FILENAME = 'config.yaml';

/** Get config path (computed at call time, vault-aware) */
function getConfigPath(): string {
  return `${getOrionRoot()}/${ORION_SYSTEM_DIR}/${CONFIG_FILENAME}`;
}

// =============================================================================
// Types
// =============================================================================

/**
 * Result of config initialization
 */
export interface ConfigInitResult {
  /** Whether the config file was created (false if already existed) */
  created: boolean;
  /** Path to the config file (relative to home) */
  path: string;
}

/**
 * Error during config operations
 */
export interface ConfigError {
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
// Config Functions
// =============================================================================

/**
 * Get the default Orion configuration
 *
 * Creates a new config object with:
 * - version: 1
 * - created_at: current timestamp
 * - para_root: "~/Orion"
 * - preferences: default values
 *
 * @returns A valid OrionConfig object
 *
 * @example
 * const config = getDefaultConfig();
 * // config.version → 1
 */
export function getDefaultConfig(): OrionConfig {
  return {
    version: 1,
    created_at: new Date().toISOString(),
    para_root: '~/Orion',
    preferences: {
      theme: 'system',
      archive_after_days: 30,
    },
  };
}

/**
 * Initialize the Orion config file
 *
 * Creates ~/Orion/.orion/config.yaml with default values if it doesn't exist.
 * This function is idempotent - calling it multiple times will not overwrite
 * an existing config file.
 *
 * @returns Result with creation info or error
 *
 * @example
 * const result = await initOrionConfig();
 * if (result.isOk()) {
 *   // result.value.created → true
 * }
 */
export async function initOrionConfig(): Promise<
  Result<ConfigInitResult, ConfigError>
> {
  const configPath = getConfigPath();

  try {
    // Create default config
    const config = getDefaultConfig();
    const yamlContent = stringify(config);

    const fileCreated = await ensureFile(configPath, yamlContent);

    if (fileCreated) {
      logger.debug(`[PARA] Created config file: ${configPath}`);
      return ok({ created: true, path: configPath });
    } else {
      logger.debug(`[PARA] Config file already exists: ${configPath}`);
      return ok({ created: false, path: configPath });
    }
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : String(error);

    logger.error(`[PARA] Config initialization failed: ${errorMessage}`);

    return err({
      code: 'FS_ERROR',
      message: `Failed to initialize config file: ${errorMessage}`,
      cause: error,
    });
  }
}

/**
 * Load and validate the Orion config file
 *
 * Reads ~/Orion/.orion/config.yaml, parses YAML, and validates against schema.
 * Applies defaults for any missing optional fields.
 *
 * Uses the generic readParaEntity() abstraction (Story 4.12 refactor).
 *
 * @returns Result with validated config or error
 *
 * @example
 * const result = await loadConfig();
 * if (result.isOk()) {
 *   // result.value.preferences.theme → 'system'
 * }
 */
export async function loadConfig(): Promise<Result<OrionConfig, ConfigError>> {
  const configPath = getConfigPath();
  const result = await readParaEntity(configPath, OrionConfigSchema);

  if (result.isOk()) {
    logger.debug(`[PARA] Loaded config from ${configPath}`);
  }

  // Map ParaReadError to ConfigError (same structure, just different type name)
  return result.mapErr((error: ParaReadError): ConfigError => ({
    code: error.code,
    message: error.message,
    cause: error.cause,
  }));
}
