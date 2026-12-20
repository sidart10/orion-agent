/**
 * Spec Loader Tool (CLI entry point)
 *
 * Core loading logic for the spec system. Reads index caches, filters specs
 * by readMode and keyword match, loads MD content, merges by dimension
 * priority, and formats output for CLI or Hook consumption.
 *
 * Single entry point: loadSpecs(options) -> SpecLoadResult
 *
 * Data flow:
 *   Keywords -> IndexCache -> Filter(required + keyword-matched) ->
 *   MDLoader -> PriorityMerger -> OutputFormatter
 *
 * NOTE: This file is named spec-loader-tool.mjs to avoid collision with
 * the existing spec-loader.mjs (MCP tool for workflow YAML specs).
 * This file handles the *markdown frontmatter* spec system.
 *
 * Ported from CCW tools/spec-loader.ts (472 LOC)
 */

import matter from 'gray-matter';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import {
  getDimensionIndex,
  SPEC_DIMENSIONS,
  SPEC_CATEGORIES,
} from './spec-index-builder.mjs';

import {
  extractKeywords,
  calculateMatchScore,
} from './spec-keyword-extractor.mjs';

// ============================================================================
// Constants
// ============================================================================

/**
 * Dimension priority for merge ordering.
 * Lower number = loaded first (lower priority, gets overridden).
 * Higher number = loaded last (higher priority, overrides).
 */
const DIMENSION_PRIORITY = {
  personal: 1,
  specs: 2,
};

/**
 * Priority weight for ordering specs within a dimension.
 */
const SPEC_PRIORITY_WEIGHT = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
};

// ============================================================================
// Public API
// ============================================================================

/**
 * Load specs based on options.
 *
 * Pipeline:
 *   1. Extract keywords from options.keywords, stdinData, or empty
 *   2. For each dimension: read index cache (fallback to on-the-fly build)
 *   3. Filter: all required specs + optional specs with keyword match
 *   4. Load MD file content (strip frontmatter)
 *   5. Merge by dimension priority
 *   6. Check length and truncate if needed
 *   7. Format for CLI (markdown) or Hook (JSON)
 *
 * @param {object} options
 * @param {string} options.projectPath - Absolute path to the project root
 * @param {string} [options.dimension] - Specific dimension to load (loads all if omitted)
 * @param {string} [options.category] - Workflow stage category filter
 * @param {string[]} [options.keywords] - Pre-extracted keywords
 * @param {'cli'|'hook'} options.outputFormat - Output format
 * @param {object} [options.stdinData] - Raw stdin data from Claude Code hook
 * @param {boolean} [options.debug] - Enable debug logging to stderr
 * @param {number} [options.maxLength] - Maximum content length in characters (default: 8000)
 * @param {boolean} [options.truncateOnExceed] - Whether to truncate (default: true)
 * @returns {Promise<object>} SpecLoadResult
 */
export async function loadSpecs(options) {
  const { projectPath, outputFormat, debug, category } = options;

  // Get injection control settings
  const maxLength = options.maxLength ?? 8000;
  const truncateOnExceed = options.truncateOnExceed ?? true;

  // Step 1: Resolve keywords
  const keywords = resolveKeywords(options);

  if (debug) {
    debugLog(`Extracted ${keywords.length} keywords: [${keywords.join(', ')}]`);
    if (category) {
      debugLog(`Category filter: ${category}`);
    }
  }

  // Step 2: Determine which dimensions to process
  const dimensions = options.dimension
    ? [options.dimension]
    : [...SPEC_DIMENSIONS];

  // Step 3: For each dimension, read index and filter specs
  const allLoadedSpecs = [];
  let totalScanned = 0;

  for (const dim of dimensions) {
    const index = await getDimensionIndex(projectPath, dim);
    totalScanned += index.entries.length;

    const { required, matched } = filterSpecs(index, keywords, category);

    if (debug) {
      debugLog(
        `[${dim}] scanned=${index.entries.length} required=${required.length} matched=${matched.length}`
      );
    }

    // Step 4: Load content for filtered entries
    const entriesToLoad = [...required, ...matched];
    const loaded = loadSpecContent(projectPath, entriesToLoad);
    allLoadedSpecs.push(...loaded);
  }

  if (debug) {
    debugLog(
      `Total: scanned=${totalScanned} loaded=${allLoadedSpecs.length}`
    );
  }

  // Step 5: Merge by dimension priority
  const mergedContent = mergeByPriority(allLoadedSpecs);

  // Step 6: Check length and truncate if needed
  const originalLength = mergedContent.length;
  let finalContent = mergedContent;
  let truncated = false;

  if (originalLength > maxLength && truncateOnExceed) {
    // Truncate content, preserving complete sections where possible
    finalContent = truncateContent(mergedContent, maxLength);
    truncated = true;

    if (debug) {
      debugLog(`Content truncated: ${originalLength} -> ${finalContent.length} (max: ${maxLength})`);
    }
  }

  // Step 7: Format output
  const matchedTitles = allLoadedSpecs.map(s => s.title);
  const content = formatOutput(finalContent, matchedTitles, outputFormat);
  const format = outputFormat === 'cli' ? 'markdown' : 'json';

  const percentage = Math.round((originalLength / maxLength) * 100);

  return {
    content,
    format,
    matchedSpecs: matchedTitles,
    totalLoaded: allLoadedSpecs.length,
    contentLength: {
      original: originalLength,
      final: finalContent.length,
      maxLength,
      truncated,
      percentage: Math.min(percentage, 100),
    },
  };
}

// ============================================================================
// Core Functions
// ============================================================================

/**
 * Filter specs by readMode, category, and keyword match.
 *
 * - required: all entries with readMode === 'required' (and matching category if specified)
 * - matched: entries with readMode === 'optional' that have keyword intersection
 *
 * @param {object} index - The dimension index to filter
 * @param {string[]} keywords - Extracted prompt keywords
 * @param {string} [category] - Optional category filter for workflow stage
 * @returns {{ required: object[], matched: object[] }}
 */
export function filterSpecs(index, keywords, category) {
  const required = [];
  const matched = [];

  for (const entry of index.entries) {
    // Category filter: skip if category specified and doesn't match
    // 'general' category always passes through (applies to all stages)
    if (category && entry.category !== category && entry.category !== 'general') {
      continue;
    }

    if (entry.readMode === 'required') {
      required.push(entry);
      continue;
    }

    // Optional entries: check keyword intersection
    if (keywords.length > 0 && entry.keywords.length > 0) {
      const score = calculateMatchScore(keywords, entry.keywords);
      if (score > 0) {
        matched.push(entry);
      }
    }
  }

  return { required, matched };
}

/**
 * Merge loaded spec content by dimension priority.
 *
 * Dimension priority order: personal(1) < specs(2).
 * Within a dimension, specs are ordered by priority weight (critical > high > medium > low).
 *
 * @param {object[]} specs - All loaded specs
 * @returns {string} Merged content string ordered by priority
 */
export function mergeByPriority(specs) {
  if (specs.length === 0) {
    return '';
  }

  // Sort by dimension priority (ascending), then by spec priority weight (descending)
  const sorted = [...specs].sort((a, b) => {
    const dimA = DIMENSION_PRIORITY[a.dimension] ?? 0;
    const dimB = DIMENSION_PRIORITY[b.dimension] ?? 0;
    if (dimA !== dimB) {
      return dimA - dimB;
    }
    const priA = SPEC_PRIORITY_WEIGHT[a.priority] ?? 0;
    const priB = SPEC_PRIORITY_WEIGHT[b.priority] ?? 0;
    return priB - priA;
  });

  // Concatenate content with separators
  const sections = [];
  for (const spec of sorted) {
    sections.push(`## ${spec.title}\n\n${spec.content.trim()}`);
  }

  return sections.join('\n\n---\n\n');
}

// ============================================================================
// Internal Helpers
// ============================================================================

/**
 * Resolve keywords from options.
 *
 * Priority:
 *   1. options.keywords (pre-extracted)
 *   2. options.stdinData.user_prompt or options.stdinData.prompt (extract from text)
 *   3. empty array (only required specs will load)
 *
 * @param {object} options
 * @returns {string[]}
 */
function resolveKeywords(options) {
  if (options.keywords && options.keywords.length > 0) {
    return options.keywords;
  }

  const prompt = options.stdinData?.user_prompt || options.stdinData?.prompt;
  if (prompt && typeof prompt === 'string') {
    return extractKeywords(prompt);
  }

  return [];
}

/**
 * Load MD file content for a list of spec entries.
 *
 * Reads each file, strips YAML frontmatter via gray-matter, returns body content.
 * Silently skips files that cannot be read.
 *
 * @param {string} projectPath - Project root directory
 * @param {object[]} entries - Spec index entries to load
 * @returns {object[]} Array of loaded specs with content
 */
function loadSpecContent(projectPath, entries) {
  const loaded = [];

  for (const entry of entries) {
    const filePath = join(projectPath, entry.file);

    if (!existsSync(filePath)) {
      continue;
    }

    let raw;
    try {
      raw = readFileSync(filePath, 'utf-8');
    } catch {
      continue;
    }

    // Strip frontmatter using gray-matter
    let body;
    try {
      const parsed = matter(raw);
      body = parsed.content;
    } catch {
      // Fallback: use raw content if frontmatter parsing fails
      body = raw;
    }

    // Skip empty content
    if (!body.trim()) {
      continue;
    }

    loaded.push({
      title: entry.title,
      dimension: entry.dimension,
      priority: entry.priority,
      content: body,
    });
  }

  return loaded;
}

/**
 * Format the merged content for output.
 *
 * CLI format: markdown with --- separators and section titles.
 * Hook format: JSON { continue: true, systemMessage: '<project-specs>...</project-specs>' }
 *
 * @param {string} mergedContent - Priority-merged spec content
 * @param {string[]} matchedTitles - List of matched spec titles
 * @param {'cli'|'hook'} format - Output format
 * @returns {string}
 */
function formatOutput(mergedContent, matchedTitles, format) {
  if (!mergedContent) {
    if (format === 'hook') {
      return JSON.stringify({ continue: true });
    }
    return '(No matching specs found)';
  }

  if (format === 'cli') {
    // CLI: markdown with header
    const header = `# Project Specs (${matchedTitles.length} loaded)`;
    return `${header}\n\n${mergedContent}`;
  }

  // Hook: JSON with systemMessage wrapped in <project-specs> tags
  const wrappedContent = `<project-specs>\n${mergedContent}\n</project-specs>`;
  return JSON.stringify({
    continue: true,
    systemMessage: wrappedContent,
  });
}

/**
 * Write a debug log message to stderr (avoids polluting stdout for hooks).
 * @param {string} message
 */
function debugLog(message) {
  process.stderr.write(`[spec-loader] ${message}\n`);
}

/**
 * Truncate content to fit within maxLength while preserving complete sections.
 *
 * Strategy: Remove sections from the end (lowest priority) until within limit.
 * Each section is delimited by '\n\n---\n\n' from mergeByPriority.
 *
 * @param {string} content - Full merged content
 * @param {number} maxLength - Maximum allowed length
 * @returns {string} Truncated content string
 */
function truncateContent(content, maxLength) {
  if (content.length <= maxLength) {
    return content;
  }

  // Split by section separator
  const sections = content.split('\n\n---\n\n');

  // Remove sections from the end until we're within limit
  while (sections.length > 1) {
    sections.pop();

    const newContent = sections.join('\n\n---\n\n');
    if (newContent.length <= maxLength) {
      // Add truncation notice
      return newContent + '\n\n---\n\n[Content truncated due to length limit]';
    }
  }

  // If single section is still too long, hard truncate
  const truncatedSection = sections[0]?.substring(0, maxLength - 50) ?? '';
  return truncatedSection + '\n\n[Content truncated due to length limit]';
}
