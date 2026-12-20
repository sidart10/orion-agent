/**
 * Classify Folders
 *
 * Categorize folders by type for documentation generation.
 * Types:
 *   code       — Contains code files (generates API.md + README.md)
 *   navigation — Contains subdirectories only (generates README.md only)
 *   skip       — Empty or no relevant content
 *
 * Accepts piped output from get-modules-by-depth or a single directory path.
 *
 * Ported from CCW tools/classify-folders.ts (245 LOC).
 */

import { readdirSync, statSync, existsSync } from 'node:fs';
import { resolve, extname } from 'node:path';

// Code file extensions
const CODE_EXTENSIONS = [
  '.ts', '.tsx', '.js', '.jsx',
  '.py', '.go', '.java', '.rs',
  '.c', '.cpp', '.cs', '.rb',
  '.php', '.swift', '.kt',
];

/**
 * Count code files in a directory (non-recursive).
 * @param {string} dirPath
 * @returns {number}
 */
function countCodeFiles(dirPath) {
  try {
    const entries = readdirSync(dirPath, { withFileTypes: true });
    return entries.filter(e => {
      if (!e.isFile()) return false;
      const ext = extname(e.name).toLowerCase();
      return CODE_EXTENSIONS.includes(ext);
    }).length;
  } catch {
    return 0;
  }
}

/**
 * Count subdirectories in a directory.
 * @param {string} dirPath
 * @returns {number}
 */
function countSubdirs(dirPath) {
  try {
    const entries = readdirSync(dirPath, { withFileTypes: true });
    return entries.filter(e => e.isDirectory() && !e.name.startsWith('.')).length;
  } catch {
    return 0;
  }
}

/**
 * Determine folder type.
 * @param {string} dirPath
 * @returns {{ type: 'code'|'navigation'|'skip', codeFiles: number, subdirs: number }}
 */
function classifyFolder(dirPath) {
  const codeFiles = countCodeFiles(dirPath);
  const subdirs = countSubdirs(dirPath);

  if (codeFiles > 0) {
    return { type: 'code', codeFiles, subdirs }; // Generates API.md + README.md
  } else if (subdirs > 0) {
    return { type: 'navigation', codeFiles, subdirs }; // README.md only
  } else {
    return { type: 'skip', codeFiles, subdirs }; // Empty or no relevant content
  }
}

/**
 * Parse input from get_modules_by_depth format.
 * Format: depth:N|path:./path|files:N|types:[ext,ext]|has_claude:yes/no
 * @param {string} line
 * @returns {Record<string, string>}
 */
function parseModuleInput(line) {
  const parts = {};
  line.split('|').forEach(part => {
    const idx = part.indexOf(':');
    if (idx > 0) {
      const key = part.slice(0, idx);
      const value = part.slice(idx + 1);
      parts[key] = value;
    }
  });
  return parts;
}

/**
 * Classify folders by type for documentation generation.
 *
 * @param {object} params
 * @param {string} [params.input] - Piped input from get_modules_by_depth (one module per line, or JSON)
 * @param {string} [params.path] - Single directory path to classify
 * @returns {object} Result with total, by_type, results, output
 */
export function classifyFolders(params = {}) {
  const { input, path: targetPath } = params;

  if (!input && !targetPath) {
    return { error: 'Either "input" or "path" parameter is required' };
  }

  const results = [];

  try {
    // Mode 1: Process piped input from get_modules_by_depth
    if (input) {
      let lines;

      // Check if input is JSON (from ccw tool exec output)
      if (input.trim().startsWith('{')) {
        try {
          const jsonInput = JSON.parse(input);
          // Handle output from get_modules_by_depth tool (wrapped in result)
          const output = jsonInput.result?.output || jsonInput.output;
          if (output && typeof output === 'string') {
            lines = output.split('\n');
          } else {
            lines = [input];
          }
        } catch {
          // Not JSON, treat as line-delimited text
          lines = input.split('\n');
        }
      } else {
        lines = input.split('\n');
      }

      for (const line of lines) {
        if (!line.trim()) continue;

        const parsed = parseModuleInput(line);
        const folderPath = parsed.path;

        if (!folderPath) continue;

        const basePath = targetPath ? resolve(process.cwd(), targetPath) : process.cwd();
        const fullPath = resolve(basePath, folderPath);

        if (!existsSync(fullPath) || !statSync(fullPath).isDirectory()) {
          continue;
        }

        const classification = classifyFolder(fullPath);

        results.push({
          path: folderPath,
          type: classification.type,
          code_files: classification.codeFiles,
          subdirs: classification.subdirs,
        });
      }
    }
    // Mode 2: Classify a single directory
    else if (targetPath) {
      const fullPath = resolve(process.cwd(), targetPath);

      if (!existsSync(fullPath)) {
        return { error: `Directory not found: ${fullPath}` };
      }

      if (!statSync(fullPath).isDirectory()) {
        return { error: `Not a directory: ${fullPath}` };
      }

      const classification = classifyFolder(fullPath);

      results.push({
        path: targetPath,
        type: classification.type,
        code_files: classification.codeFiles,
        subdirs: classification.subdirs,
      });
    }

    // Format output
    const output = results.map(r =>
      `${r.path}|${r.type}|code:${r.code_files}|dirs:${r.subdirs}`
    ).join('\n');

    return {
      total: results.length,
      by_type: {
        code: results.filter(r => r.type === 'code').length,
        navigation: results.filter(r => r.type === 'navigation').length,
        skip: results.filter(r => r.type === 'skip').length,
      },
      results,
      output,
    };
  } catch (err) {
    return { error: `Failed to classify folders: ${err.message}` };
  }
}
