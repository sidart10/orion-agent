/**
 * Edit File Tool — AI-focused file editing
 *
 * Ported from CCW tools/edit-file.ts.
 * Two complementary modes:
 * - update: Content-driven text replacement (AI primary use)
 * - line: Position-driven line operations (precise control)
 *
 * Features:
 * - dryRun mode for previewing changes
 * - Git-style diff output
 * - Multi-edit support in update mode
 * - Auto line-ending adaptation (CRLF/LF)
 * - Fuzzy whitespace matching for update mode
 *
 * Path validation uses shell-utils.mjs:validatePath() (already in Orion).
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve, isAbsolute, dirname } from 'node:path';
import { validatePath } from '../cli/shell-utils.mjs';

// Max lines to show in diff preview
const MAX_DIFF_LINES = 15;

// ── Internal helpers ─────────────────────────────────────────────────

/**
 * Resolve file path and read content.
 * @param {string} filePath
 * @returns {{ resolvedPath: string, content: string }}
 */
function readFile(filePath) {
  const vaultRoot = process.env.ORION_VAULT_ROOT;
  const validation = validatePath(filePath, { mustExist: true, ...(vaultRoot && { baseDir: vaultRoot }) });
  if (!validation.valid) {
    return { error: validation.error };
  }
  const resolvedPath = validation.path;

  try {
    const content = readFileSync(resolvedPath, 'utf8');
    return { resolvedPath, content };
  } catch (error) {
    return { error: `Failed to read file: ${error.message}` };
  }
}

/**
 * Write content to file with optional parent directory creation.
 * @param {string} filePath
 * @param {string} content
 * @param {boolean} [createDirs=false]
 */
function writeToFile(filePath, content, createDirs = false) {
  if (createDirs) {
    const dir = dirname(filePath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
  }
  writeFileSync(filePath, content, 'utf8');
  // Verify write persisted — sandbox-exec can silently swallow writes
  const written = readFileSync(filePath, 'utf8');
  if (written !== content) {
    throw new Error(`Write verification failed for ${filePath} — file content did not change (possible sandbox restriction)`);
  }
}

/**
 * Normalize line endings to LF.
 * @param {string} text
 * @returns {string}
 */
function normalizeLineEndings(text) {
  return text.replace(/\r\n/g, '\n');
}

/**
 * Create unified diff between two strings.
 * @param {string} original
 * @param {string} modified
 * @param {string} filePath
 * @returns {string}
 */
function createUnifiedDiff(original, modified, filePath) {
  const origLines = normalizeLineEndings(original).split('\n');
  const modLines = normalizeLineEndings(modified).split('\n');

  const diffLines = [`--- a/${filePath}`, `+++ b/${filePath}`];

  let i = 0, j = 0;
  let hunk = [];
  let origStart = 0;
  let modStart = 0;

  while (i < origLines.length || j < modLines.length) {
    if (i < origLines.length && j < modLines.length && origLines[i] === modLines[j]) {
      // Context line
      if (hunk.length > 0) {
        hunk.push(` ${origLines[i]}`);
      }
      i++;
      j++;
    } else {
      // Start or continue hunk
      if (hunk.length === 0) {
        origStart = i + 1;
        modStart = j + 1;
        const contextStart = Math.max(0, i - 3);
        for (let c = contextStart; c < i; c++) {
          hunk.push(` ${origLines[c]}`);
        }
        origStart = contextStart + 1;
        modStart = contextStart + 1;
      }

      // Find where lines match again
      let foundMatch = false;
      for (let lookAhead = 1; lookAhead <= 10; lookAhead++) {
        if (
          i + lookAhead < origLines.length &&
          j < modLines.length &&
          origLines[i + lookAhead] === modLines[j]
        ) {
          for (let r = 0; r < lookAhead; r++) {
            hunk.push(`-${origLines[i + r]}`);
          }
          i += lookAhead;
          foundMatch = true;
          break;
        }
        if (
          j + lookAhead < modLines.length &&
          i < origLines.length &&
          modLines[j + lookAhead] === origLines[i]
        ) {
          for (let a = 0; a < lookAhead; a++) {
            hunk.push(`+${modLines[j + a]}`);
          }
          j += lookAhead;
          foundMatch = true;
          break;
        }
      }

      if (!foundMatch) {
        if (i < origLines.length) {
          hunk.push(`-${origLines[i]}`);
          i++;
        }
        if (j < modLines.length) {
          hunk.push(`+${modLines[j]}`);
          j++;
        }
      }
    }

    // Flush hunk if we've had 3 context lines after changes
    const lastChangeIdx = hunk.findLastIndex((l) => l.startsWith('+') || l.startsWith('-'));
    if (lastChangeIdx >= 0 && hunk.length - lastChangeIdx > 3) {
      const origCount = hunk.filter((l) => !l.startsWith('+')).length;
      const modCount = hunk.filter((l) => !l.startsWith('-')).length;
      diffLines.push(`@@ -${origStart},${origCount} +${modStart},${modCount} @@`);
      diffLines.push(...hunk);
      hunk = [];
    }
  }

  // Flush remaining hunk
  if (hunk.length > 0) {
    const origCount = hunk.filter((l) => !l.startsWith('+')).length;
    const modCount = hunk.filter((l) => !l.startsWith('-')).length;
    diffLines.push(`@@ -${origStart},${origCount} +${modStart},${modCount} @@`);
    diffLines.push(...hunk);
  }

  return diffLines.length > 2 ? diffLines.join('\n') : '';
}

// ── Mode: update ─────────────────────────────────────────────────────

/**
 * Update mode — simple text replacement with auto line-ending adaptation.
 * Supports multiple edits via 'edits' array and fuzzy whitespace matching.
 *
 * @param {string} content - Original file content
 * @param {object} params - { oldText?, newText?, replaceAll?, edits?, dryRun? }
 * @param {string} filePath - For diff header
 * @returns {object} UpdateModeResult
 */
function executeUpdateMode(content, params, filePath) {
  const { oldText, newText, replaceAll = false, edits, dryRun = false } = params;

  // Detect original line ending
  const hasCRLF = content.includes('\r\n');
  const normalizedContent = normalizeLineEndings(content);
  const originalContent = normalizedContent;

  let newContent = normalizedContent;
  let replacements = 0;
  const editResults = [];

  // Support multiple edits via 'edits' array
  const editOperations =
    edits || (oldText !== undefined ? [{ oldText, newText: newText || '' }] : []);

  if (editOperations.length === 0) {
    return { error: 'Either "oldText/newText" or "edits" array is required for update mode' };
  }

  for (const edit of editOperations) {
    const normalizedOld = normalizeLineEndings(edit.oldText || '');
    const normalizedNew = normalizeLineEndings(edit.newText || '');

    if (!normalizedOld) {
      editResults.push({ status: 'error', message: 'Empty oldText' });
      continue;
    }

    if (newContent.includes(normalizedOld)) {
      if (replaceAll) {
        const parts = newContent.split(normalizedOld);
        const count = parts.length - 1;
        newContent = parts.join(normalizedNew);
        replacements += count;
        editResults.push({ status: 'replaced_all', count });
      } else {
        newContent = newContent.replace(normalizedOld, normalizedNew);
        replacements += 1;
        editResults.push({ status: 'replaced', count: 1 });
      }
    } else {
      // Try fuzzy match (trimmed whitespace)
      const lines = newContent.split('\n');
      const oldLines = normalizedOld.split('\n');
      let matchFound = false;

      for (let i = 0; i <= lines.length - oldLines.length; i++) {
        const potentialMatch = lines.slice(i, i + oldLines.length);
        const isMatch = oldLines.every(
          (oldLine, j) => oldLine.trim() === potentialMatch[j].trim()
        );

        if (isMatch) {
          // Preserve indentation of first line
          const indent = lines[i].match(/^\s*/)?.[0] || '';
          const newLines = normalizedNew.split('\n').map((line, j) => {
            if (j === 0) return indent + line.trimStart();
            return line;
          });
          lines.splice(i, oldLines.length, ...newLines);
          newContent = lines.join('\n');
          replacements += 1;
          editResults.push({ status: 'replaced_fuzzy', count: 1 });
          matchFound = true;
          break;
        }
      }

      if (!matchFound) {
        editResults.push({ status: 'not_found', oldText: normalizedOld.substring(0, 50) });
      }
    }
  }

  // Restore original line ending
  if (hasCRLF) {
    newContent = newContent.replace(/\n/g, '\r\n');
  }

  // Generate diff if content changed
  let diff = '';
  if (originalContent !== normalizeLineEndings(newContent)) {
    diff = createUnifiedDiff(originalContent, normalizeLineEndings(newContent), filePath);
  }

  return {
    content: newContent,
    modified: content !== newContent,
    status: replacements > 0 ? 'replaced' : 'not found',
    replacements,
    editResults,
    diff,
    dryRun,
    message:
      replacements > 0
        ? `${replacements} replacement(s) made${dryRun ? ' (dry run)' : ''}`
        : 'No matches found',
  };
}

// ── Mode: line ───────────────────────────────────────────────────────

/**
 * Line mode — line-based insert/replace/delete operations.
 *
 * @param {string} content - Original file content
 * @param {object} params - { operation, line, text?, end_line? }
 * @returns {object} LineModeResult
 */
function executeLineMode(content, params) {
  const { operation, line, text, end_line } = params;

  // Detect original line ending and normalize for processing
  const hasCRLF = content.includes('\r\n');
  const normalizedContent = hasCRLF ? content.replace(/\r\n/g, '\n') : content;

  const lines = normalizedContent.split('\n');
  const lineIndex = line - 1; // Convert to 0-based

  if (lineIndex < 0 || lineIndex >= lines.length) {
    return { error: `Line ${line} out of range (1-${lines.length})` };
  }

  const newLines = [...lines];
  let message = '';

  switch (operation) {
    case 'insert_before':
      if (text === undefined) return { error: 'Parameter "text" is required for insert_before' };
      newLines.splice(lineIndex, 0, text);
      message = `Inserted before line ${line}`;
      break;

    case 'insert_after':
      if (text === undefined) return { error: 'Parameter "text" is required for insert_after' };
      newLines.splice(lineIndex + 1, 0, text);
      message = `Inserted after line ${line}`;
      break;

    case 'replace': {
      if (text === undefined) return { error: 'Parameter "text" is required for replace' };
      const endIdx = end_line ? end_line - 1 : lineIndex;
      if (endIdx < lineIndex || endIdx >= lines.length) {
        return { error: `end_line ${end_line} is invalid` };
      }
      const deleteCount = endIdx - lineIndex + 1;
      newLines.splice(lineIndex, deleteCount, text);
      message = end_line ? `Replaced lines ${line}-${end_line}` : `Replaced line ${line}`;
      break;
    }

    case 'delete': {
      const endDelete = end_line ? end_line - 1 : lineIndex;
      if (endDelete < lineIndex || endDelete >= lines.length) {
        return { error: `end_line ${end_line} is invalid` };
      }
      const count = endDelete - lineIndex + 1;
      newLines.splice(lineIndex, count);
      message = end_line ? `Deleted lines ${line}-${end_line}` : `Deleted line ${line}`;
      break;
    }

    default:
      return {
        error: `Unknown operation: ${operation}. Valid: insert_before, insert_after, replace, delete`,
      };
  }

  let newContent = newLines.join('\n');

  // Restore original line endings
  if (hasCRLF) {
    newContent = newContent.replace(/\n/g, '\r\n');
  }

  return {
    content: newContent,
    modified: content !== newContent,
    operation,
    line,
    end_line,
    message,
  };
}

// ── Helpers ──────────────────────────────────────────────────────────

/**
 * Truncate diff to max lines with indicator.
 * @param {string} diff
 * @param {number} maxLines
 * @returns {string}
 */
function truncateDiff(diff, maxLines) {
  if (!diff) return '';
  const lines = diff.split('\n');
  if (lines.length <= maxLines) return diff;
  return lines.slice(0, maxLines).join('\n') + `\n... (+${lines.length - maxLines} more lines)`;
}

/**
 * Detect parameter mode mismatch and provide helpful error message.
 * @param {Record<string, unknown>} params
 * @returns {string|null}
 */
function detectModeMismatch(params) {
  const hasLineParams = ['operation', 'line', 'end_line'].some(p => params[p] !== undefined);
  const hasUpdateParams = ['oldText', 'newText', 'edits', 'replaceAll'].some(p => params[p] !== undefined);
  const currentMode = params.mode;

  // User passed line-mode params but mode is not "line"
  if (hasLineParams && currentMode !== 'line') {
    if (currentMode === 'update' || currentMode === undefined) {
      const modeHint = currentMode === undefined ? '(default)' : '';
      return `Parameter mismatch: detected line-mode parameters (operation/line/end_line) ` +
        `but mode="${currentMode || 'update'}"${modeHint}. ` +
        `Add mode: "line" to use operation/line parameters, ` +
        `or use oldText/newText/edits for update mode.`;
    }
  }

  // User passed update-mode params but mode is "line"
  if (hasUpdateParams && currentMode === 'line') {
    return `Parameter mismatch: detected update-mode parameters (oldText/newText/edits/replaceAll) ` +
      `but mode="line". ` +
      `Remove mode: "line" or use operation/line parameters instead.`;
  }

  return null;
}

// ── Validation ───────────────────────────────────────────────────────

/**
 * Validate edit params (replaces Zod schema validation).
 * @param {object} params
 * @returns {{ valid: boolean, error?: string, data?: object }}
 */
function validateEditParams(params) {
  if (!params.path || typeof params.path !== 'string' || params.path.length === 0) {
    return { valid: false, error: 'Path is required' };
  }

  const mode = params.mode || 'update';

  if (mode === 'line') {
    if (!params.operation) {
      return { valid: false, error: 'operation is required for line mode' };
    }
    const validOps = ['insert_before', 'insert_after', 'replace', 'delete'];
    if (!validOps.includes(params.operation)) {
      return { valid: false, error: `Invalid operation: ${params.operation}. Valid: ${validOps.join(', ')}` };
    }
    if (params.line === undefined || typeof params.line !== 'number' || params.line < 1 || !Number.isInteger(params.line)) {
      return { valid: false, error: 'line must be a positive integer' };
    }
    if (['insert_before', 'insert_after', 'replace'].includes(params.operation) && params.text === undefined) {
      return { valid: false, error: `Parameter "text" is required for ${params.operation}` };
    }
    if (params.end_line !== undefined && (typeof params.end_line !== 'number' || params.end_line < 1 || !Number.isInteger(params.end_line))) {
      return { valid: false, error: 'end_line must be a positive integer' };
    }
    return {
      valid: true,
      data: {
        path: params.path,
        mode: 'line',
        operation: params.operation,
        line: params.line,
        end_line: params.end_line,
        text: params.text,
        dryRun: params.dryRun === true,
      },
    };
  }

  // mode === 'update'
  const hasSingle = params.oldText !== undefined;
  const hasBatch = params.edits !== undefined;
  if (hasSingle && hasBatch) {
    return { valid: false, error: 'Use either oldText/newText or edits array, not both' };
  }
  if (!hasSingle && !hasBatch) {
    return { valid: false, error: 'Either "oldText/newText" or "edits" array is required' };
  }
  if (hasBatch && !Array.isArray(params.edits)) {
    return { valid: false, error: 'edits must be an array' };
  }

  return {
    valid: true,
    data: {
      path: params.path,
      mode: 'update',
      oldText: params.oldText,
      newText: params.newText,
      edits: params.edits,
      replaceAll: params.replaceAll === true,
      dryRun: params.dryRun === true,
    },
  };
}

// ── Public handler ───────────────────────────────────────────────────

/**
 * Edit file handler.
 * @param {object} params
 * @returns {{ success: boolean, result?: object, error?: string }}
 */
export function editFile(params) {
  // Check for mode mismatch before validation
  const mismatchError = detectModeMismatch(params);
  if (mismatchError) {
    return { success: false, error: mismatchError };
  }

  const validation = validateEditParams(params);
  if (!validation.valid) {
    return { success: false, error: validation.error };
  }

  const { path: filePath, mode, dryRun } = validation.data;

  // Read file
  const readResult = readFile(filePath);
  if (readResult.error) {
    return { success: false, error: readResult.error };
  }
  const { resolvedPath, content } = readResult;

  try {
    let result;
    if (mode === 'line') {
      result = executeLineMode(content, validation.data);
    } else {
      result = executeUpdateMode(content, validation.data, filePath);
    }

    // Check for inline errors from mode functions
    if (result.error) {
      return { success: false, error: result.error };
    }

    // Write if modified and not dry run
    if (result.modified && !dryRun) {
      writeToFile(resolvedPath, result.content);
    }

    // Build compact result (exclude full content from output)
    const compactResult = {
      path: resolvedPath,
      modified: result.modified,
      message: result.message,
    };

    // Add mode-specific fields
    if ('replacements' in result) {
      compactResult.replacements = result.replacements;
      compactResult.dryRun = result.dryRun;
      if (result.diff) {
        compactResult.diff = truncateDiff(result.diff, MAX_DIFF_LINES);
      }
    }

    return { success: true, result: compactResult };
  } catch (error) {
    return { success: false, error: error.message };
  }
}
