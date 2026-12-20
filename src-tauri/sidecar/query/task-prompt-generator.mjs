/**
 * Task Prompt Generator
 *
 * Generates an agent prompt from task context using Sonnet via the Worker proxy.
 * Pattern: direct fetch (same as title-generator.mjs).
 *
 * The generated prompt is what Orion's agent will see as its initial instruction
 * when a user clicks "Execute" on a task. It should be rich, contextual, and
 * actionable — not a one-liner.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { log } from '../protocol/emit.mjs';
import { resolvePiModelRoute } from '../engine/pi-model-resolver.mjs';

const PROMPT_MODEL = 'claude-sonnet-4-5';
const PROMPT_TIMEOUT_MS = 12000;

const SYSTEM_PROMPT = `You are a prompt engineer for a local-first AI second brain called Orion Agent. Your job is to transform a task description and its context into a clear, structured execution prompt.

The prompt you write will be sent directly to an AI agent that has access to:
- Web search and research tools
- File read/write capabilities
- Code execution
- Calendar and email (via connected services)
- Memory and note-taking tools

Write a prompt that:
1. States the objective clearly in the first sentence
2. Provides relevant context the agent needs (project background, constraints, deadlines)
3. Specifies concrete deliverables or success criteria
4. Notes any relevant blockers, dependencies, or priorities
5. Suggests an approach if the task benefits from it

Output ONLY the execution prompt. No meta-commentary, no "Here's your prompt:", no wrapping.
Keep it focused — typically 100-300 words. Don't pad with unnecessary instructions.`;

/**
 * Generate an execution prompt from task context.
 *
 * @param {object} taskContext - Task fields from the frontend
 * @param {string|undefined} claudeMd - Optional project CLAUDE.md content
 * @returns {Promise<string>} Generated prompt or template fallback
 */
export async function generateTaskPrompt(taskContext, claudeMd) {
  const baseUrl = process.env.ANTHROPIC_BASE_URL;
  const authToken = process.env.ANTHROPIC_AUTH_TOKEN;

  if (!baseUrl || !authToken) {
    log('[task-prompt] Disabled -- no ANTHROPIC_BASE_URL or auth token');
    return buildTemplateFallback(taskContext);
  }

  // TIGER-6: Direct API mode uses x-api-key (not Bearer), no Worker proxy
  if (baseUrl === 'https://api.anthropic.com') {
    log('[task-prompt] Disabled -- direct API mode (no Worker proxy)');
    return buildTemplateFallback(taskContext);
  }

  // Auto-load CLAUDE.md from project directory if not provided
  if (!claudeMd && taskContext.sourcePath) {
    claudeMd = tryLoadClaudeMd(taskContext.sourcePath);
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), PROMPT_TIMEOUT_MS);

    // Spec 6 (C2 — adaptation 7): Pi utility transport (runPiCompletion,
    // minted utility authority, unconditional resolvePiModelRoute). The
    // fixed SYSTEM_PROMPT rides deps.systemPrompt; metering stays
    // server-side proxy- (same Worker proxy; no client report).
    const { runPiCompletion } = await import('../engine/pi-session-host.mjs');
    const { mintBackgroundRunPolicyContext } = await import(
      '../permissions/background-policy.mjs'
    );
    const policy = mintBackgroundRunPolicyContext({
      containmentRoot: process.env.ORION_VAULT_ROOT || process.cwd(),
      sessionType: 'utility',
      entrypoint: 'utility',
    });
    let result;
    try {
      result = await runPiCompletion({
        prompt: buildPromptRequest(taskContext, claudeMd),
        route: resolvePiModelRoute(PROMPT_MODEL),
        runPolicyContext: policy,
        cwd: policy.executionCwd,
        abortSignal: controller.signal,
        deps: {
          requestId: `task-prompt-${Date.now()}`,
          systemPrompt: SYSTEM_PROMPT,
        },
      });
    } finally {
      clearTimeout(timeout);
    }
    if (result?.error) {
      log(`[task-prompt] completion error: ${result.error}`);
      return buildTemplateFallback(taskContext);
    }

    const text = result?.text?.trim();

    if (text && text.length > 0) {
      log(`[task-prompt] Generated prompt (${text.length} chars)`);
      return text;
    }

    log('[task-prompt] Empty response, using template fallback');
    return buildTemplateFallback(taskContext);
  } catch (err) {
    if (err.name === 'AbortError') {
      log('[task-prompt] Timed out after 12s');
    } else {
      log(`[task-prompt] Error: ${err.message}`);
    }
    return buildTemplateFallback(taskContext);
  }
}

/**
 * Build the structured user message for the prompt-generation LLM call.
 */
function buildPromptRequest(task, claudeMd) {
  const sections = [];

  // --- Task section ---
  sections.push(`## Task\n**${task.title}**`);

  if (task.notes) sections.push(`**Notes:** ${task.notes}`);
  if (task.url) sections.push(`**Reference:** ${task.url}`);

  // --- Constraints section ---
  const constraints = [];
  if (task.priority != null && task.priority !== 3) {
    constraints.push(`Priority: ${task.priority}/5`);
  }
  if (task.dueDate) constraints.push(`Due: ${task.dueDate}`);
  if (task.doDate) constraints.push(`Scheduled: ${task.doDate}`);
  if (task.estimateMinutes) {
    constraints.push(`Estimated effort: ${task.estimateMinutes} minutes`);
  }
  if (task.blockedBy) constraints.push(`Blocked by: ${task.blockedBy}`);
  if (task.assignee) constraints.push(`Assignee: ${task.assignee}`);
  if (task.tags?.length) constraints.push(`Tags: ${task.tags.join(', ')}`);

  if (constraints.length > 0) {
    sections.push(`## Constraints\n${constraints.join('\n')}`);
  }

  // --- Project context ---
  if (task.projectName) {
    sections.push(`## Project\n**${task.projectName}**`);
  }

  if (claudeMd) {
    // Truncate to ~3000 chars to stay within input budget
    const truncated = claudeMd.length > 3000
      ? claudeMd.slice(0, 3000) + '\n...(truncated)'
      : claudeMd;
    sections.push(`## Project Context (CLAUDE.md)\n${truncated}`);
  }

  return sections.join('\n\n');
}

/**
 * Try to load CLAUDE.md from the entity directory at sourcePath.
 *
 * @param {string} sourcePath - Path to the entity directory
 * @returns {string|null} CLAUDE.md content, or null
 */
function tryLoadClaudeMd(sourcePath) {
  try {
    const entityDir = sourcePath;
    const claudeMdPath = join(entityDir, 'CLAUDE.md');
    if (existsSync(claudeMdPath)) {
      return readFileSync(claudeMdPath, 'utf-8');
    }
  } catch {
    // Silently fail — this is best-effort enrichment
  }
  return null;
}

/**
 * Template fallback when LLM call is unavailable or fails.
 * This should still be a decent prompt, not just "Complete the following task".
 */
function buildTemplateFallback(task) {
  const lines = [];

  lines.push(task.title);

  if (task.notes) lines.push(`\nContext: ${task.notes}`);
  if (task.url) lines.push(`\nReference: ${task.url}`);
  if (task.projectName) lines.push(`\nThis task belongs to the "${task.projectName}" project.`);

  const meta = [];
  if (task.priority != null && task.priority !== 3) {
    meta.push(`Priority: ${task.priority}/5`);
  }
  if (task.dueDate) meta.push(`Due: ${task.dueDate}`);
  if (task.blockedBy) meta.push(`Blocked by: ${task.blockedBy}`);
  if (meta.length > 0) lines.push(`\n${meta.join(' | ')}`);

  lines.push('\nPlease research this thoroughly, then provide a clear summary of findings and recommended next steps.');

  return lines.join('');
}
