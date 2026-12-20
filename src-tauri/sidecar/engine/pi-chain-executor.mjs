/**
 * Pi Chain Executor - Sequential pipeline execution
 *
 * Runs an ordered array of ChainStep objects where each step's output feeds
 * the next via {previous} template variable. A shared {chain_dir} directory
 * holds file artifacts between steps (output files, reads files).
 *
 * Adapted from pi-subagents/chain-execution.ts + settings.ts, simplified to
 * the sequential pipeline pattern only (parallel dispatch is IMPL-004).
 *
 * @module engine/pi-chain-executor
 */

import { mkdirSync, rmSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { runSubagent } from './pi-subagent-runner.mjs';
import {
  assertTrustedRunPolicyContext,
  deriveChildRunPolicyContext,
} from '../permissions/run-policy-context.mjs';

// ---------------------------------------------------------------------------
// JSDoc typedefs
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} ChainStep
 * @property {string} agent - Agent name to execute
 * @property {string} [task] - Task template (supports {previous}, {task}, {chain_dir})
 * @property {string} [output] - Output file path relative to chain_dir (or absolute)
 * @property {string[]} [reads] - Files to read before execution (relative to chain_dir or absolute)
 * @property {string} [model] - Model override for this step (provider/modelId)
 * @property {string} [cwd] - Working directory override for this step
 */

/**
 * @typedef {Object} ChainResult
 * @property {Array<{ type: 'text', text: string }>} content - Final output content blocks
 * @property {ChainDetails} details - Execution metadata
 * @property {boolean} [isError] - True if chain failed (partial results available)
 */

/**
 * @typedef {Object} ChainDetails
 * @property {'chain'} mode - Always 'chain'
 * @property {import('./pi-subagent-runner.mjs').SubagentResult[]} results - Per-step results
 * @property {string[]} chainAgents - Agent names in execution order
 * @property {number} totalSteps - Total number of steps in the chain
 * @property {string} chainDir - Path to shared chain directory
 * @property {number} [currentStepIndex] - Index of currently executing step (for progress)
 */

/**
 * @typedef {Object} ChainOptions
 * @property {string} [cwd] - Default working directory for steps
 * @property {string} [runId] - Unique run ID (auto-generated if omitted)
 * @property {AbortSignal} [signal] - Abort signal for cancellation
 * @property {string} [agentsDir] - Path to agents directory
 * @property {{ engine: 'pi', provider: string, modelId: string }} [route] - Default model routing
 * @property {string} [effort] - Orion effort level
 * @property {string} [callId] - Shared call ID for depth tracking across chain
 * @property {number} [timeoutMs] - Per-step timeout in ms
 * @property {function} [onUpdate] - Progress callback (called after each step completes)
 * @property {function} [log] - Logging function
 * @property {function} [emit] - IPC emit function for SubAgentPanel visibility
 * @property {string} [requestId] - Parent request ID for event correlation
 * @property {string} [conversationId] - Conversation ID for event correlation
 */

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Maximum age before stale chain dirs get cleaned up (24 hours) */
const CHAIN_DIR_MAX_AGE_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Chain directory management
// ---------------------------------------------------------------------------

/**
 * Resolve the base directory for chain run storage.
 * Throws if ORION_APP_DATA_DIR is unset.
 *
 * @returns {string} Base directory for pi-chain-runs/
 */
function getChainRunsBaseDir() {
  const appDataDir = process.env.ORION_APP_DATA_DIR;
  if (!appDataDir) {
    throw new Error('ORION_APP_DATA_DIR not set — sidecar misconfigured. Rust always sets this env var; see docs/architecture/env-var-forwarding.md');
  }
  return join(appDataDir, 'pi-chain-runs');
}

/**
 * Create a chain directory for a specific run.
 *
 * @param {string} runId - Unique identifier for this chain run
 * @returns {string} Absolute path to the created chain directory
 */
function createChainDir(runId) {
  const chainDir = join(getChainRunsBaseDir(), runId);
  mkdirSync(chainDir, { recursive: true });
  return chainDir;
}

/**
 * Remove a chain directory. Best-effort — failures are silently ignored.
 *
 * @param {string} chainDir - Absolute path to chain directory
 */
function removeChainDir(chainDir) {
  try {
    rmSync(chainDir, { recursive: true });
  } catch {
    // Chain cleanup is best-effort
  }
}

/**
 * Clean up chain directories older than 24 hours.
 * Called at the start of each chain run to prevent accumulation.
 */
function cleanupOldChainDirs() {
  const baseDir = getChainRunsBaseDir();
  if (!existsSync(baseDir)) return;

  const now = Date.now();
  let dirs;
  try {
    dirs = readdirSync(baseDir);
  } catch {
    return; // Best-effort cleanup
  }

  for (const dir of dirs) {
    try {
      const dirPath = join(baseDir, dir);
      const stat = statSync(dirPath);
      if (stat.isDirectory() && now - stat.mtimeMs > CHAIN_DIR_MAX_AGE_MS) {
        rmSync(dirPath, { recursive: true });
      }
    } catch {
      // Skip unreadable directories
    }
  }
}

// ---------------------------------------------------------------------------
// Template resolution
// ---------------------------------------------------------------------------

/**
 * Resolve task templates for a chain's steps.
 * Default: first step uses {task}, subsequent steps use {previous}.
 *
 * @param {ChainStep[]} steps - Chain steps
 * @returns {string[]} Resolved template strings per step
 */
function resolveChainTemplates(steps) {
  return steps.map((step, i) => {
    if (step.task) return step.task;
    // Default: first step processes the original task, others forward output
    return i === 0 ? '{task}' : '{previous}';
  });
}

/**
 * Substitute template variables in a task string.
 *
 * @param {string} template - Task template with {previous}, {task}, {chain_dir} placeholders
 * @param {string} previousOutput - Output from the prior step (empty for first step)
 * @param {string} originalTask - The original user task
 * @param {string} chainDir - Absolute path to the shared chain directory
 * @returns {string} Resolved task string
 */
function resolveStepTask(template, previousOutput, originalTask, chainDir) {
  return template
    .replace(/\{previous\}/g, previousOutput)
    .replace(/\{task\}/g, originalTask)
    .replace(/\{chain_dir\}/g, chainDir);
}

/**
 * Resolve a file path: absolute paths pass through, relative paths get chainDir prepended.
 *
 * @param {string} filePath
 * @param {string} chainDir
 * @returns {string} Absolute path
 */
function resolveChainPath(filePath, chainDir) {
  return isAbsolute(filePath) ? filePath : join(chainDir, filePath);
}

/**
 * Build instruction prefix/suffix for a chain step based on its output and reads config.
 * These instructions are prepended/appended to the resolved task text to guide the agent.
 *
 * @param {ChainStep} step - The chain step
 * @param {string} chainDir - Shared chain directory path
 * @param {string|undefined} previousOutput - Previous step's text output (injected if task template doesn't use {previous})
 * @returns {{ prefix: string, suffix: string }}
 */
function buildChainInstructions(step, chainDir, previousOutput) {
  const prefixParts = [];
  const suffixParts = [];

  // READS: tell agent which files to read first
  if (step.reads && step.reads.length > 0) {
    const files = step.reads.map((f) => resolveChainPath(f, chainDir));
    prefixParts.push(`[Read from: ${files.join(', ')}]`);
  }

  // OUTPUT: tell agent where to write its output
  if (step.output) {
    const outputPath = resolveChainPath(step.output, chainDir);
    prefixParts.push(`[Write to: ${outputPath}]`);
  }

  // If the task template did NOT include {previous} but there IS previous output,
  // inject it in the suffix so the agent still has context
  if (previousOutput && previousOutput.trim()) {
    suffixParts.push(`Previous step output:\n${previousOutput.trim()}`);
  }

  const prefix = prefixParts.length > 0
    ? prefixParts.join('\n') + '\n\n'
    : '';

  const suffix = suffixParts.length > 0
    ? '\n\n---\n' + suffixParts.join('\n')
    : '';

  return { prefix, suffix };
}

// ---------------------------------------------------------------------------
// Main: executeChain()
// ---------------------------------------------------------------------------

/**
 * Execute a chain of subagent steps sequentially.
 *
 * Each step's text output becomes the {previous} template variable for the next step.
 * All steps share a {chain_dir} directory for file-based artifact exchange.
 * On failure, execution stops and partial results are returned with isError=true.
 *
 * @param {ChainStep[]} chainSteps - Ordered array of chain steps
 * @param {string} originalTask - The original user task prompt
 * @param {ChainOptions} [options] - Execution options
 * @returns {Promise<ChainResult>}
 */
export async function executeChain(chainSteps, originalTask, options = {}) {
  const log = options.log || (() => {});
  const runId = options.runId || randomUUID();
  const callId = options.callId || randomUUID();

  // Validate input
  if (!chainSteps || chainSteps.length === 0) {
    return {
      content: [{ type: 'text', text: 'Chain has no steps to execute.' }],
      details: {
        mode: 'chain',
        results: [],
        chainAgents: [],
        totalSteps: 0,
        chainDir: '',
      },
      isError: true,
    };
  }

  const parentRunPolicyContext = assertTrustedRunPolicyContext(options.runPolicyContext);
  const childRunPolicyContexts = chainSteps.map((step) =>
    deriveChildRunPolicyContext(parentRunPolicyContext, {
      requestedCwd: step.cwd || options.cwd || parentRunPolicyContext.executionCwd,
    }),
  );

  // Cleanup stale chain dirs from prior runs (24h age check)
  cleanupOldChainDirs();

  // Create shared chain directory
  const chainDir = createChainDir(runId);
  log(`[pi-chain-executor] Chain started: ${chainSteps.length} steps, runId=${runId}, chainDir=${chainDir}`);

  // Resolve templates for all steps upfront
  const templates = resolveChainTemplates(chainSteps);
  const chainAgents = chainSteps.map((s) => s.agent);
  const totalSteps = chainSteps.length;

  /** @type {import('./pi-subagent-runner.mjs').SubagentResult[]} */
  const results = [];
  let prev = '';

  for (let i = 0; i < totalSteps; i++) {
    // Check abort signal before each step
    if (options.signal?.aborted) {
      log(`[pi-chain-executor] Chain aborted before step ${i + 1}/${totalSteps}`);
      return {
        content: [{ type: 'text', text: buildChainSummary(results, chainAgents, totalSteps, chainDir, true) }],
        details: {
          mode: 'chain',
          results,
          chainAgents,
          totalSteps,
          chainDir,
          currentStepIndex: i,
        },
        isError: true,
      };
    }

    const step = chainSteps[i];
    const childRunPolicyContext = childRunPolicyContexts[i];
    const template = templates[i];

    // Resolve template variables
    const resolvedTask = resolveStepTask(template, prev, originalTask, chainDir);

    // Check whether the task template already included {previous}
    const templateHasPrevious = template.includes('{previous}');

    // Build instruction prefix/suffix
    const { prefix, suffix } = buildChainInstructions(
      step,
      chainDir,
      // Only inject previous in suffix if the template didn't already include it
      templateHasPrevious ? undefined : prev,
    );

    const fullTask = prefix + resolvedTask + suffix;

    log(`[pi-chain-executor] Step ${i + 1}/${totalSteps}: agent="${step.agent}", taskLen=${fullTask.length}`);

    // Execute the step via runSubagent.
    // TASK-002 (c): deterministic per-step toolId derived from the outer
    // spawn_subagent toolCallId (`${parentToolCallId}-chain-${i}`) so each
    // step's start/complete pair is parent-traceable. Only injected when the
    // parent id is present — otherwise omit so runSubagent's randomUUID
    // fallback (`options.toolId || randomUUID()`) still applies.
    // TASK-002 (b): inherit the background flag from the parent session.
    const result = await runSubagent(step.agent, fullTask, {
      cwd: childRunPolicyContext.executionCwd,
      runPolicyContext: childRunPolicyContext,
      agentsDir: options.agentsDir,
      additionalAgentsDirs: options.additionalAgentsDirs,
      route: options.route,
      effort: options.effort,
      callId,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      modelOverride: step.model,
      customTools: options.customTools,
      skillsPaths: options.skillsPaths,
      subagentWriter: options.subagentWriter,
      canUseTool: options.canUseTool,
      noUserAvailable: options.noUserAvailable,
      capabilities: options.capabilities,
      sandboxPolicyOverride: options.sandboxPolicyOverride,
      sandboxEnabled: options.sandboxEnabled,
      commandPrefixBypass: options.commandPrefixBypass,
      deniedCommandPrefixes: options.deniedCommandPrefixes,
      emit: options.emit,
      requestId: options.requestId,
      conversationId: options.conversationId,
      isBackground: options.isBackground,
      ...(options.parentToolCallId
        ? { toolId: `${options.parentToolCallId}-chain-${i}` }
        : {}),
      log,
    });

    results.push(result);

    // Notify progress callback
    if (options.onUpdate) {
      try {
        options.onUpdate({
          content: [{ type: 'text', text: result.text }],
          details: {
            mode: 'chain',
            results: [...results],
            chainAgents,
            totalSteps,
            chainDir,
            currentStepIndex: i,
          },
        });
      } catch {
        // onUpdate errors are non-fatal
      }
    }

    // Check for step failure
    if (result.exitCode !== 0) {
      log(`[pi-chain-executor] Step ${i + 1}/${totalSteps} failed: agent="${step.agent}", error="${result.error}"`);
      // Chain stops on failure; chain_dir preserved for debugging
      return {
        content: [{ type: 'text', text: buildChainSummary(results, chainAgents, totalSteps, chainDir, true) }],
        details: {
          mode: 'chain',
          results,
          chainAgents,
          totalSteps,
          chainDir,
          currentStepIndex: i,
        },
        isError: true,
      };
    }

    // Forward this step's output as {previous} for the next step
    prev = result.text;
    log(`[pi-chain-executor] Step ${i + 1}/${totalSteps} completed: agent="${step.agent}", outputLen=${prev.length}`);
  }

  // All steps succeeded
  log(`[pi-chain-executor] Chain completed: ${totalSteps} steps, all succeeded`);
  if (!options.keepChainDir) removeChainDir(chainDir);
  return {
    content: [{ type: 'text', text: buildChainSummary(results, chainAgents, totalSteps, chainDir, false) }],
    details: {
      mode: 'chain',
      results,
      chainAgents,
      totalSteps,
      chainDir,
    },
  };
}

// ---------------------------------------------------------------------------
// Summary builder
// ---------------------------------------------------------------------------

/**
 * Build a human-readable summary of chain execution.
 *
 * @param {import('./pi-subagent-runner.mjs').SubagentResult[]} results
 * @param {string[]} chainAgents
 * @param {number} totalSteps
 * @param {string} chainDir
 * @param {boolean} hasError
 * @returns {string}
 */
function buildChainSummary(results, chainAgents, totalSteps, chainDir, hasError) {
  const parts = [];

  if (hasError) {
    parts.push(`Chain execution stopped after ${results.length}/${totalSteps} steps.`);
    const failedStep = results[results.length - 1];
    if (failedStep?.error) {
      parts.push(`Failed step: ${failedStep.agent} - ${failedStep.error}`);
    }
    if (failedStep?.cancelled) {
      parts.push('Chain was cancelled.');
    }
  } else {
    parts.push(`Chain completed: ${totalSteps}/${totalSteps} steps.`);
  }

  parts.push(`Agents: ${chainAgents.slice(0, results.length).join(' -> ')}`);
  parts.push(`Chain directory: ${chainDir}`);

  // Include the final step's output as the chain result
  const lastSuccessful = [...results].reverse().find((r) => r.exitCode === 0);
  if (lastSuccessful?.text) {
    parts.push('');
    parts.push(lastSuccessful.text);
  }

  return parts.join('\n');
}

// ---------------------------------------------------------------------------
// Exports for testing / internal use
// ---------------------------------------------------------------------------

export { createChainDir, removeChainDir, cleanupOldChainDirs };
export { resolveChainTemplates, resolveStepTask, buildChainInstructions };
