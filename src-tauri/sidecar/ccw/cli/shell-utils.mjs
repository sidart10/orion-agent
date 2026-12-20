/**
 * Cross-platform shell & path utilities for CCW CLI executor.
 * Ported from CCW shell-escape.ts + path-resolver.ts.
 */
import { resolve, join, relative } from 'path';
import { existsSync, realpathSync } from 'fs';
import { homedir } from 'os';

// ── Shell Escaping ────────────────────────────────────────────────────

/**
 * Escape a command-line argument for Windows cmd.exe.
 * Follows Microsoft C/C++ runtime argv parsing rules:
 *  - Arguments containing spaces, tabs, or quotes must be quoted
 *  - Backslashes are literal unless followed by a quote
 *  - To include a literal quote, use \"
 *  - Backslashes before a quote must be doubled
 *  - Trailing backslashes must be doubled when arg is quoted
 */
export function escapeWindowsArg(arg) {
  if (arg === '') return '""';

  arg = arg.replace(/\r?\n/g, ' ');

  const needsQuoting = /[ \t"\\]/.test(arg);
  if (!needsQuoting) return arg;

  let result = '"';
  for (let i = 0; i < arg.length; i++) {
    let backslashes = 0;
    while (i < arg.length && arg[i] === '\\') {
      backslashes++;
      i++;
    }

    if (i === arg.length) {
      // Trailing backslashes — double them
      result += '\\'.repeat(backslashes * 2);
      break;
    }

    if (arg[i] === '"') {
      // Backslashes before quote — double them, then escaped quote
      result += '\\'.repeat(backslashes * 2 + 1) + '"';
    } else {
      // Backslashes not before quote — literal
      result += '\\'.repeat(backslashes) + arg[i];
    }
  }

  result += '"';
  return result;
}

// ── Path Resolution ───────────────────────────────────────────────────

/**
 * Normalize path separators for the current platform.
 * On Windows, forward slashes become backslashes.
 * On Unix, backslashes become forward slashes.
 */
function normalizePathSeparators(inputPath) {
  if (!inputPath) return inputPath;
  if (process.platform === 'win32') return inputPath.replace(/\//g, '\\');
  return inputPath.replace(/\\/g, '/');
}

/**
 * Resolve a path, handling ~ for home directory.
 * Cross-platform — handles Windows drive-relative paths.
 */
export function resolvePath(inputPath) {
  if (!inputPath) return process.cwd();

  if (inputPath.startsWith('~')) {
    const rest = inputPath.slice(1);
    if (!rest || rest === '/' || rest === '\\') return homedir();
    return join(homedir(), normalizePathSeparators(rest));
  }

  inputPath = normalizePathSeparators(inputPath);

  // Windows drive-relative paths like C:foo → C:\foo
  if (process.platform === 'win32') {
    const m = inputPath.match(/^([a-zA-Z]:)([^\\].*)$/);
    if (m) inputPath = m[1] + '\\' + m[2];
  }

  return resolve(inputPath);
}

// ── Path Validation ───────────────────────────────────────────────────

// Control characters (ASCII 0-31 except tab/newline/carriage-return)
const CONTROL_CHAR_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F]/;

/**
 * Validate and sanitize a user-provided path.
 * Prevents path traversal and control character injection.
 *
 * @param inputPath - The path to validate
 * @param options.baseDir - If set, resolved path must stay under this directory
 * @param options.mustExist - If true, path must exist on disk
 * @param options.allowHome - If true, ~ expansion is allowed
 * @returns {{ valid: boolean, path?: string, error?: string }}
 */
export function validatePath(inputPath, options = {}) {
  const { baseDir, mustExist = false, allowHome = false } = options;

  // Empty / null / undefined
  if (!inputPath || typeof inputPath !== 'string' || inputPath.trim() === '') {
    return { valid: false, error: 'Path is required (empty or null)' };
  }

  // Control characters
  if (CONTROL_CHAR_RE.test(inputPath)) {
    return { valid: false, error: 'Path contains control characters' };
  }

  // Resolve
  let resolved;
  try {
    resolved = resolvePath(allowHome ? inputPath : inputPath.replace(/^~/, '.'));
  } catch {
    return { valid: false, error: 'Path could not be resolved' };
  }

  // Base directory traversal check (pre-symlink)
  if (baseDir) {
    const rel = relative(baseDir, resolved);
    if (rel.startsWith('..')) {
      return { valid: false, error: 'Path traversal outside base directory' };
    }
  }

  // Existence check
  if (mustExist && !existsSync(resolved)) {
    return { valid: false, error: 'Path does not exist' };
  }

  // Symlink resolution — re-check base dir after following symlinks
  if (baseDir && existsSync(resolved)) {
    try {
      const real = realpathSync(resolved);
      const realBase = existsSync(baseDir) ? realpathSync(baseDir) : baseDir;
      const realRel = relative(realBase, real);
      if (realRel.startsWith('..')) {
        return { valid: false, error: 'Symlink resolves outside base directory' };
      }
      resolved = real;
    } catch {
      // realpathSync can fail if intermediate dirs are gone — treat as invalid
      return { valid: false, error: 'Could not resolve symlink' };
    }
  }

  return { valid: true, path: resolved };
}
