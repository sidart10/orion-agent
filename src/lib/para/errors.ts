/**
 * PARA Unified Error Types
 * Story 4.12, 4.13, 4.14: Agent Access & Path Resolver
 *
 * Centralizes error type definitions for PARA read, write, and path operations.
 * All PARA modules should import error types from this file.
 */

// =============================================================================
// Read Errors (Story 4.12)
// =============================================================================

/**
 * Error codes for PARA read operations
 */
export type ParaReadErrorCode =
  | 'NOT_FOUND'
  | 'READ_ERROR'
  | 'PARSE_ERROR'
  | 'VALIDATION_ERROR'
  | 'FS_ERROR';

/**
 * Error during PARA entity read operations
 */
export interface ParaReadError {
  /** Error code for categorization */
  code: ParaReadErrorCode;
  /** Human-readable error message */
  message: string;
  /** Original error, if any */
  cause?: unknown;
}

// =============================================================================
// Write Errors (Story 4.13)
// =============================================================================

/**
 * Error codes for PARA write operations
 */
export type ParaWriteErrorCode =
  | 'VALIDATION_ERROR'
  | 'WRITE_ERROR'
  | 'RENAME_ERROR'
  | 'BACKUP_ERROR'
  | 'NOT_PARA_PATH'
  | 'FS_ERROR'
  | 'NOT_FOUND'
  | 'DELETE_ERROR';

/**
 * Operation type for write errors - disambiguates NOT_FOUND between contexts
 */
export type ParaWriteOperation = 'write' | 'delete';

/**
 * Error during PARA entity write operations
 *
 * The `operation` field disambiguates error codes that can occur in multiple contexts:
 * - NOT_FOUND with operation='delete' means the file to delete doesn't exist
 * - NOT_FOUND with operation='write' would mean the directory doesn't exist (rare)
 */
export interface ParaWriteError {
  /** Error code for categorization */
  code: ParaWriteErrorCode;
  /** Human-readable error message */
  message: string;
  /** Operation that caused the error - helps disambiguate codes like NOT_FOUND */
  operation?: ParaWriteOperation;
  /** Original error, if any */
  cause?: unknown;
}

// =============================================================================
// Path Resolution Errors (Story 4.14)
// =============================================================================

/**
 * Error codes for path resolution operations
 */
export type PathResolveErrorCode = 'NOT_PARA_PATH' | 'INVALID_CATEGORY';

/**
 * Error during path resolution operations
 */
export interface PathResolveError {
  /** Error code for categorization */
  code: PathResolveErrorCode;
  /** Human-readable error message */
  message: string;
  /** The path that failed resolution */
  path?: string;
  /** The invalid category that was provided */
  category?: string;
  /** List of valid categories */
  valid?: string[];
}

// =============================================================================
// Helper Functions
// =============================================================================

/**
 * Create a ParaReadError with consistent formatting
 */
export function createReadError(
  code: ParaReadErrorCode,
  message: string,
  cause?: unknown
): ParaReadError {
  return { code, message, cause };
}

/**
 * Create a ParaWriteError with consistent formatting
 *
 * @param code - Error code
 * @param message - Human-readable message
 * @param options - Optional cause and operation context
 */
export function createWriteError(
  code: ParaWriteErrorCode,
  message: string,
  options?: { cause?: unknown; operation?: ParaWriteOperation }
): ParaWriteError {
  return { code, message, ...options };
}

/**
 * Create a PathResolveError with consistent formatting
 */
export function createPathError(
  code: PathResolveErrorCode,
  message: string,
  details?: { path?: string; category?: string; valid?: string[] }
): PathResolveError {
  return { code, message, ...details };
}
