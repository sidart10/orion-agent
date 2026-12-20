/**
 * `orion para plan-task` and `orion para plan-tasks` — Task Planning Commands.
 *
 * Analyzes PARA tasks and writes structured solutions via multi-CLI analysis.
 * Orion equivalent of CCW's `/issue/plan` + `ccw issue bind`.
 *
 * Pipeline: registered → planned (solution activity + status update)
 *
 * Subcommands:
 *   plan-task   <taskId> [--tool gemini|codex|claude] [--review] [--force] [--json]
 *   plan-tasks  --project <projectPath> [--status todo] [--limit 10] [--tool gemini] [--json]
 */

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openDb } from '../db.mjs';
import { output } from '../output.mjs';
import { exitWithError, exitWithUsage } from '../errors.mjs';
import { addActivity, addSolution, bindSolution, updateTask, getTaskStatus } from '../lib/para-write.mjs';
import { listTasks } from '../lib/para-db.mjs';
import { parseLlmJson } from '../lib/parse-llm-json.mjs';
import { runCcwTool } from '../lib/ccw-tools.mjs';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const MAX_REPLAN_ATTEMPTS = 2;
const DEFAULT_TOOL = 'gemini';
const PLANNABLE_STAGES = new Set(['todo']);

// ---------------------------------------------------------------------------
// CCW Tool Integration
// ---------------------------------------------------------------------------

/**
 * Load project specs relevant to the task context.
 * @param {string} projectPath - Project directory
 * @param {string|null} contextProblem - The task's problem description for keyword extraction
 * @returns {string} Formatted spec text, or empty string
 */
function loadProjectSpecs(projectPath, contextProblem) {
  const keywords = contextProblem
    ? contextProblem.split(/\s+/).slice(0, 5).join(' ')
    : '';
  const args = ['load'];
  if (keywords) args.push(keywords);
  args.push('--format', 'cli');

  const result = runCcwTool('spec', args, projectPath);
  if (!result || !result.specs || result.specs.length === 0) return '';

  return result.specs
    .map(s => `### ${s.name}\n${s.content}`)
    .join('\n\n');
}

/**
 * Read CLAUDE.md from a PARA entity directory (if it exists).
 * Provides behavioral context for the task's project.
 *
 * @param {string} sourcePath - Entity directory path
 * @returns {string} CLAUDE.md content, or empty string
 */
function readEntityClaudeMd(sourcePath) {
  if (!sourcePath) return '';
  const claudePath = join(sourcePath, 'CLAUDE.md');
  if (!existsSync(claudePath)) return '';
  try {
    return readFileSync(claudePath, 'utf-8');
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------------------
// Prompt Builders
// ---------------------------------------------------------------------------

/**
 * Build the planning prompt for LLM analysis.
 *
 * @param {object} task - Task object (camelCase fields)
 * @param {object|null} context - Context detail from activity
 * @param {string} specsText - Formatted project specs
 * @param {string} claudeMd - CLAUDE.md content
 * @param {Array<{detail: object}>} failedEntries - Prior failed attempts
 * @returns {string} Complete planning prompt
 */
function buildPlanPrompt(task, context, specsText, claudeMd, failedEntries) {
  const sections = [];

  sections.push(`# Task Planning Request

## Task
- **ID:** ${task.id}
- **Title:** ${task.title}
- **Priority:** ${task.priority}
- **Status:** ${task.status}`);

  if (task.notes) {
    sections.push(`- **Notes:** ${task.notes}`);
  }
  if (task.tags && task.tags.length > 0) {
    sections.push(`- **Tags:** ${task.tags.join(', ')}`);
  }

  if (context) {
    sections.push(`\n## Problem Context`);
    if (typeof context === 'object') {
      if (context.problem) sections.push(`**Problem:** ${context.problem}`);
      if (context.affected_files && context.affected_files.length > 0) {
        sections.push(`**Affected files:** ${context.affected_files.join(', ')}`);
      }
      if (context.impact_scope) sections.push(`**Impact scope:** ${context.impact_scope}`);
      if (context.key_findings && context.key_findings.length > 0) {
        sections.push(`**Key findings:**\n${context.key_findings.map(f => `- ${f}`).join('\n')}`);
      }
    } else {
      sections.push(String(context));
    }
  }

  if (failedEntries.length > 0) {
    sections.push(`\n## ⚠️ Prior Failed Approaches (MUST AVOID)`);
    sections.push(`The following approaches were tried and FAILED. Design an ALTERNATIVE approach that avoids these pitfalls.\n`);
    for (const entry of failedEntries) {
      const detail = entry.detail || entry;
      const reason = typeof detail === 'object' ? detail.reason || JSON.stringify(detail) : String(detail);
      sections.push(`- **Failed:** ${reason}`);
    }
  }

  if (claudeMd) {
    sections.push(`\n## Project Context (CLAUDE.md)\n${claudeMd.substring(0, 2000)}`);
  }

  if (specsText) {
    sections.push(`\n## Project Specifications\n${specsText.substring(0, 3000)}`);
  }

  sections.push(`\n## Instructions

Analyze the task and produce a structured solution plan. Your response MUST be valid JSON inside a fenced code block.

Return ONLY this JSON structure:

\`\`\`json
{
  "approach": "Clear description of the solution approach (2-4 sentences)",
  "subtasks": [
    {
      "title": "Human-readable subtask name",
      "files": [{"path": "src/path/to/file.ts", "action": "modify"}]
    }
  ],
  "files": [
    {"path": "src/path/to/file.ts", "action": "modify"},
    {"path": "src/path/to/new-file.ts", "action": "create"}
  ],
  "estimated_minutes": 30,
  "commit_spec": {
    "type": "fix",
    "scope": "module-name",
    "message": "Conventional commit message describing the change"
  },
  "test_spec": {
    "unit": ["relevant-test-file.test.ts"],
    "commands": ["npm test"]
  }
}
\`\`\`

Rules:
- "action" must be one of: "modify", "create", "delete"
- "type" must be one of: "fix", "feat", "refactor", "test", "docs", "chore"
- "estimated_minutes" should be realistic (15-480 range)
- List ALL files that need to change, not just the primary ones
- Each subtask should be independently implementable
- If prior approaches failed, explain why your approach differs`);

  return sections.join('\n');
}

/**
 * Build the review prompt for LLM review of a solution.
 *
 * @param {object} task - Task object
 * @param {object} solution - Solution detail
 * @param {object|null} context - Context detail
 * @returns {string} Review prompt
 */
function buildReviewPrompt(task, solution, context) {
  const sections = [];

  sections.push(`# Solution Review Request

## Task
- **Title:** ${task.title}
- **Priority:** ${task.priority}`);

  if (context) {
    sections.push(`\n## Problem Context`);
    if (typeof context === 'object' && context.problem) {
      sections.push(`**Problem:** ${context.problem}`);
    } else {
      sections.push(String(context));
    }
  }

  sections.push(`\n## Proposed Solution`);
  if (typeof solution === 'object') {
    sections.push(`**Approach:** ${solution.approach || 'N/A'}`);
    if (solution.files && solution.files.length > 0) {
      sections.push(`**Files:** ${solution.files.map(f => `${f.path} (${f.action})`).join(', ')}`);
    }
    if (solution.estimated_minutes) {
      sections.push(`**Estimated time:** ${solution.estimated_minutes} minutes`);
    }
    if (solution.subtasks && solution.subtasks.length > 0) {
      sections.push(`**Subtasks:**`);
      for (const st of solution.subtasks) {
        sections.push(`  - ${st.title}`);
      }
    }
  } else {
    sections.push(String(solution));
  }

  sections.push(`\n## Instructions

Review this solution plan for completeness, correctness, and feasibility. Your response MUST be valid JSON inside a fenced code block.

Return ONLY this JSON structure:

\`\`\`json
{
  "score": 85,
  "verdict": "approved",
  "findings": [
    "Finding 1: What's good or what could be improved",
    "Finding 2: Any concerns or edge cases"
  ]
}
\`\`\`

Rules:
- "score" is 0-100 (0 = completely wrong, 100 = perfect)
- "verdict" must be one of: "approved", "concerns", "rejected"
  - "approved" (score >= 70): Plan is good, proceed
  - "concerns" (score 50-69): Plan has issues but can proceed with noted changes
  - "rejected" (score < 50): Plan needs fundamental rethinking
- "findings" should be specific, actionable items
- Evaluate: file coverage, approach soundness, estimate realism, edge cases`);

  return sections.join('\n');
}

// ---------------------------------------------------------------------------
// Solution Validation
// ---------------------------------------------------------------------------

/**
 * Validate and normalize a parsed solution object.
 * Ensures required fields exist with sensible defaults.
 *
 * @param {object|null} raw - Raw parsed JSON from LLM
 * @returns {object|null} Normalized solution, or null if invalid
 */
function validateSolution(raw) {
  if (!raw || typeof raw !== 'object') return null;

  // Must have approach
  if (!raw.approach || typeof raw.approach !== 'string') return null;

  // Normalize files
  const files = Array.isArray(raw.files)
    ? raw.files
        .filter(f => f && typeof f.path === 'string')
        .map(f => ({
          path: f.path,
          action: ['modify', 'create', 'delete'].includes(f.action) ? f.action : 'modify',
        }))
    : [];

  // Normalize subtasks
  const subtasks = Array.isArray(raw.subtasks)
    ? raw.subtasks
        .filter(st => st && typeof st.title === 'string')
        .map(st => ({
          title: st.title,
          files: Array.isArray(st.files)
            ? st.files.filter(f => f && typeof f.path === 'string').map(f => ({
                path: f.path,
                action: ['modify', 'create', 'delete'].includes(f.action) ? f.action : 'modify',
              }))
            : [],
        }))
    : [];

  // Normalize estimated_minutes
  let estimatedMinutes = typeof raw.estimated_minutes === 'number'
    ? raw.estimated_minutes
    : parseInt(raw.estimated_minutes, 10);
  if (isNaN(estimatedMinutes) || estimatedMinutes < 1) estimatedMinutes = 30;
  if (estimatedMinutes > 480) estimatedMinutes = 480;

  // Normalize commit_spec
  const commitSpec = raw.commit_spec && typeof raw.commit_spec === 'object'
    ? {
        type: ['fix', 'feat', 'refactor', 'test', 'docs', 'chore'].includes(raw.commit_spec.type)
          ? raw.commit_spec.type
          : 'fix',
        scope: typeof raw.commit_spec.scope === 'string' ? raw.commit_spec.scope : '',
        message: typeof raw.commit_spec.message === 'string' ? raw.commit_spec.message : '',
      }
    : null;

  // Normalize test_spec
  const testSpec = raw.test_spec && typeof raw.test_spec === 'object'
    ? {
        unit: Array.isArray(raw.test_spec.unit) ? raw.test_spec.unit.filter(t => typeof t === 'string') : [],
        commands: Array.isArray(raw.test_spec.commands) ? raw.test_spec.commands.filter(c => typeof c === 'string') : [],
      }
    : null;

  return {
    approach: raw.approach,
    subtasks,
    files,
    estimated_minutes: estimatedMinutes,
    commit_spec: commitSpec,
    test_spec: testSpec,
  };
}

/**
 * Validate and normalize a parsed review object.
 *
 * @param {object|null} raw - Raw parsed JSON from LLM
 * @returns {object|null} Normalized review, or null if invalid
 */
function validateReview(raw) {
  if (!raw || typeof raw !== 'object') return null;

  let score = typeof raw.score === 'number' ? raw.score : parseInt(raw.score, 10);
  if (isNaN(score)) score = 50;
  score = Math.max(0, Math.min(100, score));

  const validVerdicts = ['approved', 'concerns', 'rejected'];
  let verdict = validVerdicts.includes(raw.verdict) ? raw.verdict : null;
  if (!verdict) {
    // Derive from score
    if (score >= 70) verdict = 'approved';
    else if (score >= 50) verdict = 'concerns';
    else verdict = 'rejected';
  }

  const findings = Array.isArray(raw.findings)
    ? raw.findings.filter(f => typeof f === 'string')
    : [];

  return { score, verdict, findings };
}

// ---------------------------------------------------------------------------
// Core Planning Logic
// ---------------------------------------------------------------------------

/**
 * Plan a single task: analyze and write solution.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} taskId
 * @param {object} opts
 * @param {string} opts.tool - CLI tool for analysis
 * @param {boolean} opts.review - Whether to run review after planning
 * @param {boolean} opts.force - Allow replanning already-planned tasks
 * @param {boolean} opts.jsonMode - JSON output mode
 * @param {number} [opts.attempt=1] - Current attempt number (for replan loop)
 * @returns {Promise<object>} Planning result
 */
async function planSingleTask(db, taskId, opts) {
  const { tool, review, force, jsonMode, attempt = 1 } = opts;

  // 1. Load task + context
  const envelope = getTaskStatus(db, taskId);
  const { task, context, pipeline_stage: stage } = envelope;

  // 2. Guard: check pipeline stage
  if (!force && !PLANNABLE_STAGES.has(stage)) {
    throw new Error(
      `Task ${taskId} is at stage '${stage}' — not plannable. ` +
      `Expected 'todo'. Use --force to replan.`
    );
  }

  // 3. Load project specs
  const sourcePath = task.sourcePath || '';
  const specsText = loadProjectSpecs(sourcePath, typeof context === 'object' ? context?.problem : null);
  const claudeMd = readEntityClaudeMd(sourcePath);

  // 4. Check failure history
  const activity = Array.isArray(task.activity) ? task.activity : [];
  const failedEntries = activity.filter(e => e.action === 'failed');

  // 5. Build planning prompt
  const planPrompt = buildPlanPrompt(task, context, specsText, claudeMd, failedEntries);

  // 6. Execute multi-CLI analysis
  const { execute } = await import('../../ccw/cli/executor.mjs');

  const deps = {
    requestId: `plan-${taskId}-${attempt}`,
    emit: (event) => { if (jsonMode) { /* Swallow IPC events in CLI mode */ } },
    log: (...args) => { if (!jsonMode) process.stderr.write(`[plan] ${args.join(' ')}\n`); },
  };

  if (!jsonMode) {
    process.stderr.write(`Planning task ${taskId}: ${task.title} (attempt ${attempt})...\n`);
  }

  const result = await execute(
    {
      tool,
      prompt: planPrompt,
      mode: 'analysis',
      dir: sourcePath || process.cwd(),
      timeoutMs: 5 * 60 * 1000, // 5 min timeout for planning
    },
    deps
  );

  if (!result.success) {
    throw new Error(
      `Planning failed for task ${taskId}: CLI tool '${tool}' returned status '${result.status}' ` +
      `(exit code ${result.exitCode}). stderr: ${(result.stderr || '').substring(0, 200)}`
    );
  }

  // 7. Parse solution from output
  const rawSolution = parseLlmJson(result.agentOutput || result.parsedOutput || result.stdout);
  const solution = validateSolution(rawSolution);

  if (!solution) {
    throw new Error(
      `Failed to parse solution from CLI output for task ${taskId}. ` +
      `The LLM did not return valid structured JSON. Raw output length: ${(result.stdout || '').length}`
    );
  }

  // 8. Write solution with unique ID
  const { solutionId } = addSolution(db, taskId, solution, 'orion');

  // 9. Auto-bind (single solution = auto-bind, matching CCW behavior for plan-task)
  bindSolution(db, taskId, solutionId);

  const planResult = {
    taskId,
    title: task.title,
    planned: true,
    attempt,
    solutionId,
    solution,
    tool,
    executionId: result.executionId,
    durationMs: result.durationMs,
  };

  // 10. Optional review
  if (review) {
    const reviewResult = await runReview(db, taskId, task, solution, context, opts);
    planResult.review = reviewResult;

    // If rejected, replan (max attempts)
    if (reviewResult.verdict === 'rejected' && attempt < MAX_REPLAN_ATTEMPTS) {
      // Record failure
      addActivity(db, taskId, 'failed', 'orion', {
        reason: `Review rejected (score: ${reviewResult.score}): ${reviewResult.findings.join('; ')}`,
        retryable: true,
      });

      // Reset status to todo for replanning
      updateTask(db, taskId, { status: 'todo' });

      if (!jsonMode) {
        process.stderr.write(
          `Review rejected (score: ${reviewResult.score}). ` +
          `Replanning (attempt ${attempt + 1}/${MAX_REPLAN_ATTEMPTS})...\n`
        );
      }

      // Recurse with incremented attempt
      return planSingleTask(db, taskId, { ...opts, attempt: attempt + 1 });
    }
  }

  return planResult;
}

/**
 * Run a review of the solution.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} taskId
 * @param {object} task - Task object
 * @param {object} solution - Solution detail
 * @param {object|null} context - Context detail
 * @param {object} opts
 * @returns {Promise<object>} Review result
 */
async function runReview(db, taskId, task, solution, context, opts) {
  const { jsonMode } = opts;
  const { execute } = await import('../../ccw/cli/executor.mjs');

  const reviewPrompt = buildReviewPrompt(task, solution, context);

  const deps = {
    requestId: `review-${taskId}`,
    emit: () => {},
    log: (...args) => { if (!jsonMode) process.stderr.write(`[review] ${args.join(' ')}\n`); },
  };

  if (!jsonMode) {
    process.stderr.write(`Reviewing solution for ${taskId}...\n`);
  }

  // Always use gemini for review (fast, analytical) — matches Plan G spec
  const result = await execute(
    {
      tool: 'gemini',
      prompt: reviewPrompt,
      mode: 'analysis',
      dir: task.sourcePath || process.cwd(),
      timeoutMs: 3 * 60 * 1000, // 3 min timeout for review
    },
    deps
  );

  let reviewData;

  if (result.success) {
    const rawReview = parseLlmJson(result.agentOutput || result.parsedOutput || result.stdout);
    reviewData = validateReview(rawReview);
  }

  if (!reviewData) {
    // If review parsing fails, default to approved with a note
    reviewData = {
      score: 65,
      verdict: 'concerns',
      findings: ['Review output could not be parsed — defaulting to concerns. Manual review recommended.'],
    };
  }

  // Write review activity
  addActivity(db, taskId, 'review', 'orion', reviewData);

  return reviewData;
}

// ---------------------------------------------------------------------------
// Command Handlers
// ---------------------------------------------------------------------------

/**
 * Handle `orion para plan-task <taskId>`.
 *
 * @param {string[]} positional - [taskId]
 * @param {Record<string, string|boolean>} flags
 * @param {boolean} jsonMode
 */
export async function handlePlanTask(positional, flags, jsonMode) {
  const taskId = positional[0];
  if (!taskId) {
    exitWithUsage(
      'para plan-task',
      'orion para plan-task <taskId> [--tool gemini|codex|claude] [--review] [--force] [--json]',
      jsonMode
    );
  }

  const tool = typeof flags.tool === 'string' ? flags.tool : DEFAULT_TOOL;
  const review = !!flags.review;
  const force = !!flags.force;

  const db = openDb(false); // read-write
  try {
    const result = await planSingleTask(db, taskId, { tool, review, force, jsonMode });

    if (jsonMode) {
      output(result, true);
    } else {
      process.stdout.write(`Planned: ${result.taskId} — ${result.title}\n`);
      process.stdout.write(`Approach: ${result.solution.approach}\n`);
      process.stdout.write(`Files: ${result.solution.files.length} | `);
      process.stdout.write(`Subtasks: ${result.solution.subtasks.length} | `);
      process.stdout.write(`Estimate: ${result.solution.estimated_minutes}min\n`);
      if (result.review) {
        process.stdout.write(`Review: ${result.review.verdict} (score: ${result.review.score})\n`);
        if (result.review.findings.length > 0) {
          for (const f of result.review.findings) {
            process.stdout.write(`  - ${f}\n`);
          }
        }
      }
    }
  } finally {
    db.close();
  }
}

/**
 * Handle `orion para plan-tasks --project <projectPath>`.
 *
 * @param {Record<string, string|boolean>} flags
 * @param {boolean} jsonMode
 */
export async function handlePlanTasks(flags, jsonMode) {
  const projectPath = typeof flags.project === 'string' ? flags.project : null;
  if (!projectPath) {
    exitWithUsage(
      'para plan-tasks',
      'orion para plan-tasks --project <projectPath> [--status todo] [--limit 10] [--tool gemini] [--json]',
      jsonMode
    );
  }

  const tool = typeof flags.tool === 'string' ? flags.tool : DEFAULT_TOOL;
  const status = typeof flags.status === 'string' ? flags.status : 'todo';
  const limit = flags.limit ? parseInt(flags.limit, 10) : 10;
  const review = !!flags.review;
  const force = !!flags.force;

  const resolvedProject = resolve(projectPath);
  const db = openDb(false);
  try {
    // Find the project ID from the project path
    // The project path could be a project_id or a source_path
    const taskResult = listTasks(db, {
      status,
      limit,
    });

    // Filter to tasks whose sourcePath starts with the resolved project path
    // or whose projectId matches
    const matchingTasks = taskResult.tasks.filter(t =>
      (t.sourcePath && t.sourcePath.startsWith(resolvedProject)) ||
      t.projectId === resolvedProject
    );

    if (matchingTasks.length === 0) {
      if (jsonMode) {
        output({ planned: 0, tasks: [], message: 'No matching tasks found' }, true);
      } else {
        process.stdout.write(`No ${status} tasks found for project: ${projectPath}\n`);
      }
      return;
    }

    if (!jsonMode) {
      process.stderr.write(`Found ${matchingTasks.length} ${status} tasks to plan\n`);
    }

    // Plan tasks sequentially
    const results = [];
    const errors = [];

    for (const task of matchingTasks) {
      try {
        const result = await planSingleTask(db, task.id, {
          tool, review, force, jsonMode,
        });
        results.push(result);

        if (!jsonMode) {
          process.stderr.write(`  ✓ ${task.id}: ${task.title}\n`);
        }
      } catch (err) {
        errors.push({ taskId: task.id, title: task.title, error: err.message });
        if (!jsonMode) {
          process.stderr.write(`  ✗ ${task.id}: ${err.message}\n`);
        }
      }
    }

    const summary = {
      planned: results.length,
      failed: errors.length,
      total: matchingTasks.length,
      tasks: results,
      errors: errors.length > 0 ? errors : undefined,
    };

    if (jsonMode) {
      output(summary, true);
    } else {
      process.stdout.write(`\nPlanned ${results.length}/${matchingTasks.length} tasks`);
      if (errors.length > 0) {
        process.stdout.write(` (${errors.length} failed)`);
      }
      process.stdout.write('\n');
    }
  } finally {
    db.close();
  }
}
