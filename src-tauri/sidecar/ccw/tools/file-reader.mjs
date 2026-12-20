/**
 * Shared file reading utilities
 *
 * Ported from CCW utils/file-reader.ts for reuse across read-many and outline tools.
 * Provides binary detection, glob matching, recursive file collection,
 * content reading with pagination, and regex-safe content search.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';

/** Max content per file (truncate if larger) */
export const MAX_CONTENT_LENGTH = 5000;
/** Max files to return */
export const MAX_FILES = 50;
/** Max total content length */
export const MAX_TOTAL_CONTENT = 50000;

/** Common binary extensions to skip */
export const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.ico', '.webp', '.svg',
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.zip', '.tar', '.gz', '.rar', '.7z',
  '.exe', '.dll', '.so', '.dylib',
  '.mp3', '.mp4', '.wav', '.avi', '.mov',
  '.woff', '.woff2', '.ttf', '.eot', '.otf',
  '.pyc', '.class', '.o', '.obj',
]);

/**
 * Check if file is likely binary based on extension.
 * @param {string} filePath
 * @returns {boolean}
 */
export function isBinaryFile(filePath) {
  const ext = extname(filePath).toLowerCase();
  return BINARY_EXTENSIONS.has(ext);
}

/**
 * Convert glob pattern to regex.
 * Supports: *, ?, and brace expansion {a,b,c}
 * @param {string} pattern
 * @returns {RegExp}
 */
export function globToRegex(pattern) {
  // Handle brace expansion: *.{md,json,ts} -> (?:.*\.md|.*\.json|.*\.ts)
  const braceMatch = pattern.match(/^(.*)\{([^}]+)\}(.*)$/);
  if (braceMatch) {
    const [, prefix, options, suffix] = braceMatch;
    const optionList = options.split(',').map(opt => `${prefix}${opt}${suffix}`);
    const expandedPatterns = optionList.map(opt => {
      return opt
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '.*')
        .replace(/\?/g, '.');
    });
    return new RegExp(`^(?:${expandedPatterns.join('|')})$`, 'i');
  }

  // Standard glob conversion
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'i');
}

/**
 * Check if filename matches glob pattern.
 * @param {string} filename
 * @param {string} pattern
 * @returns {boolean}
 */
export function matchesPattern(filename, pattern) {
  const regex = globToRegex(pattern);
  return regex.test(filename);
}

/**
 * Recursively collect files from directory.
 * Skips hidden files/dirs and node_modules.
 * @param {string} dir
 * @param {string|undefined} pattern - Glob pattern to filter by
 * @param {number} maxDepth
 * @param {number} [currentDepth=0]
 * @returns {string[]}
 */
export function collectFiles(dir, pattern, maxDepth, currentDepth = 0) {
  if (currentDepth > maxDepth) return [];

  const files = [];

  try {
    const entries = readdirSync(dir, { withFileTypes: true });

    for (const entry of entries) {
      // Skip hidden files/dirs and node_modules
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;

      const fullPath = join(dir, entry.name);

      if (entry.isDirectory()) {
        files.push(...collectFiles(fullPath, pattern, maxDepth, currentDepth + 1));
      } else if (entry.isFile()) {
        if (!pattern || matchesPattern(entry.name, pattern)) {
          files.push(fullPath);
        }
      }
    }
  } catch {
    // Skip directories we can't read
  }

  return files;
}

/**
 * Read file content with truncation and optional line-based pagination.
 * @param {string} filePath
 * @param {{ maxLength: number, offset?: number, limit?: number }} options
 * @returns {{ content: string, truncated: boolean, totalLines?: number, lineRange?: { start: number, end: number } }}
 */
export function readFileContent(filePath, options) {
  const { maxLength, offset, limit } = options;

  if (isBinaryFile(filePath)) {
    return { content: '[Binary file]', truncated: false };
  }

  try {
    const content = readFileSync(filePath, 'utf8');
    const lines = content.split('\n');
    const totalLines = lines.length;

    // If offset/limit specified, use line-based pagination
    if (offset !== undefined || limit !== undefined) {
      const startLine = Math.min(offset ?? 0, totalLines);
      const endLine = limit !== undefined ? Math.min(startLine + limit, totalLines) : totalLines;
      const selectedLines = lines.slice(startLine, endLine);
      const selectedContent = selectedLines.join('\n');

      const actualEnd = endLine;
      const hasMore = actualEnd < totalLines;

      let finalContent = selectedContent;
      if (selectedContent.length > maxLength) {
        finalContent = selectedContent.substring(0, maxLength) + `\n... (+${selectedContent.length - maxLength} chars)`;
      }

      // Calculate actual line range (handle empty selection)
      const actualLineEnd = selectedLines.length > 0 ? startLine + selectedLines.length - 1 : startLine;

      return {
        content: finalContent,
        truncated: hasMore || selectedContent.length > maxLength,
        totalLines,
        lineRange: { start: startLine, end: actualLineEnd },
      };
    }

    // Default behavior: truncate by character length
    if (content.length > maxLength) {
      return {
        content: content.substring(0, maxLength) + `\n... (+${content.length - maxLength} chars)`,
        truncated: true,
        totalLines,
      };
    }
    return { content, truncated: false, totalLines };
  } catch (error) {
    return { content: `[Error: ${error.message}]`, truncated: false };
  }
}

/**
 * Find regex matches in content with safety protections.
 * - Empty string pattern = "match all" (no filtering) - returns null
 * - Dangerous patterns (zero-width matches) = "match all" for safety - returns null
 * - Validates pattern to prevent infinite loops
 * - Limits iterations to prevent ReDoS attacks
 * - Deduplicates results
 *
 * @param {string} content
 * @param {string} pattern
 * @returns {string[]|null} Array of matching lines, null to match all content, empty array for no matches
 */
export function findMatches(content, pattern) {
  // 1. Empty string pattern = "match all" (no filtering)
  if (!pattern || pattern.length === 0) {
    return null;
  }

  // 2. Pattern length limit
  if (pattern.length > 1000) {
    console.error('[read_file] contentPattern error: Pattern too long (max 1000 characters), returning all content');
    return null;
  }

  // 3. Dangerous pattern detection
  try {
    const testRegex = new RegExp(pattern, 'gm');
    const emptyTest = testRegex.exec('');

    if (emptyTest && emptyTest[0] === '' && emptyTest.index === 0) {
      const secondMatch = testRegex.exec('');
      if (secondMatch && secondMatch.index === 0) {
        console.warn(`[read_file] contentPattern: Dangerous pattern "${pattern.substring(0, 50)}" detected, returning all content`);
        return null;
      }
    }
  } catch (e) {
    console.error(`[read_file] contentPattern: Invalid regex pattern: ${e.message}, returning all content`);
    return null;
  }

  try {
    const regex = new RegExp(pattern, 'gm');
    const matches = [];
    const seen = new Set();
    let match;
    let iterations = 0;
    let lastIndex = -1;
    const MAX_ITERATIONS = 1000;
    const MAX_MATCHES = 10;

    while ((match = regex.exec(content)) !== null && matches.length < MAX_MATCHES) {
      iterations++;

      if (iterations > MAX_ITERATIONS) {
        console.error(`[read_file] contentPattern warning: Exceeded ${MAX_ITERATIONS} iterations for pattern "${pattern.substring(0, 50)}"`);
        break;
      }

      if (match.index === lastIndex) {
        regex.lastIndex = match.index + 1;
        continue;
      }
      lastIndex = match.index;

      const lineStart = content.lastIndexOf('\n', match.index) + 1;
      const lineEnd = content.indexOf('\n', match.index);
      const line = content.substring(lineStart, lineEnd === -1 ? undefined : lineEnd).trim();

      if (!line) continue;

      if (!seen.has(line)) {
        seen.add(line);
        matches.push(line.substring(0, 200));
      }

      if (matches.length >= MAX_MATCHES) break;
    }

    return matches;
  } catch (error) {
    console.error(`[read_file] contentPattern error: ${error.message}`);
    return [];
  }
}
