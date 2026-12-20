/**
 * `orion para discover` — Codebase scan → task creation.
 *
 * Scans a project codebase using structural analysis (ccw tools) and
 * multi-perspective LLM analysis, then creates PARA tasks with rich
 * context activity entries.
 *
 * Algorithm:
 *   1. STRUCTURAL ANALYSIS — ccw modules, classify, changes
 *   2. SYMBOL MAPPING — ccw outline for key files in scope
 *   3. SEMANTIC SEARCH — ccw index search (if CodexLens indexed)
 *   4. MULTI-PERSPECTIVE LLM ANALYSIS — parallel perspectives via executor
 *   5. AGGREGATE + DEDUPLICATE — merge findings, score by frequency × severity
 *   6. CREATE TASKS — direct JS imports (para-write.mjs), single DB open/close
 *
 * Usage:
 *   orion para discover --project <path> [--scope <subdir>] [--perspectives <n>]
 *                       [--tool gemini|codex|claude] [--json]
 */

import { join, resolve, relative } from 'node:path';
import { existsSync, readdirSync } from 'node:fs';
import { openDb } from '../db.mjs';
import { output } from '../output.mjs';
import { exitWithError, exitWithUsage } from '../errors.mjs';
import { createTask, addActivity } from '../lib/para-write.mjs';
import { parseLlmJson } from '../lib/parse-llm-json.mjs';
import { runCcwTool } from '../lib/ccw-tools.mjs';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const USAGE = `Usage: orion para discover --project <path> [options] [--json]

Options:
  --project <path>       Path to PARA project entity (required)
  --scope <subdir>       Subdirectory to focus analysis on (default: project root)
  --perspectives <n>     Number of analysis perspectives, 1-5 (default: 3)
  --tool <name>          CLI tool for LLM analysis: gemini|codex|claude (default: gemini)
  --json                 Output as machine-readable JSON`;

/** Discovery perspectives — ordered, use first N based on --perspectives flag. */
const PERSPECTIVES = [
  {
    name: 'quality',
    label: 'Code Quality',
    focus: 'code smells, complexity hotspots, duplication, missing error handling, inconsistent patterns, magic numbers, overly long functions',
  },
  {
    name: 'architecture',
    label: 'Architecture',
    focus: 'coupling between modules, missing abstractions, dependency inversion violations, circular imports, scalability bottlenecks, god classes/files',
  },
  {
    name: 'reliability',
    label: 'Reliability',
    focus: 'unhandled edge cases, missing input validation, race conditions, error paths that swallow errors, missing null/undefined checks, unclosed resources',
  },
  {
    name: 'security',
    label: 'Security',
    focus: 'injection vulnerabilities, authentication gaps, authorization bypasses, data exposure in logs, hardcoded secrets, OWASP top 10 patterns',
  },
  {
    name: 'performance',
    label: 'Performance',
    focus: 'N+1 query patterns, unnecessary computation, memory leaks, missing caching opportunities, synchronous I/O in hot paths, large bundle imports',
  },
];

/** Severity weight for scoring. */
const SEVERITY_WEIGHT = { high: 3, medium: 2, low: 1 };

/** Max key files to run `ccw outline` on. */
const MAX_OUTLINE_FILES = 15;

/** Max number of tasks to create from a single discover run. */
const MAX_TASKS = 50;

// ---------------------------------------------------------------------------
// Structural analysis (Step 1)
// ---------------------------------------------------------------------------

/**
 * Gather structural analysis from ccw tools.
 *
 * @param {string} projectPath - Absolute path to project
 * @param {string} scope - Relative subdirectory scope
 * @returns {{ modules: object|null, classifications: object|null, changes: object|null }}
 */
function gatherStructuralAnalysis(projectPath, scope) {
  const targetPath = scope === '.' ? projectPath : join(projectPath, scope);

  const modules = runCcwTool('modules', ['--path', targetPath, '--format', 'json'], projectPath);
  const classifications = runCcwTool('classify', ['--path', targetPath], projectPath);
  const changes = runCcwTool('changes', ['--format', 'json'], projectPath);

  return { modules, classifications, changes };
}

// ---------------------------------------------------------------------------
// Symbol mapping (Step 2)
// ---------------------------------------------------------------------------

/**
 * Select key files for outline analysis.
 * Prioritizes recently changed files, then source files by size.
 *
 * @param {object|null} structural - Structural analysis results
 * @param {string} projectPath
 * @param {string} scope
 * @returns {string[]} File paths relative to projectPath
 */
function selectKeyFiles(structural, projectPath, scope) {
  const targetPath = scope === '.' ? projectPath : join(projectPath, scope);
  const files = new Set();

  // Add recently changed files
  if (structural?.changes?.changes) {
    for (const change of structural.changes.changes) {
      if (change.path && files.size < MAX_OUTLINE_FILES) {
        files.add(change.path);
      }
    }
  }

  // Add files from module analysis
  if (structural?.modules?.modules) {
    for (const mod of structural.modules.modules) {
      if (mod.path && files.size < MAX_OUTLINE_FILES) {
        files.add(mod.path);
      }
    }
  }

  // If we still don't have enough, scan the scope directory for source files
  if (files.size < MAX_OUTLINE_FILES && existsSync(targetPath)) {
    try {
      const sourceExts = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.py', '.rs', '.go']);
      const entries = scanDirectoryShallow(targetPath, sourceExts, MAX_OUTLINE_FILES - files.size);
      for (const entry of entries) {
        const relPath = relative(projectPath, entry);
        files.add(relPath);
      }
    } catch {
      // Directory scan failed — continue with what we have
    }
  }

  return [...files].slice(0, MAX_OUTLINE_FILES);
}

/**
 * Shallow recursive scan for source files (max 2 levels deep).
 *
 * @param {string} dir - Directory to scan
 * @param {Set<string>} exts - Allowed extensions
 * @param {number} limit - Max files to return
 * @param {number} [depth=0]
 * @returns {string[]}
 */
function scanDirectoryShallow(dir, exts, limit, depth = 0) {
  if (depth > 2 || limit <= 0) return [];
  const results = [];

  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return results;
  }

  for (const entry of entries) {
    if (results.length >= limit) break;

    const fullPath = join(dir, entry.name);
    if (entry.isFile()) {
      const ext = entry.name.slice(entry.name.lastIndexOf('.'));
      if (exts.has(ext)) {
        results.push(fullPath);
      }
    } else if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') {
      const sub = scanDirectoryShallow(fullPath, exts, limit - results.length, depth + 1);
      results.push(...sub);
    }
  }

  return results;
}

/**
 * Run `ccw outline` on selected key files.
 *
 * @param {string[]} keyFiles - Relative file paths
 * @param {string} projectPath
 * @returns {object[]} Array of outline results
 */
function gatherSymbolOutlines(keyFiles, projectPath) {
  const outlines = [];
  for (const file of keyFiles) {
    const absPath = join(projectPath, file);
    if (!existsSync(absPath)) continue;

    const outline = runCcwTool('outline', [absPath], projectPath);
    if (outline) {
      outlines.push({ file, ...outline });
    }
  }
  return outlines;
}

// ---------------------------------------------------------------------------
// Semantic search (Step 3)
// ---------------------------------------------------------------------------

/**
 * Run semantic search via CodexLens index (if available).
 *
 * @param {string} projectPath
 * @param {string} scope
 * @returns {object|null}
 */
function runSemanticSearch(projectPath, scope) {
  const targetPath = scope === '.' ? projectPath : join(projectPath, scope);
  return runCcwTool('index', ['search', 'common issues patterns bugs improvements', '--path', targetPath], projectPath);
}

// ---------------------------------------------------------------------------
// LLM prompt construction
// ---------------------------------------------------------------------------

/**
 * Build the discovery prompt for a specific perspective.
 *
 * @param {object} perspective - Perspective definition
 * @param {object} structural - Structural analysis data
 * @param {object[]} outlines - Symbol outlines
 * @param {object|null} semanticResults - Semantic search results
 * @param {string} scope - Scope subdirectory
 * @returns {string}
 */
function buildDiscoveryPrompt(perspective, structural, outlines, semanticResults, scope) {
  const parts = [];

  parts.push(`# Codebase Discovery Analysis — ${perspective.label} Perspective`);
  parts.push('');
  parts.push(`You are analyzing a codebase${scope !== '.' ? ` (focused on \`${scope}/\`)` : ''} from the **${perspective.label}** perspective.`);
  parts.push(`Focus on: ${perspective.focus}`);
  parts.push('');

  // Structural context
  if (structural.modules) {
    parts.push('## Project Structure');
    parts.push('```json');
    const modulesData = structural.modules;
    const truncatedModules = Array.isArray(modulesData?.modules)
      ? { ...modulesData, modules: modulesData.modules.slice(0, 30) }
      : modulesData;
    parts.push(JSON.stringify(truncatedModules, null, 2));
    parts.push('```');
    parts.push('');
  }

  if (structural.classifications) {
    parts.push('## File Classifications');
    parts.push('```json');
    const classData = structural.classifications;
    const truncatedClass = Array.isArray(classData?.classifications)
      ? { ...classData, classifications: classData.classifications.slice(0, 30) }
      : classData;
    parts.push(JSON.stringify(truncatedClass, null, 2));
    parts.push('```');
    parts.push('');
  }

  if (structural.changes) {
    parts.push('## Recent Changes');
    parts.push('```json');
    const changesData = structural.changes;
    const truncatedChanges = Array.isArray(changesData?.changes)
      ? { ...changesData, changes: changesData.changes.slice(0, 30) }
      : changesData;
    parts.push(JSON.stringify(truncatedChanges, null, 2));
    parts.push('```');
    parts.push('');
  }

  // Symbol outlines
  if (outlines.length > 0) {
    parts.push('## Key File Symbols');
    for (const outline of outlines.slice(0, 10)) {
      parts.push(`### ${outline.file}`);
      parts.push('```json');
      const truncatedOutline = Array.isArray(outline.symbols)
        ? { ...outline, symbols: outline.symbols.slice(0, 20) }
        : outline;
      parts.push(JSON.stringify(truncatedOutline, null, 2));
      parts.push('```');
    }
    parts.push('');
  }

  // Semantic search results
  if (semanticResults?.results?.length > 0) {
    parts.push('## Semantic Search Hints');
    parts.push('```json');
    const truncatedResults = semanticResults.results.slice(0, 10);
    parts.push(JSON.stringify(truncatedResults, null, 2));
    parts.push('```');
    parts.push('');
  }

  // Output format instructions
  parts.push('## Your Task');
  parts.push('');
  parts.push('Analyze the codebase from the **' + perspective.label + '** perspective.');
  parts.push('Read the actual files to verify findings — do NOT invent issues from structural data alone.');
  parts.push('Find concrete, actionable issues (not vague observations).');
  parts.push('');
  parts.push('Return your findings as JSON in this exact format:');
  parts.push('```json');
  parts.push(JSON.stringify({
    findings: [
      {
        title: 'Short descriptive title',
        description: 'Detailed explanation of the issue and why it matters',
        files: ['src/path/to/file.ts'],
        severity: 'high|medium|low',
        category: perspective.name,
      },
    ],
  }, null, 2));
  parts.push('```');
  parts.push('');
  parts.push('Rules:');
  parts.push('- Return 3-10 findings, sorted by severity (high first)');
  parts.push('- Each finding must reference at least one real file');
  parts.push('- severity: "high" = bug/security risk, "medium" = code smell/debt, "low" = improvement opportunity');
  parts.push('- Do NOT include findings about test files unless the issue is about test reliability');
  parts.push('- Only return the JSON block — no additional commentary');

  return parts.join('\n');
}

// ---------------------------------------------------------------------------
// LLM perspective execution (Step 4)
// ---------------------------------------------------------------------------

/**
 * Run a single LLM perspective analysis.
 *
 * @param {object} perspective
 * @param {object} structural
 * @param {object[]} outlines
 * @param {object|null} semanticResults
 * @param {string} scope
 * @param {string} tool - LLM tool name
 * @param {string} projectPath
 * @returns {Promise<object[]>} Array of findings
 */
async function runPerspective(perspective, structural, outlines, semanticResults, scope, tool, projectPath) {
  const prompt = buildDiscoveryPrompt(perspective, structural, outlines, semanticResults, scope);

  // Import executor lazily to avoid circular dependency issues at module load
  const { execute } = await import('../../ccw/cli/executor.mjs');

  const requestId = `discover-${perspective.name}-${Date.now()}`;
  const noopEmit = () => {};
  const log = () => {};

  try {
    const result = await execute(
      {
        tool,
        prompt,
        mode: 'analysis',
        dir: projectPath,
        timeoutMs: 120_000, // 2 minute timeout per perspective
      },
      { requestId, emit: noopEmit, log },
    );

    if (!result.success) {
      return [];
    }

    // Parse LLM output for JSON findings
    const textToParse = result.agentOutput || result.parsedOutput || result.stdout || '';
    const parsed = parseLlmJson(textToParse);

    if (parsed?.findings && Array.isArray(parsed.findings)) {
      // Tag each finding with the perspective name
      return parsed.findings.map(f => ({
        ...f,
        category: f.category || perspective.name,
        _perspective: perspective.name,
      }));
    }

    return [];
  } catch {
    // Perspective failed — continue with others
    return [];
  }
}

// ---------------------------------------------------------------------------
// Deduplication + scoring (Step 5)
// ---------------------------------------------------------------------------

/**
 * Simple string similarity check (case-insensitive substring overlap).
 * Returns true if titles share >50% of words.
 *
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function areTitlesSimilar(a, b) {
  if (!a || !b) return false;
  const wordsA = new Set(a.toLowerCase().split(/\s+/).filter(w => w.length > 3));
  const wordsB = new Set(b.toLowerCase().split(/\s+/).filter(w => w.length > 3));

  if (wordsA.size === 0 || wordsB.size === 0) return false;

  let overlap = 0;
  for (const w of wordsA) {
    if (wordsB.has(w)) overlap++;
  }

  const minSize = Math.min(wordsA.size, wordsB.size);
  return minSize > 0 && overlap / minSize > 0.5;
}

/**
 * Check if two findings refer to the same file(s).
 *
 * @param {string[]} filesA
 * @param {string[]} filesB
 * @returns {boolean}
 */
function haveOverlappingFiles(filesA, filesB) {
  if (!filesA?.length || !filesB?.length) return false;
  const setA = new Set(filesA);
  return filesB.some(f => setA.has(f));
}

/**
 * Deduplicate and score findings across perspectives.
 *
 * @param {object[]} allFindings - Raw findings from all perspectives
 * @returns {object[]} Deduplicated, scored findings sorted by score desc
 */
function deduplicateAndScore(allFindings) {
  if (allFindings.length === 0) return [];

  /** @type {Array<{ finding: object, perspectives: Set<string>, score: number }>} */
  const groups = [];

  for (const finding of allFindings) {
    // Try to merge into an existing group
    let merged = false;
    for (const group of groups) {
      const sameFiles = haveOverlappingFiles(finding.files, group.finding.files);
      const similarTitle = areTitlesSimilar(finding.title, group.finding.title);

      if (sameFiles && similarTitle) {
        group.perspectives.add(finding._perspective || finding.category);
        // Keep the more detailed description
        if ((finding.description || '').length > (group.finding.description || '').length) {
          group.finding.description = finding.description;
        }
        // Merge files
        const mergedFiles = new Set([...(group.finding.files || []), ...(finding.files || [])]);
        group.finding.files = [...mergedFiles];
        // Keep highest severity
        if (severityRank(finding.severity) > severityRank(group.finding.severity)) {
          group.finding.severity = finding.severity;
        }
        merged = true;
        break;
      }
    }

    if (!merged) {
      groups.push({
        finding: { ...finding },
        perspectives: new Set([finding._perspective || finding.category]),
        score: 0,
      });
    }
  }

  // Score: frequency across perspectives × severity weight
  for (const group of groups) {
    const severityW = SEVERITY_WEIGHT[group.finding.severity] || 1;
    group.score = group.perspectives.size * severityW;
    group.finding._score = group.score;
    group.finding._perspectiveCount = group.perspectives.size;
    // Remove internal tracking field
    delete group.finding._perspective;
  }

  // Sort by score descending, then by severity
  groups.sort((a, b) => b.score - a.score);

  return groups.map(g => g.finding).slice(0, MAX_TASKS);
}

/**
 * @param {string} severity
 * @returns {number}
 */
function severityRank(severity) {
  return SEVERITY_WEIGHT[severity] || 0;
}

// ---------------------------------------------------------------------------
// Map severity to PARA task priority
// ---------------------------------------------------------------------------

/**
 * @param {string} severity - Finding severity (high/medium/low/critical)
 * @returns {number} PARA priority (1-5, lower = higher priority)
 */
function severityToPriority(severity) {
  switch (severity) {
    case 'critical': return 1;
    case 'high': return 2;
    case 'medium': return 3;
    case 'low': return 4;
    default: return 3;
  }
}

// ---------------------------------------------------------------------------
// Main handler
// ---------------------------------------------------------------------------

/**
 * Handle `orion para discover`.
 *
 * @param {Record<string, string|boolean>} flags
 * @param {boolean} jsonMode
 */
export async function handleDiscover(flags, jsonMode) {
  // ── Validate required flags ──
  const projectPath = typeof flags.project === 'string' ? flags.project : null;
  if (!projectPath) {
    exitWithUsage('para discover', USAGE, jsonMode);
  }

  const resolvedProject = resolve(projectPath);
  if (!existsSync(resolvedProject)) {
    exitWithError(`Project path does not exist: ${resolvedProject}`, jsonMode);
  }

  // NOTE: Vault boundary enforcement is handled by the SDK sandbox (additionalDirectories).
  // The CLI runs inside sandbox-exec which restricts filesystem access to vault + project paths.

  const scope = typeof flags.scope === 'string' ? flags.scope : '.';

  // Validate scope doesn't escape project directory (path traversal prevention)
  if (scope !== '.') {
    const scopeResolved = resolve(resolvedProject, scope);
    if (!scopeResolved.startsWith(resolvedProject)) {
      exitWithError(`--scope must be within the project directory. '${scope}' escapes to ${scopeResolved}`, jsonMode);
    }
  }
  const perspectiveCount = flags.perspectives ? Math.min(Math.max(parseInt(flags.perspectives, 10) || 3, 1), 5) : 3;
  const tool = typeof flags.tool === 'string' ? flags.tool : 'gemini';

  // Validate tool
  const validTools = new Set(['gemini', 'codex', 'claude']);
  if (!validTools.has(tool)) {
    exitWithError(`Invalid --tool: '${tool}'. Use gemini, codex, or claude.`, jsonMode);
  }

  if (!jsonMode) {
    process.stdout.write(`Discovering issues in ${resolvedProject}${scope !== '.' ? ` (scope: ${scope})` : ''}...\n`);
    process.stdout.write(`Using ${perspectiveCount} perspectives with ${tool}\n\n`);
  }

  // ── Step 1: Structural Analysis ──
  if (!jsonMode) process.stdout.write('Step 1/6: Gathering structural analysis...\n');
  const structural = gatherStructuralAnalysis(resolvedProject, scope);

  const hasStructural = structural.modules || structural.classifications || structural.changes;
  if (!hasStructural && !jsonMode) {
    process.stdout.write('  (no structural data from ccw tools — will rely on LLM file reading)\n');
  }

  // ── Step 2: Symbol Mapping ──
  if (!jsonMode) process.stdout.write('Step 2/6: Mapping symbols in key files...\n');
  const keyFiles = selectKeyFiles(structural, resolvedProject, scope);
  const outlines = gatherSymbolOutlines(keyFiles, resolvedProject);
  if (!jsonMode) process.stdout.write(`  Found ${outlines.length} file outlines\n`);

  // ── Step 3: Semantic Search ──
  if (!jsonMode) process.stdout.write('Step 3/6: Running semantic search (if indexed)...\n');
  const semanticResults = runSemanticSearch(resolvedProject, scope);
  if (!jsonMode) {
    const resultCount = semanticResults?.results?.length || 0;
    process.stdout.write(`  ${resultCount > 0 ? `${resultCount} semantic results` : 'No index available (skipped)'}\n`);
  }

  // ── Step 4: Multi-Perspective LLM Analysis ──
  if (!jsonMode) process.stdout.write(`Step 4/6: Running ${perspectiveCount} LLM perspectives in parallel...\n`);

  const selectedPerspectives = PERSPECTIVES.slice(0, perspectiveCount);

  const perspectivePromises = selectedPerspectives.map(perspective =>
    runPerspective(perspective, structural, outlines, semanticResults, scope, tool, resolvedProject)
  );

  const perspectiveResults = await Promise.all(perspectivePromises);

  // Flatten all findings
  const allFindings = perspectiveResults.flat();

  if (!jsonMode) {
    for (let i = 0; i < selectedPerspectives.length; i++) {
      const count = perspectiveResults[i].length;
      process.stdout.write(`  ${selectedPerspectives[i].label}: ${count} findings\n`);
    }
  }

  if (allFindings.length === 0) {
    if (jsonMode) {
      output({ tasks: [], findingsCount: 0, message: 'No issues discovered' }, true);
    } else {
      process.stdout.write('\nNo issues discovered. The codebase looks clean from the analyzed perspectives.\n');
    }
    return;
  }

  // ── Step 5: Aggregate + Deduplicate ──
  if (!jsonMode) process.stdout.write(`Step 5/6: Deduplicating ${allFindings.length} raw findings...\n`);
  const deduplicated = deduplicateAndScore(allFindings);
  if (!jsonMode) process.stdout.write(`  ${deduplicated.length} unique findings after deduplication\n`);

  // ── Step 6: Create Tasks ──
  if (!jsonMode) process.stdout.write(`Step 6/6: Creating ${deduplicated.length} PARA tasks...\n`);

  const createdTasks = [];
  const db = openDb(false); // read-write

  try {
    for (const finding of deduplicated) {
      try {
        // Create the task
        const task = createTask(db, {
          title: (finding.title || 'Untitled finding').slice(0, 200),
          entityPath: resolvedProject,
          priority: severityToPriority(finding.severity),
          assignee: 'orion',
          createdBy: 'discover',
          tags: [finding.category || 'discovery', `severity:${finding.severity || 'medium'}`],
        });

        // Add context activity entry with discovery details
        addActivity(db, task.id, 'context', 'orion', {
          problem: finding.description || finding.title,
          affected_files: finding.files || [],
          impact_scope: finding.severity || 'medium',
          key_findings: finding.description ? [finding.description] : [],
          source_agent: tool,
        });

        createdTasks.push({
          id: task.id,
          title: task.title,
          priority: task.priority,
          severity: finding.severity,
          category: finding.category,
          files: finding.files || [],
          score: finding._score,
        });

        // Emit pipeline event
        if (jsonMode) {
          output({ type: 'taskPipelineUpdate', taskId: task.id, stage: task.status }, true);
        }
      } catch (taskErr) {
        // Log individual task creation failure but continue with others
        if (!jsonMode) {
          process.stderr.write(`  Warning: Failed to create task "${finding.title}": ${taskErr.message}\n`);
        }
      }
    }
  } finally {
    db.close();
  }

  // ── Output summary ──
  if (jsonMode) {
    output({
      tasks: createdTasks,
      findingsCount: allFindings.length,
      deduplicatedCount: deduplicated.length,
      tasksCreated: createdTasks.length,
      perspectives: selectedPerspectives.map(p => p.name),
      tool,
      scope,
      projectPath: resolvedProject,
    }, true);
  } else {
    process.stdout.write(`\nDiscovery complete:\n`);
    process.stdout.write(`  Raw findings: ${allFindings.length}\n`);
    process.stdout.write(`  After dedup:  ${deduplicated.length}\n`);
    process.stdout.write(`  Tasks created: ${createdTasks.length}\n\n`);

    if (createdTasks.length > 0) {
      process.stdout.write('Created tasks:\n');
      for (const t of createdTasks) {
        const prioLabel = t.priority <= 2 ? '[HIGH]' : t.priority === 3 ? '[MED] ' : '[LOW] ';
        process.stdout.write(`  ${prioLabel} ${t.id} — ${t.title}\n`);
        if (t.files.length > 0) {
          process.stdout.write(`         Files: ${t.files.slice(0, 3).join(', ')}${t.files.length > 3 ? ` (+${t.files.length - 3} more)` : ''}\n`);
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Exported for unit testing (pure algorithm functions)
// ---------------------------------------------------------------------------

export const _testing = {
  areTitlesSimilar,
  haveOverlappingFiles,
  deduplicateAndScore,
  severityToPriority,
  severityRank,
  buildDiscoveryPrompt,
  PERSPECTIVES,
  SEVERITY_WEIGHT,
  MAX_TASKS,
};
