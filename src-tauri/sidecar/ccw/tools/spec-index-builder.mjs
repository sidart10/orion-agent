/**
 * Spec Index Builder
 *
 * Scans spec dimension directories for *.md files, parses YAML frontmatter
 * via gray-matter, and writes .orion/ccw/.spec-index/{dimension}.index.json
 * cache files.
 *
 * Paths:
 *   specs    -> .orion/specs/          (first-class Orion concept)
 *               fallback: .orion/ccw/specs/ (legacy vaults)
 *   personal -> .orion/ccw/personal/   (CCW internal)
 *   index    -> .orion/ccw/.spec-index/ (internal cache, unchanged)
 *
 * Supports 2 dimensions: specs, personal
 *
 * YAML Frontmatter Schema:
 * ---
 * title: "Document Title"
 * dimension: "specs"
 * category: "general"        # general | exploration | planning | execution
 * keywords: ["auth", "security"]
 * readMode: "required"       # required | optional
 * priority: "high"           # critical | high | medium | low
 * ---
 *
 * Ported from CCW tools/spec-index-builder.ts (474 LOC)
 */

import matter from 'gray-matter';
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join, basename, extname, relative } from 'node:path';
import { homedir } from 'node:os';

// Primary path for specs (first-class Orion concept)
const SPECS_PRIMARY_SUBDIR = join('.orion', 'specs');

// ============================================================================
// Constants
// ============================================================================

/**
 * Spec categories for workflow stage-based loading.
 * - general: Applies to all stages (e.g. coding conventions) -- always included
 * - exploration: Code exploration, analysis, codebase understanding
 * - planning: Task planning, roadmap, requirements context
 * - execution: Implementation, coding, deployment context
 * - debug: Debugging, known issues, workarounds, root-cause notes
 * - test: Test conventions, frameworks, coverage, fixtures
 * - review: Code review standards, checklists, approval gates
 * - validation: Verification rules, acceptance criteria, quality checks
 */
export const SPEC_CATEGORIES = ['general', 'exploration', 'planning', 'execution', 'debug', 'test', 'review', 'validation'];

/**
 * The 2 supported spec dimensions.
 * - specs: Project rules and conventions
 * - personal: Personal preferences (supports global ~/.orion/ccw/personal/)
 */
export const SPEC_DIMENSIONS = ['specs', 'personal'];

/**
 * Valid readMode values.
 */
const VALID_READ_MODES = ['required', 'optional'];

/**
 * Valid priority values.
 */
const VALID_PRIORITIES = ['critical', 'high', 'medium', 'low'];

/**
 * Directory names for CCW spec storage and indexing.
 */
const CCW_DIR = '.orion/ccw';
const SPEC_INDEX_DIR = '.spec-index';

// ============================================================================
// Public API
// ============================================================================

/**
 * Get the path to the index JSON file for a given dimension.
 *
 * @param {string} projectPath - Project root directory
 * @param {string} dimension - The dimension name
 * @returns {string} Absolute path to .orion/ccw/.spec-index/{dimension}.index.json
 */
export function getIndexPath(projectPath, dimension) {
  return join(projectPath, CCW_DIR, SPEC_INDEX_DIR, `${dimension}.index.json`);
}

/**
 * Get the path to the dimension directory.
 *
 * For 'specs': returns .orion/specs/ (first-class Orion concept).
 *   Falls back to .orion/ccw/specs/ for legacy vaults that haven't migrated.
 * For other dimensions: returns .orion/ccw/{dimension}/.
 *
 * @param {string} projectPath - Project root directory
 * @param {string} dimension - The dimension name
 * @returns {string} Absolute path to the dimension directory
 */
export function getDimensionDir(projectPath, dimension) {
  if (dimension === 'specs') {
    // Specs are a first-class Orion concept — live at .orion/specs/ (not buried in .orion/ccw/specs/)
    const primaryDir = join(projectPath, SPECS_PRIMARY_SUBDIR);
    if (existsSync(primaryDir)) return primaryDir;
    // Fallback for existing vaults that haven't migrated
    const legacyDir = join(projectPath, CCW_DIR, dimension);
    if (existsSync(legacyDir)) return legacyDir;
    // Default to primary path for new vaults
    return primaryDir;
  }
  return join(projectPath, CCW_DIR, dimension);
}

/**
 * Build the index for a single dimension.
 *
 * Scans the dimension directory for *.md files, parses YAML frontmatter,
 * extracts the 5 required fields, and returns a DimensionIndex.
 *
 * Files with malformed or missing frontmatter are skipped gracefully.
 *
 * @param {string} projectPath - Project root directory
 * @param {string} dimension - The dimension to index (e.g., 'specs')
 * @returns {Promise<{dimension: string, entries: object[], built_at: string}>}
 */
export async function buildDimensionIndex(projectPath, dimension) {
  /** @type {object[]} */
  const entries = [];

  /**
   * Scan a directory and add entries.
   * @param {string} dir
   * @param {'global'|'project'} scope
   */
  const scanDirectory = (dir, scope) => {
    if (!existsSync(dir)) return;

    /** @type {string[]} */
    let files;
    try {
      files = readdirSync(dir).filter(f => extname(f).toLowerCase() === '.md');
    } catch {
      return;
    }

    for (const file of files) {
      const filePath = join(dir, file);
      const entry = parseSpecFile(filePath, dimension, projectPath, scope);
      if (entry) {
        entries.push(entry);
      } else {
        process.stderr.write(
          `[spec-index-builder] Skipping malformed spec file: ${file}\n`
        );
      }
    }
  };

  // For personal dimension, also scan global ~/.orion/ccw/personal/
  if (dimension === 'personal') {
    const globalPersonalDir = join(homedir(), '.orion', 'ccw', 'personal');
    scanDirectory(globalPersonalDir, 'global');
  }

  // Scan project dimension directory
  const dimensionDir = getDimensionDir(projectPath, dimension);
  scanDirectory(dimensionDir, 'project');

  return {
    dimension,
    entries,
    built_at: new Date().toISOString(),
  };
}

/**
 * Build indices for all dimensions and write to .orion/ccw/.spec-index/.
 *
 * Creates .orion/ccw/.spec-index/ directory if it doesn't exist.
 * Writes {dimension}.index.json for each dimension.
 *
 * @param {string} projectPath - Project root directory
 * @returns {Promise<void>}
 */
export async function buildAllIndices(projectPath) {
  const indexDir = join(projectPath, CCW_DIR, SPEC_INDEX_DIR);

  // Ensure .spec-index directory exists
  if (!existsSync(indexDir)) {
    mkdirSync(indexDir, { recursive: true });
  }

  for (const dimension of SPEC_DIMENSIONS) {
    const index = await buildDimensionIndex(projectPath, dimension);
    const indexPath = getIndexPath(projectPath, dimension);

    try {
      writeFileSync(indexPath, JSON.stringify(index, null, 2), 'utf-8');
    } catch (err) {
      // Log but continue with other dimensions
      process.stderr.write(
        `[spec-index-builder] Failed to write index for ${dimension}: ${err.message}\n`
      );
    }
  }
}

/**
 * Read a cached dimension index from disk.
 *
 * @param {string} projectPath - Project root directory
 * @param {string} dimension - The dimension to read
 * @returns {{dimension: string, entries: object[], built_at: string}|null}
 */
export function readCachedIndex(projectPath, dimension) {
  const indexPath = getIndexPath(projectPath, dimension);

  if (!existsSync(indexPath)) {
    return null;
  }

  try {
    const content = readFileSync(indexPath, 'utf-8');
    const parsed = JSON.parse(content);

    // Basic validation
    if (
      parsed &&
      typeof parsed.dimension === 'string' &&
      Array.isArray(parsed.entries) &&
      typeof parsed.built_at === 'string'
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Get the dimension index, using cache if available, otherwise building fresh.
 *
 * @param {string} projectPath - Project root directory
 * @param {string} dimension - The dimension to get
 * @param {boolean} [forceRebuild=false] - Skip cache and rebuild from source files
 * @returns {Promise<{dimension: string, entries: object[], built_at: string}>}
 */
export async function getDimensionIndex(projectPath, dimension, forceRebuild = false) {
  if (!forceRebuild) {
    const cached = readCachedIndex(projectPath, dimension);
    if (cached) {
      return cached;
    }
  }

  // Build fresh and cache
  const index = await buildDimensionIndex(projectPath, dimension);

  const indexDir = join(projectPath, CCW_DIR, SPEC_INDEX_DIR);
  if (!existsSync(indexDir)) {
    mkdirSync(indexDir, { recursive: true });
  }

  const indexPath = getIndexPath(projectPath, dimension);
  try {
    writeFileSync(indexPath, JSON.stringify(index, null, 2), 'utf-8');
  } catch {
    // Cache write failure is non-fatal
  }

  return index;
}

// ============================================================================
// Internal helpers
// ============================================================================

/**
 * Parse a single spec MD file and extract its frontmatter into a SpecIndexEntry.
 *
 * @param {string} filePath - Absolute path to the MD file
 * @param {string} dimension - The dimension this file belongs to
 * @param {string} projectPath - Project root for computing relative paths
 * @param {'global'|'project'} [scope='project']
 * @returns {object|null} SpecIndexEntry if frontmatter is valid, null if malformed/missing
 */
function parseSpecFile(filePath, dimension, projectPath, scope = 'project') {
  let content;
  try {
    content = readFileSync(filePath, 'utf-8');
  } catch {
    return null;
  }

  // Parse frontmatter
  let parsed;
  try {
    parsed = matter(content);
  } catch {
    // Malformed frontmatter - skip
    return null;
  }

  const data = parsed.data;
  // Calculate content length (body only, without frontmatter)
  const contentLength = parsed.content.length;

  // Extract and validate frontmatter fields
  const title = extractString(data, 'title');
  if (!title) {
    // Title is required - use filename as fallback
    const fallbackTitle = basename(filePath, extname(filePath));
    return buildEntry(fallbackTitle, filePath, dimension, projectPath, data, scope, contentLength);
  }

  return buildEntry(title, filePath, dimension, projectPath, data, scope, contentLength);
}

/**
 * Build a SpecIndexEntry from parsed frontmatter data.
 *
 * @param {string} title
 * @param {string} filePath
 * @param {string} dimension
 * @param {string} projectPath
 * @param {object} data
 * @param {'global'|'project'} [scope='project']
 * @param {number} [contentLength=0]
 * @returns {object}
 */
function buildEntry(title, filePath, dimension, projectPath, data, scope = 'project', contentLength = 0) {
  // Compute relative file path from project root using path.relative
  // Normalize to forward slashes for cross-platform consistency
  const relativePath = relative(projectPath, filePath).replace(/\\/g, '/');

  // Extract category with validation (defaults to 'general')
  const rawCategory = extractString(data, 'category');
  const category = isValidCategory(rawCategory) ? rawCategory : 'general';

  // Extract keywords - accept string[] or single string
  const keywords = extractStringArray(data, 'keywords');

  // Extract readMode with validation
  const rawReadMode = extractString(data, 'readMode');
  const readMode = isValidReadMode(rawReadMode) ? rawReadMode : 'optional';

  // Extract priority with validation
  const rawPriority = extractString(data, 'priority');
  const priority = isValidPriority(rawPriority) ? rawPriority : 'medium';

  return {
    title,
    file: relativePath,
    dimension,
    category,
    keywords,
    readMode,
    priority,
    scope,
    contentLength,
  };
}

/**
 * Extract a string value from parsed YAML data.
 * @param {object} data
 * @param {string} key
 * @returns {string|null}
 */
function extractString(data, key) {
  const value = data[key];
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }
  return null;
}

/**
 * Extract a string array from parsed YAML data.
 * Handles both array format and comma-separated string format.
 * @param {object} data
 * @param {string} key
 * @returns {string[]}
 */
function extractStringArray(data, key) {
  const value = data[key];

  if (Array.isArray(value)) {
    return value
      .filter(item => typeof item === 'string')
      .map(s => s.trim())
      .filter(s => s.length > 0);
  }

  if (typeof value === 'string') {
    return value
      .split(',')
      .map(s => s.trim())
      .filter(s => s.length > 0);
  }

  return [];
}

/**
 * Check for valid readMode values.
 * @param {string|null} value
 * @returns {boolean}
 */
function isValidReadMode(value) {
  return value !== null && VALID_READ_MODES.includes(value);
}

/**
 * Check for valid priority values.
 * @param {string|null} value
 * @returns {boolean}
 */
function isValidPriority(value) {
  return value !== null && VALID_PRIORITIES.includes(value);
}

/**
 * Check for valid category values.
 * @param {string|null} value
 * @returns {boolean}
 */
function isValidCategory(value) {
  return value !== null && SPEC_CATEGORIES.includes(value);
}
