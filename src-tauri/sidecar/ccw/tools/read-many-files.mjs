/**
 * Read Many Files Tool — Multi-file batch reading with directory traversal
 *
 * Ported from CCW tools/read-many-files.ts.
 * Features:
 * - Read multiple files at once
 * - Read all files in a directory (with depth control)
 * - Filter files by glob pattern
 * - Content search with regex
 * - Compact output format
 *
 * Path validation uses shell-utils.mjs:validatePath() (already in Orion).
 */

import { existsSync, statSync } from 'node:fs';
import { relative, resolve, isAbsolute } from 'node:path';
import { validatePath } from '../cli/shell-utils.mjs';
import {
  MAX_CONTENT_LENGTH,
  MAX_FILES,
  MAX_TOTAL_CONTENT,
  collectFiles,
  matchesPattern,
  readFileContent,
  findMatches,
} from './file-reader.mjs';

// ── Validation ───────────────────────────────────────────────────────

/**
 * Validate read-many params (replaces Zod schema).
 * @param {object} params
 * @returns {{ valid: boolean, error?: string, data?: object }}
 */
function validateReadManyParams(params) {
  if (!params.paths) {
    return { valid: false, error: 'paths is required' };
  }

  // Normalize paths to array
  let paths;
  if (Array.isArray(params.paths)) {
    paths = params.paths;
  } else if (typeof params.paths === 'string') {
    // Check if it's a JSON-encoded array (MCP client bug workaround)
    const trimmed = params.paths.trim();
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          paths = parsed;
        } else {
          paths = [params.paths];
        }
      } catch {
        paths = [params.paths];
      }
    } else {
      paths = [params.paths];
    }
  } else {
    paths = [String(params.paths)];
  }

  return {
    valid: true,
    data: {
      paths,
      pattern: params.pattern || undefined,
      contentPattern: params.contentPattern || undefined,
      maxDepth: typeof params.maxDepth === 'number' ? params.maxDepth : 3,
      includeContent: params.includeContent !== false, // default true
      maxFiles: typeof params.maxFiles === 'number' ? params.maxFiles : MAX_FILES,
    },
  };
}

// ── Public handler ───────────────────────────────────────────────────

/**
 * Read many files handler.
 * @param {object} params
 * @returns {{ success: boolean, result?: object, error?: string }}
 */
export function readManyFiles(params) {
  const validation = validateReadManyParams(params);
  if (!validation.valid) {
    return { success: false, error: validation.error };
  }

  const { paths, pattern, contentPattern, maxDepth, includeContent, maxFiles } = validation.data;
  const cwd = process.cwd();

  // Collect all files to read
  const allFiles = [];
  const skippedPaths = [];
  const vaultRoot = process.env.ORION_VAULT_ROOT;

  for (const inputPath of paths) {
    // Resolve path — use validatePath for sanitization
    // When vault root is set, constrain reads to the vault (defense-in-depth on top of SDK sandbox)
    const pathValidation = validatePath(inputPath, { allowHome: true, ...(vaultRoot && { baseDir: vaultRoot }) });
    if (!pathValidation.valid) {
      skippedPaths.push({ path: inputPath, reason: pathValidation.error || 'invalid path' });
      continue;
    }
    const resolvedPath = pathValidation.path;

    if (!existsSync(resolvedPath)) {
      skippedPaths.push({ path: inputPath, reason: 'file or directory not found' });
      continue;
    }

    try {
      const stat = statSync(resolvedPath);

      if (stat.isDirectory()) {
        const dirFiles = collectFiles(resolvedPath, pattern, maxDepth);
        allFiles.push(...dirFiles);
      } else if (stat.isFile()) {
        if (!pattern || matchesPattern(relative(cwd, resolvedPath), pattern)) {
          allFiles.push(resolvedPath);
        }
      }
    } catch {
      skippedPaths.push({ path: inputPath, reason: 'unable to read path' });
      continue;
    }
  }

  // Limit files
  const limitedFiles = allFiles.slice(0, maxFiles);
  const totalFiles = allFiles.length;

  // Process files
  const files = [];
  let totalContent = 0;

  for (const filePath of limitedFiles) {
    if (totalContent >= MAX_TOTAL_CONTENT) break;

    let stat;
    try {
      stat = statSync(filePath);
    } catch {
      continue;
    }

    const entry = {
      path: relative(cwd, filePath) || filePath,
      size: stat.size,
    };

    if (includeContent) {
      const remainingSpace = MAX_TOTAL_CONTENT - totalContent;
      const maxLen = Math.min(MAX_CONTENT_LENGTH, remainingSpace);

      const { content, truncated, totalLines, lineRange } = readFileContent(filePath, { maxLength: maxLen });

      if (contentPattern) {
        const matches = findMatches(content, contentPattern);

        if (matches === null) {
          // Empty/dangerous pattern: include all content
          entry.content = content;
          entry.truncated = truncated;
          entry.totalLines = totalLines;
          entry.lineRange = lineRange;
          totalContent += content.length;
        } else if (matches.length > 0) {
          entry.matches = matches;
          entry.content = content;
          entry.truncated = truncated;
          entry.totalLines = totalLines;
          entry.lineRange = lineRange;
          totalContent += content.length;
        } else {
          // No matches: skip file
          continue;
        }
      } else {
        entry.content = content;
        entry.truncated = truncated;
        entry.totalLines = totalLines;
        entry.lineRange = lineRange;
        totalContent += content.length;
      }
    }

    files.push(entry);
  }

  let message = `Read ${files.length} file(s)`;
  if (totalFiles > maxFiles) {
    message += ` (showing ${maxFiles} of ${totalFiles})`;
  }
  if (contentPattern) {
    message += ` matching "${contentPattern}"`;
  }

  return {
    success: true,
    result: {
      files,
      totalFiles,
      message,
      skippedPaths: skippedPaths.length > 0 ? skippedPaths : undefined,
    },
  };
}
