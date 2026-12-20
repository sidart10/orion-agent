/**
 * Context Packer Tool
 *
 * Pack files into context blobs for prompts and extract keywords for
 * smart context discovery. Combines pattern parsing (@expressions),
 * file packing, keyword extraction, and grep-based smart context.
 *
 * Ported from CCW:
 *   tools/smart-context.ts (230 LOC)
 *   tools/pattern-parser.ts (330 LOC)
 *   tools/context-cache.ts (partial — cache operations)
 *
 * Deviations:
 * - CodexLens stubs replaced with grep-based file discovery
 * - In-memory cache simplified (no MCP server, CLI-only)
 * - Uses existing spec-keyword-extractor for keyword extraction
 * - Uses node:fs for glob matching (no external deps)
 * - @pattern parsing is self-contained (no `glob` npm dep)
 */

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { resolve, isAbsolute, normalize, extname, basename, relative, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { extractKeywords as specExtractKeywords } from './spec-keyword-extractor.mjs';
import { isBinaryFile } from './file-reader.mjs';

// ── Stopwords (smart context, from CCW smart-context.ts) ─────────────

const STOPWORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'could',
  'should', 'may', 'might', 'must', 'shall', 'can', 'need', 'to', 'of',
  'in', 'for', 'on', 'with', 'at', 'by', 'from', 'as', 'into', 'through',
  'during', 'before', 'after', 'above', 'below', 'between', 'under',
  'again', 'further', 'then', 'once', 'here', 'there', 'when', 'where',
  'why', 'how', 'all', 'each', 'few', 'more', 'most', 'other', 'some',
  'such', 'no', 'nor', 'not', 'only', 'own', 'same', 'so', 'than', 'too',
  'very', 'just', 'and', 'but', 'or', 'if', 'because', 'until', 'while',
  'this', 'that', 'these', 'those', 'what', 'which', 'who', 'whom',
  'i', 'you', 'he', 'she', 'it', 'we', 'they', 'my', 'your', 'his', 'her',
  'its', 'our', 'their', 'me', 'him', 'us', 'them',
  'please', 'help', 'want', 'like', 'make', 'use', 'file', 'code', 'add',
  'create', 'update', 'delete', 'remove', 'change', 'modify', 'fix', 'find',
  'get', 'set', 'show', 'display', 'list', 'new', 'now', 'also', 'any',
]);

// ── Default ignore patterns ──────────────────────────────────────────

const DEFAULT_IGNORE_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', '.next',
  '__pycache__', 'venv', '.venv', '.turbo', 'target',
  'coverage', '.nyc_output', '.cache',
]);

const DEFAULT_IGNORE_EXTS = new Set([
  '.pyc', '.pyo', '.class', '.o', '.obj',
]);

// ── Keyword extraction (prompt → keywords, from CCW smart-context.ts) ──

/**
 * Extract meaningful keywords from a natural-language prompt.
 * Uses simple NLP: remove stopwords, extract technical terms.
 * Supplements spec-keyword-extractor with CCW's camelCase/path detection.
 *
 * @param {string} prompt
 * @returns {string[]}
 */
export function extractKeywords(prompt) {
  if (!prompt || typeof prompt !== 'string') return [];

  // Split into words, lowercase, filter stopwords
  const words = prompt
    .toLowerCase()
    .replace(/[^\w\s\-_./]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length > 2 && !STOPWORDS.has(w));

  // Extract technical terms (camelCase, snake_case, file paths, quoted strings)
  const camelCaseMatches = prompt.match(/[a-z][a-z0-9]*[A-Z][a-zA-Z0-9]*/g) || [];
  const snakeCaseMatches = prompt.match(/[a-z]+_[a-z_]+/g) || [];
  const pathMatches = prompt.match(
    /[\w\-./]+\.(ts|tsx|js|jsx|mjs|py|go|rs|java|cpp|c|h|md|json|yaml|yml|toml|css|html)/g
  ) || [];
  // Quoted matches: limit to short quoted strings (max 60 chars) to avoid
  // capturing huge multiline content from large files
  const quotedMatches = (prompt.match(/"([^"\n]{1,60})"|'([^'\n]{1,60})'/g) || []);

  const technicalTerms = [
    ...camelCaseMatches.map(t => t.toLowerCase()),
    ...snakeCaseMatches,
    ...pathMatches,
    ...quotedMatches.map(t => t.replace(/['"]/g, '')),
  ].filter(t => t.length <= 80); // Guard against excessively long terms

  // Combine and deduplicate, prioritize longer terms
  const allKeywords = [...new Set([...technicalTerms, ...words])];

  // Sort by length (longer = more specific), take top 5
  return allKeywords
    .sort((a, b) => b.length - a.length)
    .slice(0, 5);
}

// ── Pattern parsing (@expressions → file lists) ─────────────────────

/**
 * Check if a string contains glob characters.
 * @param {string} pattern
 * @returns {boolean}
 */
function isGlobPattern(pattern) {
  return pattern.includes('*') || pattern.includes('?') ||
    pattern.includes('{') || pattern.includes('[');
}

/**
 * Convert a simple glob pattern to regex.
 * Supports *, **, ?, {a,b,c} brace expansion.
 *
 * @param {string} pattern
 * @returns {RegExp}
 */
function globToRegex(pattern) {
  // Handle brace expansion: *.{md,ts} → (?:.*\.md|.*\.ts)
  const braceMatch = pattern.match(/^(.*)\{([^}]+)\}(.*)$/);
  if (braceMatch) {
    const [, prefix, options, suffix] = braceMatch;
    const alts = options.split(',').map(opt => {
      return escapeAndConvert(`${prefix}${opt}${suffix}`);
    });
    return new RegExp(`^(?:${alts.join('|')})$`);
  }

  return new RegExp(`^${escapeAndConvert(pattern)}$`);
}

/**
 * Escape regex special chars and convert glob wildcards.
 * @param {string} s
 * @returns {string}
 */
function escapeAndConvert(s) {
  return s
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '__DOUBLESTAR__')
    .replace(/\*/g, '[^/]*')
    .replace(/__DOUBLESTAR__/g, '.*')
    .replace(/\?/g, '.');
}

/**
 * Validate that a path is within allowed directories.
 * @param {string} filePath
 * @param {string[]} allowedDirs
 * @returns {boolean}
 */
function isPathAllowed(filePath, allowedDirs) {
  const normed = normalize(filePath);
  return allowedDirs.some(dir => normed.startsWith(normalize(dir)));
}

/**
 * Build allowed directories from cwd + extra dirs.
 * @param {string} cwd
 * @param {string[]} [includeDirs]
 * @returns {string[]}
 */
function buildAllowedDirs(cwd, includeDirs) {
  const allowed = [cwd];
  if (includeDirs) {
    for (const dir of includeDirs) {
      const absDir = isAbsolute(dir) ? dir : resolve(cwd, dir);
      try {
        if (existsSync(absDir) && statSync(absDir).isDirectory()) {
          allowed.push(absDir);
        }
      } catch { /* skip */ }
    }
  }
  return allowed.map(d => normalize(d));
}

/**
 * Recursively collect files matching a glob regex.
 * Skips ignored directories and binary extensions.
 *
 * @param {string} baseDir
 * @param {RegExp} regex
 * @param {Object} opts
 * @param {number} opts.maxFiles
 * @param {Set<string>} opts.collected - mutable set of collected paths
 * @param {string} [currentRelative=''] - relative path from baseDir
 * @returns {void}
 */
function collectMatchingFiles(baseDir, regex, opts, currentRelative = '') {
  if (opts.collected.size >= opts.maxFiles) return;

  const currentDir = currentRelative
    ? join(baseDir, currentRelative)
    : baseDir;

  let entries;
  try {
    entries = readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (opts.collected.size >= opts.maxFiles) return;

    // Skip dot-dirs and ignored dirs
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.') || DEFAULT_IGNORE_DIRS.has(entry.name)) continue;
      const nextRel = currentRelative ? `${currentRelative}/${entry.name}` : entry.name;
      collectMatchingFiles(baseDir, regex, opts, nextRel);
    } else if (entry.isFile()) {
      if (DEFAULT_IGNORE_EXTS.has(extname(entry.name).toLowerCase())) continue;
      const relPath = currentRelative ? `${currentRelative}/${entry.name}` : entry.name;
      if (regex.test(relPath)) {
        opts.collected.add(resolve(baseDir, relPath));
      }
    }
  }
}

/**
 * Parse @expressions and return matched file paths.
 *
 * @param {string[]} patterns - Array of @pattern strings
 * @param {Object} [options]
 * @param {string} [options.cwd] - Working directory
 * @param {string[]} [options.includeDirs] - Additional allowed dirs
 * @param {number} [options.maxFiles] - Max files (default 1000)
 * @returns {{ files: string[], patterns: string[], errors: string[], stats: Object }}
 */
export function parsePatterns(patterns, options = {}) {
  const {
    cwd = process.cwd(),
    includeDirs = [],
    maxFiles = 1000,
  } = options;

  const result = {
    files: [],
    patterns: [],
    errors: [],
    stats: {
      total_files: 0,
      total_patterns: patterns.length,
      matched_patterns: 0,
    },
  };

  const allowedDirs = buildAllowedDirs(cwd, includeDirs);
  const fileSet = new Set();

  for (const expr of patterns) {
    const trimmed = expr.trim();
    // Strip leading @ if present
    const pattern = trimmed.startsWith('@') ? trimmed.slice(1) : trimmed;
    if (!pattern) {
      result.errors.push(`Invalid pattern: ${expr}`);
      continue;
    }

    result.patterns.push(pattern);

    try {
      if (isGlobPattern(pattern)) {
        // Determine base dir for pattern
        let baseDir = cwd;
        let globPattern = pattern;

        // Handle relative path prefix (../, ./)
        if (pattern.startsWith('../') || pattern.startsWith('./')) {
          const parts = pattern.split('/');
          const pathParts = [];
          let i = 0;

          // Extract non-glob path prefix
          while (i < parts.length && (parts[i] === '..' || parts[i] === '.')) {
            pathParts.push(parts[i]);
            i++;
          }
          while (i < parts.length && !isGlobPattern(parts[i])) {
            pathParts.push(parts[i]);
            i++;
          }

          if (pathParts.length > 0) {
            baseDir = resolve(cwd, pathParts.join('/'));
            globPattern = parts.slice(i).join('/') || '**/*';
          }
        }

        // Check base directory is allowed
        if (!isPathAllowed(baseDir, allowedDirs)) {
          result.errors.push(`Pattern ${expr}: base directory not in allowed paths`);
          continue;
        }

        // Collect matching files recursively
        const regex = globToRegex(globPattern);
        const collected = new Set();
        collectMatchingFiles(baseDir, regex, { maxFiles, collected });

        let matchCount = 0;
        for (const file of collected) {
          if (isPathAllowed(file, allowedDirs)) {
            fileSet.add(file);
            matchCount++;
            if (fileSet.size >= maxFiles) break;
          }
        }

        if (matchCount > 0) {
          result.stats.matched_patterns++;
        }
      } else {
        // Exact file path
        const absPath = isAbsolute(pattern) ? pattern : resolve(cwd, pattern);

        if (!isPathAllowed(absPath, allowedDirs)) {
          result.errors.push(`Pattern ${expr}: path not in allowed directories`);
          continue;
        }

        try {
          if (existsSync(absPath) && statSync(absPath).isFile()) {
            fileSet.add(absPath);
            result.stats.matched_patterns++;
          } else {
            result.errors.push(`Pattern ${expr}: file not found`);
          }
        } catch {
          result.errors.push(`Pattern ${expr}: file not found`);
        }
      }
    } catch (err) {
      result.errors.push(`Pattern ${expr}: ${err.message}`);
    }

    if (fileSet.size >= maxFiles) {
      result.errors.push(`Max files limit (${maxFiles}) reached`);
      break;
    }
  }

  result.files = Array.from(fileSet);
  result.stats.total_files = result.files.length;
  return result;
}

// ── File packing ─────────────────────────────────────────────────────

/**
 * Pack files into a single content string with optional metadata headers.
 *
 * @param {string[]} files - Absolute file paths
 * @param {Object} [options]
 * @param {boolean} [options.includeMetadata=true]
 * @param {string} [options.separator='\n\n']
 * @param {number} [options.maxFileSize=1048576] - Max bytes per file (1MB)
 * @returns {{ content: string, packedFiles: string[], skippedFiles: string[], totalBytes: number }}
 */
export function packFiles(files, options = {}) {
  const {
    includeMetadata = true,
    separator = '\n\n',
    maxFileSize = 1024 * 1024,
  } = options;

  const parts = [];
  const packedFiles = [];
  const skippedFiles = [];
  let totalBytes = 0;

  for (const file of files) {
    try {
      if (isBinaryFile(file)) {
        skippedFiles.push(file);
        continue;
      }

      const stats = statSync(file);
      if (stats.size > maxFileSize) {
        skippedFiles.push(file);
        continue;
      }

      const content = readFileSync(file, 'utf-8');

      if (includeMetadata) {
        const header = [
          `=== FILE: ${file} ===`,
          `Size: ${stats.size} bytes`,
          `Modified: ${stats.mtime.toISOString()}`,
          '---',
        ].join('\n');
        parts.push(header + '\n' + content);
      } else {
        parts.push(content);
      }

      packedFiles.push(file);
      totalBytes += content.length;
    } catch {
      skippedFiles.push(file);
    }
  }

  return {
    content: parts.join(separator),
    packedFiles,
    skippedFiles,
    totalBytes,
  };
}

/**
 * Parse @patterns and pack matched files in one call.
 *
 * @param {string[]} patterns
 * @param {Object} [options]
 * @param {string} [options.cwd]
 * @param {string[]} [options.includeDirs]
 * @param {number} [options.maxFiles]
 * @param {boolean} [options.includeMetadata]
 * @param {number} [options.maxFileSize]
 * @returns {{ content: string, parseResult: Object, packedFiles: string[], skippedFiles: string[], totalBytes: number }}
 */
export function parseAndPack(patterns, options = {}) {
  const parseResult = parsePatterns(patterns, options);

  const packResult = packFiles(parseResult.files, {
    includeMetadata: options.includeMetadata,
    maxFileSize: options.maxFileSize,
  });

  return {
    content: packResult.content,
    parseResult,
    packedFiles: packResult.packedFiles,
    skippedFiles: packResult.skippedFiles,
    totalBytes: packResult.totalBytes,
  };
}

// ── Smart context (keyword → file discovery via grep) ────────────────

/**
 * Find relevant files by searching for keywords using grep.
 * Replaces CCW's CodexLens integration (which was a no-op stub).
 *
 * @param {string[]} keywords - Keywords to search for
 * @param {Object} options
 * @param {string} options.cwd - Working directory
 * @param {number} [options.maxFiles=10] - Max files to return
 * @returns {string[]} - Array of matching file paths
 */
function findFilesByKeywords(keywords, options) {
  const { cwd, maxFiles = 10 } = options;
  const allFiles = new Set();
  const filesPerKeyword = keywords.length > 0
    ? Math.ceil(maxFiles / Math.min(keywords.length, 3))
    : maxFiles;

  // Search each keyword (top 3) via grep
  for (const keyword of keywords.slice(0, 3)) {
    if (allFiles.size >= maxFiles) break;

    try {
      // Use grep -rl to find files containing the keyword
      // -l = files only, -r = recursive, --include for code files
      // execFileSync avoids shell injection — args passed as array
      const includeArgs = [
        '--include=*.ts', '--include=*.tsx', '--include=*.js', '--include=*.jsx',
        '--include=*.mjs', '--include=*.py', '--include=*.go', '--include=*.rs',
        '--include=*.java', '--include=*.md', '--include=*.json', '--include=*.yaml',
        '--include=*.yml', '--include=*.toml', '--include=*.css', '--include=*.html',
      ];

      const excludeDirArgs = [
        '--exclude-dir=node_modules', '--exclude-dir=.git', '--exclude-dir=dist',
        '--exclude-dir=build', '--exclude-dir=.next', '--exclude-dir=__pycache__',
        '--exclude-dir=target', '--exclude-dir=coverage', '--exclude-dir=.turbo',
        '--exclude-dir=.venv', '--exclude-dir=venv', '--exclude-dir=.cache',
        '--exclude-dir=.nyc_output',
      ];

      // No shell escaping needed — execFileSync passes args directly to grep
      const result = execFileSync('grep', [
        '-rl', ...includeArgs, ...excludeDirArgs, '-m', '1', '--', keyword, '.',
      ], {
        cwd,
        encoding: 'utf-8',
        timeout: 5000,
        stdio: ['pipe', 'pipe', 'pipe'],
      }).trim();

      if (result) {
        // Limit results per keyword (JS slice replaces shell pipe)
        const lines = result.split('\n');
        for (const line of lines.slice(0, filesPerKeyword)) {
          const filePath = line.trim();
          if (filePath && filePath.length > 0) {
            // Normalize: resolve relative to cwd
            const abs = resolve(cwd, filePath);
            allFiles.add(abs);
            if (allFiles.size >= maxFiles) break;
          }
        }
      }
    } catch {
      // grep returns exit code 1 on no matches — expected
    }
  }

  return Array.from(allFiles).slice(0, maxFiles);
}

/**
 * Generate smart context: extract keywords from text, find relevant files,
 * and return both keywords and file paths.
 *
 * @param {string} text - Entity content or prompt text
 * @param {Object} [options]
 * @param {string} [options.cwd] - Working directory (default: process.cwd())
 * @param {number} [options.maxFiles=10] - Max files to discover
 * @returns {{ files: string[], keywords: string[], searchQuery: string }}
 */
export function generateSmartContext(text, options = {}) {
  const cwd = options.cwd || process.cwd();
  const maxFiles = options.maxFiles || 10;

  if (!text || typeof text !== 'string') {
    return { files: [], keywords: [], searchQuery: '' };
  }

  // Extract keywords using both extractors for best coverage
  const promptKeywords = extractKeywords(text);
  const specKw = specExtractKeywords(text);

  // Merge, deduplicate, take top 5 by length
  const merged = [...new Set([...promptKeywords, ...specKw])]
    .sort((a, b) => b.length - a.length)
    .slice(0, 5);

  if (merged.length === 0) {
    return { files: [], keywords: [], searchQuery: '' };
  }

  const searchQuery = merged.join(' ');
  const files = findFilesByKeywords(merged, { cwd, maxFiles });

  return { files, keywords: merged, searchQuery };
}

/**
 * Format smart context result as a prompt appendage.
 *
 * @param {{ files: string[], keywords: string[], searchQuery: string }} result
 * @param {string} [cwd] - For relative path display
 * @returns {string}
 */
export function formatSmartContext(result, cwd) {
  if (result.files.length === 0) return '';

  const fileLines = result.files.map(f => {
    const display = cwd ? relative(cwd, f) || f : f;
    return `- ${display}`;
  });

  return [
    '',
    '--- SMART CONTEXT ---',
    `Relevant files (searched: "${result.searchQuery}"):`,
    ...fileLines,
    '--- END SMART CONTEXT ---',
    '',
  ].join('\n');
}

// ── CLI command handlers ─────────────────────────────────────────────

/**
 * Handle `ccw context pack` command.
 * Parse @patterns, pack matching files into context blob.
 *
 * @param {string[]} patterns - @pattern strings
 * @param {Object} [options]
 * @param {string} [options.cwd]
 * @param {string[]} [options.includeDirs]
 * @param {boolean} [options.metadata] - include file metadata headers
 * @param {number} [options.maxFileSize]
 * @param {number} [options.maxFiles]
 * @returns {Object}
 */
export function handlePack(patterns, options = {}) {
  if (!patterns || patterns.length === 0) {
    return { error: 'No patterns provided. Usage: ccw context pack "@src/**/*.ts" "@CLAUDE.md"' };
  }

  const result = parseAndPack(patterns, {
    cwd: options.cwd || process.cwd(),
    includeDirs: options.includeDirs,
    includeMetadata: options.metadata !== false,
    maxFileSize: options.maxFileSize,
    maxFiles: options.maxFiles,
  });

  return {
    operation: 'pack',
    files_packed: result.packedFiles.length,
    files_skipped: result.skippedFiles.length,
    total_bytes: result.totalBytes,
    patterns_matched: result.parseResult.stats.matched_patterns,
    patterns_total: result.parseResult.stats.total_patterns,
    content_length: result.content.length,
    content: result.content,
    packed_files: result.packedFiles,
    skipped_files: result.skippedFiles.length > 0 ? result.skippedFiles : undefined,
    errors: result.parseResult.errors.length > 0 ? result.parseResult.errors : undefined,
  };
}

/**
 * Handle `ccw context smart` command.
 * Auto-extract keywords from entity text, find relevant files.
 *
 * @param {string} entityPath - Path to entity file to analyze (or raw text)
 * @param {Object} [options]
 * @param {string} [options.cwd]
 * @param {number} [options.maxFiles]
 * @returns {Object}
 */
export function handleSmart(entityPath, options = {}) {
  if (!entityPath) {
    return { error: 'No entity path or text provided. Usage: ccw context smart <entity-path>' };
  }

  const cwd = options.cwd || process.cwd();

  // Try to read entity path as a file
  let text = entityPath;
  const absPath = isAbsolute(entityPath) ? entityPath : resolve(cwd, entityPath);

  try {
    if (existsSync(absPath) && statSync(absPath).isFile()) {
      text = readFileSync(absPath, 'utf-8');
    }
  } catch {
    // Fall through — treat entityPath as raw text
  }

  const result = generateSmartContext(text, { cwd, maxFiles: options.maxFiles });
  const formatted = formatSmartContext(result, cwd);

  return {
    operation: 'smart',
    keywords: result.keywords,
    search_query: result.searchQuery,
    files_found: result.files.length,
    files: result.files.map(f => relative(cwd, f) || f),
    formatted: formatted || undefined,
  };
}

/**
 * Handle `ccw context keywords` command.
 * Extract keywords from text (combines both extractors).
 *
 * @param {string} text
 * @returns {Object}
 */
export function handleKeywords(text) {
  if (!text) {
    return { error: 'No text provided. Usage: ccw context keywords <text>' };
  }

  const promptKw = extractKeywords(text);
  const specKw = specExtractKeywords(text);
  const merged = [...new Set([...promptKw, ...specKw])]
    .sort((a, b) => b.length - a.length);

  return {
    operation: 'keywords',
    keywords: merged,
    count: merged.length,
    sources: {
      prompt_extractor: promptKw,
      spec_extractor: specKw,
    },
  };
}
