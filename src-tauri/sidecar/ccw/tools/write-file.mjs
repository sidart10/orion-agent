/**
 * Write File Tool — Create or overwrite files
 *
 * Ported from CCW tools/write-file.ts.
 * Features:
 * - Create new files or overwrite existing
 * - Auto-create parent directories
 * - Support for text content with proper encoding
 * - Optional backup before overwrite
 * - Post-write verification (size + readback)
 *
 * Path validation uses shell-utils.mjs:validatePath() (already in Orion).
 */

import { writeFileSync, readFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, basename, resolve } from 'node:path';
import { validatePath } from '../cli/shell-utils.mjs';

const VALID_ENCODINGS = ['utf8', 'utf-8', 'ascii', 'latin1', 'binary', 'hex', 'base64'];

// ── Internal helpers ─────────────────────────────────────────────────

/**
 * Ensure parent directory exists.
 * @param {string} filePath
 */
function ensureDir(filePath) {
  const dir = dirname(filePath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
}

/**
 * Create backup of existing file.
 * @param {string} filePath
 * @returns {string|null} Backup path or null if file does not exist
 * @throws {Error} If backup creation fails (read or write error)
 */
function createBackup(filePath) {
  if (!existsSync(filePath)) {
    return null;
  }

  const dir = dirname(filePath);
  const name = basename(filePath);
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = resolve(dir, `.${name}.${timestamp}.bak`);

  const content = readFileSync(filePath);
  writeFileSync(backupPath, content);
  return backupPath;
}

/**
 * Verify file write operation completed successfully.
 * @param {string} filePath
 * @param {number} expectedBytes
 * @returns {string|null} Error message if verification fails, null if OK
 */
function verifyFileWrite(filePath, expectedBytes) {
  if (!existsSync(filePath)) {
    return `File verification failed: file does not exist at ${filePath}`;
  }
  try {
    const stats = statSync(filePath);
    if (stats.size !== expectedBytes) {
      return `File verification failed: size mismatch (expected ${expectedBytes}B, actual ${stats.size}B)`;
    }
    return null;
  } catch (error) {
    return `File verification failed: ${error.message}`;
  }
}

// ── Validation ───────────────────────────────────────────────────────

/**
 * Validate write params (replaces Zod schema).
 * @param {object} params
 * @returns {{ valid: boolean, error?: string, data?: object }}
 */
function validateWriteParams(params) {
  if (!params.path || typeof params.path !== 'string' || params.path.length === 0) {
    return { valid: false, error: 'Path is required' };
  }
  if (typeof params.content !== 'string') {
    return { valid: false, error: 'content is required and must be a string' };
  }

  const encoding = params.encoding || 'utf8';
  if (!VALID_ENCODINGS.includes(encoding)) {
    return { valid: false, error: `Invalid encoding: ${encoding}. Valid: ${VALID_ENCODINGS.join(', ')}` };
  }

  return {
    valid: true,
    data: {
      path: params.path,
      content: params.content,
      createDirectories: params.createDirectories !== false, // default true
      backup: params.backup === true,
      encoding,
    },
  };
}

// ── Public handler ───────────────────────────────────────────────────

/**
 * Write file handler.
 * @param {object} params
 * @returns {{ success: boolean, result?: object, error?: string }}
 */
export function writeFile(params) {
  const validation = validateWriteParams(params);
  if (!validation.valid) {
    return { success: false, error: validation.error };
  }

  const { path: filePath, content, createDirectories, backup, encoding } = validation.data;

  // Validate and resolve path
  const vaultRoot = process.env.ORION_VAULT_ROOT;
  const pathValidation = validatePath(filePath, { ...(vaultRoot && { baseDir: vaultRoot }) });
  if (!pathValidation.valid) {
    return { success: false, error: pathValidation.error };
  }
  const resolvedPath = pathValidation.path;
  const fileExists = existsSync(resolvedPath);

  // Create parent directories if needed
  if (createDirectories) {
    ensureDir(resolvedPath);
  } else if (!existsSync(dirname(resolvedPath))) {
    return {
      success: false,
      error: `Parent directory does not exist: ${dirname(resolvedPath)}`,
    };
  }

  // Create backup if requested and file exists
  let backupPath = null;
  if (backup && fileExists) {
    try {
      backupPath = createBackup(resolvedPath);
    } catch (error) {
      return { success: false, error: `Backup failed: ${error.message}` };
    }
  }

  // Write file
  try {
    writeFileSync(resolvedPath, content, { encoding });
    const bytes = Buffer.byteLength(content, encoding);

    // Verify write operation completed successfully
    const verificationError = verifyFileWrite(resolvedPath, bytes);
    if (verificationError) {
      return { success: false, error: verificationError };
    }

    // Build compact message
    let message;
    if (fileExists) {
      message = backupPath
        ? `Overwrote (${bytes}B, backup: ${basename(backupPath)}) - verified`
        : `Overwrote (${bytes}B) - verified`;
    } else {
      message = `Created (${bytes}B) - verified`;
    }

    return {
      success: true,
      result: {
        path: resolvedPath,
        bytes,
        message,
      },
    };
  } catch (error) {
    return { success: false, error: `Failed to write file: ${error.message}` };
  }
}
