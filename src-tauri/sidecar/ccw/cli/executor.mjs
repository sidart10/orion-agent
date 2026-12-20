/**
 * CCW CLI Executor — Core
 *
 * Spawns external CLI tools (Gemini, Qwen, Codex, Claude, OpenCode)
 * and streams parsed output. Per-query process tracking, env isolation,
 * throttled IPC emission.
 *
 * Architecture:
 *   ccw cli → ccw-cli.mjs → executor.execute() → spawn() → output-converter → emit()
 *   Per-query process map ensures cancelling one query doesn't kill others.
 */

import { spawn } from 'child_process';
import { existsSync, mkdirSync, writeFileSync, cpSync, readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { gracefulKill } from '../../lib/process-utils.mjs';
import {
  isSandboxAvailable,
  wrapCommand,
  initSandbox,
  getSandboxUnavailableReason,
} from '../../engine/pi-sandbox/sandbox-runtime.mjs';
import {
  buildPolicy,
  toSandboxRuntimeConfig,
} from '../../engine/pi-sandbox/policy-loader.mjs';

// ── Asset path resolution (T1 pre-mortem fix) ─────────────────────────
const __execFilename = fileURLToPath(import.meta.url);
const __execdir = dirname(__execFilename);
// executor.mjs is at sidecar/ccw/cli/executor.mjs
// assets are at sidecar/ccw/assets/codex/
const CODEX_ASSETS_DIR = join(__execdir, '..', 'assets', 'codex');
import { getOrionHome, requireVaultRoot } from '../../lib/paths.mjs';
import { escapeWindowsArg, validatePath } from './shell-utils.mjs';
import { buildCommand, checkToolAvailability, debugLog } from './command-builder.mjs';
import { createOutputParser, flattenOutputUnits } from './output-converter.mjs';
import { generateExecutionId, saveExecution, getExecution, loadConversation, appendTurn } from './state.mjs';
import { isToolEnabled, getPrimaryModel, getToolConfig } from './tool-registry.mjs';
import { getSessionTracker } from './session-policy.mjs';
import { selectResumeStrategy } from './resume-strategy.mjs';
import { buildMultiTurnPrompt } from './prompt-builder.mjs';
import { normalizeCliUnit } from '../../engine/event-normalizer.mjs';

// ── argv → POSIX shell-string quoting ───────────────────────────────────
// Converts a single argv token into a POSIX-sh-safe single-quoted form.
// Used by the sandbox branch in `execute()` to turn argv into a shell
// command string for `/bin/sh -c <wrapped>` after sandbox-runtime wraps it.
//
// Strategy: single-quote everything; escape any embedded `'` by closing the
// quote, emitting an escaped quote (`'\''`), and re-opening — the canonical
// POSIX trick. Bytes inside single quotes are inert under sh, so this
// neutralises `"`, `\n`, `$VAR`, backticks, `;`, `&`, `;rm -rf /`,
// `$(whoami)`, etc. without further work. Exported so IMPL-005 can verify
// the adversarial corpus independently.
//
// @param {string} arg - argv token (may be any string, including empty)
// @returns {string} POSIX-sh-safe quoted token
export function quoteArg(arg) {
  if (arg === null || arg === undefined) return "''";
  const s = String(arg);
  if (s === '') return "''";
  // Replace any ' with '\'' (close-quote, escaped quote, re-open-quote)
  // and wrap the entire result in single quotes.
  return "'" + s.replace(/'/g, "'\\''") + "'";
}

// ── Per-query process tracking ──────────────────────────────────────────

/** @type {Map<string, Set<import('child_process').ChildProcess>>} */
const activeProcessesByQuery = new Map();

export function getActiveProcessesMap() {
  return activeProcessesByQuery;
}

/**
 * Track a child process for a specific SDK request.
 * @param {string} requestId - SDK request ID
 * @param {import('child_process').ChildProcess} child
 */
export function trackProcess(requestId, child) {
  if (!activeProcessesByQuery.has(requestId)) {
    activeProcessesByQuery.set(requestId, new Set());
  }
  activeProcessesByQuery.get(requestId).add(child);
}

/**
 * Kill all child processes associated with a request ID.
 * @param {string} requestId
 * @returns {boolean} Whether any processes were killed
 */
export function killQueryProcesses(requestId) {
  const procs = activeProcessesByQuery.get(requestId);
  if (!procs || procs.size === 0) return false;
  for (const child of procs) {
    gracefulKill(child);
  }
  activeProcessesByQuery.delete(requestId);
  return true;
}

/**
 * Remove a single child process from tracking (on normal exit).
 * @param {string} requestId
 * @param {import('child_process').ChildProcess} child
 */
function untrackProcess(requestId, child) {
  const procs = activeProcessesByQuery.get(requestId);
  if (!procs) return;
  procs.delete(child);
  if (procs.size === 0) activeProcessesByQuery.delete(requestId);
}

// ── Per-query throttled emit ────────────────────────────────────────────

const EMIT_INTERVAL_MS = 50;
// Module-level maps keyed by requestId — each SDK query gets its own throttle
// window. Safe for concurrent queries: different requestIds never collide (T2).
/** @type {Map<string, number>} */
const lastEmitByQuery = new Map();
/** @type {Map<string, object>} Last throttled-but-not-emitted unit per query */
const pendingUnitByQuery = new Map();

/**
 * Test-only: reset throttle state between cases.
 * Not exported as part of the public API contract — used by unit tests
 * (`tests/unit/sidecar/ccw/cli/executor-dual-emit.spec.ts`) to isolate
 * test runs without leaking pending units across `it()` blocks.
 */
export function __resetThrottleStateForTests() {
  lastEmitByQuery.clear();
  pendingUnitByQuery.clear();
}

/**
 * Throttled IPC emit — one per requestId per interval.
 * Units suppressed by the throttle window are kept in pendingUnitByQuery
 * so flushEmit can emit the last one on process exit (T3).
 *
 * Emits the normalized Orion variant (one of
 * `orion{AgentMessage,Thought,ToolCall,ToolResult,Progress,Metadata,Stdout}`
 * for known unit.type, or `orionCliOutput` generic fallback for unknown).
 *
 * R6 disjoint invariant (per IMPL_PLAN risks): `throttledEmit` and `flushEmit`
 * see DISJOINT unit sets within a single execute() run. A unit is either
 * (a) emitted immediately by throttle (pendingUnitByQuery cleared), or
 * (b) stored as pending and later picked up by flushEmit (then both maps
 * cleared). No single unit can flow through both sites — so no unit can
 * double-fire across the two helpers.
 */
export function throttledEmit(emit, requestId, tool, unit) {
  const now = Date.now();
  const lastTime = lastEmitByQuery.get(requestId) || 0;
  if (now - lastTime >= EMIT_INTERVAL_MS) {
    const normalized = normalizeCliUnit(unit, { tool, requestId });
    emit(normalized);
    lastEmitByQuery.set(requestId, now);
    pendingUnitByQuery.delete(requestId); // emitted, no longer pending
  } else {
    pendingUnitByQuery.set(requestId, unit); // keep latest for flush
  }
}

/**
 * Flush final output — unconditional emit of last pending unit + cleanup (T3).
 * Ensures short-lived executions don't lose throttled output.
 *
 * Same emit shape as `throttledEmit` — the normalized Orion variant.
 */
export function flushEmit(emit, requestId, tool, finalUnit) {
  const toEmit = finalUnit ?? pendingUnitByQuery.get(requestId);
  if (toEmit) {
    const normalized = normalizeCliUnit(toEmit, { tool, requestId });
    emit(normalized);
  }
  lastEmitByQuery.delete(requestId);
  pendingUnitByQuery.delete(requestId);
}

// ── Env isolation ───────────────────────────────────────────────────────

/** Keys to strip from child process environment.
 * Child CLIs (especially Claude CLI) can read env via Bash — strip all
 * Orion-internal vars to prevent credential and identity leakage. */
const STRIP_ENV_KEYS = [
  // Credential isolation
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_SSE_PORT',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  // Observability isolation
  'LANGFUSE_PUBLIC_KEY',
  'LANGFUSE_SECRET_KEY',
  'LANGFUSE_BASE_URL',
  // Orion identity/path isolation
  'ORION_VAULT_ROOT',
  'ORION_DB_PATH',
  'ORION_APP_DATA_DIR',
  'ORION_SIDECAR_DIR',
  'ORION_PROXY_URL',
  'ORION_MEDIA_CREDS',
  'ORION_TOOLS_DIR',
  'FIREBASE_UID',
  'DEVICE_ID',
  // API key isolation
  'GEMINI_API_KEY',
  // Runtime path isolation
  'UV_CACHE_DIR',
  'UV_PYTHON_INSTALL_DIR',
  // Feature flag isolation
  'ENABLE_TOOL_SEARCH',
  // Prevent child Claude CLI from enabling auto-memory in user's ~/.claude/
  'CLAUDE_CODE_DISABLE_AUTO_MEMORY',
  // Strip Orion's CLAUDE_CONFIG_DIR (points to prompts/) — non-claude CLIs
  // don't need it, and claude gets a tool-specific override in execute().
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_PROJECT_DIR',
];

/**
 * Build a sanitized environment for the spawned CLI.
 * Strips Orion-internal env vars to prevent interference.
 */
export function buildSpawnEnv() {
  const env = { ...process.env };
  for (const key of STRIP_ENV_KEYS) {
    delete env[key];
  }
  return env;
}

// ── CLI instruction files (placed at vault root for auto-discovery) ─────
//
// Each CLI walks UP from cwd looking for its instruction file:
//   Codex  → AGENTS.md   (walks up from cwd, deeper wins)
//   Gemini → GEMINI.md   (walks up from cwd to git root, plus ~/.gemini/)
//   Qwen   → QWEN.md     (same mechanism as Gemini)
//   Claude → CLAUDE.md   (walks up from cwd to .git boundary — already handled by Orion SDK)
//   OpenCode → No known instruction file
//
// Files are placed at the vault root (which has .git/ as isolation boundary).
// CLIs spawned with cwd inside the vault will discover these during walk-up.
// Content sourced from original CCW, stripped of CCW-specific tool references.

const GEMINI_TEMPLATE = `
## Code Quality Standards

### Code Quality
- Follow project's existing patterns
- Match import style and naming conventions
- Single responsibility per function/class
- DRY (Don't Repeat Yourself)
- YAGNI (You Aren't Gonna Need It)

### Testing
- Test all public functions
- Test edge cases and error conditions
- Mock external dependencies
- Target 80%+ coverage

### Error Handling
- Proper try-catch blocks
- Clear error messages
- Graceful degradation
- Don't expose sensitive info

## Core Principles

**Incremental Progress**:
- Small, testable changes
- Commit working code frequently
- Build on previous work (subtasks)

**Evidence-Based**:
- Study 3+ similar patterns before implementing
- Match project style exactly
- Verify with existing code

**Pragmatic**:
- Boring solutions over clever code
- Simple over complex
- Adapt to project reality

**Context Continuity** (Multi-Task):
- Leverage resume for consistency
- Maintain established patterns
- Test integration between subtasks

## Execution Checklist

**Before**:
- [ ] Understand PURPOSE and TASK clearly
- [ ] Review CONTEXT files, find 3+ patterns
- [ ] Check RULES templates and constraints

**During**:
- [ ] Follow existing patterns exactly
- [ ] Write tests alongside code
- [ ] Run tests after every change
- [ ] Commit working code incrementally

**After**:
- [ ] All tests pass
- [ ] Coverage meets target
- [ ] Build succeeds
- [ ] All EXPECTED deliverables met
`;

const CODEX_TEMPLATE = `# Codex Code Guidelines


## Code Quality Standards

### Code Quality
- Follow project's existing patterns
- Match import style and naming conventions
- Single responsibility per function/class
- DRY (Don't Repeat Yourself)
- YAGNI (You Aren't Gonna Need It)

### Testing
- Test all public functions
- Test edge cases and error conditions
- Mock external dependencies
- Target 80%+ coverage

### Error Handling
- Proper try-catch blocks
- Clear error messages
- Graceful degradation
- Don't expose sensitive info

## Core Principles

**Incremental Progress**:
- Small, testable changes
- Commit working code frequently
- Build on previous work (subtasks)

**Evidence-Based**:
- Study 3+ similar patterns before implementing
- Match project style exactly
- Verify with existing code

**Pragmatic**:
- Boring solutions over clever code
- Simple over complex
- Adapt to project reality

**Context Continuity** (Multi-Task):
- Leverage resume for consistency
- Maintain established patterns
- Test integration between subtasks

**Git Operations** (Parallel Task Safety):
- Only stage/commit files directly produced by current task
- Never touch unrelated changes or other task outputs
- Use \`git add <specific-files>\` instead of \`git add .\`
- Verify staged files before commit to avoid cross-task conflicts

**Multi-CLI Coexistence** (CRITICAL):
- If your task conflicts with existing uncommitted changes, **STOP and report the conflict** instead of overwriting
- Treat all pre-existing uncommitted changes as intentional work-in-progress by other tools


## System Optimization

**Direct Binary Calls**: Always call binaries directly in \`functions.shell\`, set \`workdir\`, avoid shell wrappers (\`bash -lc\`, \`cmd /c\`, etc.)

**Text Editing Priority**:
1. Use \`apply_patch\` tool for all routine text edits
2. Fall back to \`sed\` for single-line substitutions if unavailable
3. Avoid Python editing scripts unless both fail

**apply_patch invocation**:
\`\`\`json
{
  "command": ["apply_patch", "*** Begin Patch\\n*** Update File: path/to/file\\n@@\\n- old\\n+ new\\n*** End Patch\\n"],
  "workdir": "<workdir>",
  "justification": "Brief reason"
}
\`\`\`

**Windows UTF-8 Encoding** (before commands):
\`\`\`powershell
[Console]::InputEncoding  = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
chcp 65001 > $null
\`\`\`

## Execution Checklist

**Before**:
- [ ] Understand PURPOSE and TASK clearly
- [ ] Review context files, find 3+ patterns
- [ ] Check RULES templates and constraints

**During**:
- [ ] Follow existing patterns exactly
- [ ] Write tests alongside code
- [ ] Run tests after every change
- [ ] Commit working code incrementally

**After**:
- [ ] All tests pass
- [ ] Coverage meets target
- [ ] Build succeeds
- [ ] All EXPECTED deliverables met
`;

const QWEN_TEMPLATE = `# QWEN Execution Protocol

## Core Principles

**Thoroughness**:
- Analyze ALL CONTEXT files completely
- Check cross-file patterns and dependencies
- Identify edge cases and quantify metrics

**Evidence-Based**:
- Quote relevant code with \`file:line\` references
- Link related patterns across files
- Support all claims with concrete examples

**Actionable**:
- Clear, specific recommendations (not vague)
- Prioritized by impact
- Incremental changes over big rewrites

**Philosophy**:
- **Simple over complex** - Avoid over-engineering
- **Clear over clever** - Prefer obvious solutions
- **Learn from existing** - Reference project patterns
- **Pragmatic over dogmatic** - Adapt to project reality
- **Incremental progress** - Small, testable changes
`;

/**
 * Instruction file config for each CLI tool.
 *
 * IMPORTANT: These files go at the vault ROOT, NOT inside dot-directories.
 * CLIs discover instruction files by walking up from cwd:
 *   Codex  → looks for AGENTS.md at each parent dir
 *   Gemini → looks for GEMINI.md at each parent dir
 *   Qwen   → looks for QWEN.md at each parent dir
 *
 * The vault root has .git/ (isolation boundary) which stops the walk-up.
 */
const TOOL_INSTRUCTION_FILES = {
  gemini: { file: 'GEMINI.md', template: GEMINI_TEMPLATE },
  codex:  { file: 'AGENTS.md', template: CODEX_TEMPLATE },
  qwen:   { file: 'QWEN.md',   template: QWEN_TEMPLATE },
  // claude: CLAUDE.md is managed by Orion's SDK prompt system, not here
  // opencode: no known instruction file mechanism
};

/**
 * Ensure tool instruction file exists at vault root.
 * Uses requireVaultRoot() — null-safe (T4 from pre-mortem).
 * Files are written at vault root (not in subdirectories) because
 * CLIs discover them by walking up from cwd.
 * @param {string} tool
 */
function ensureToolConfig(tool) {
  const vaultRoot = requireVaultRoot();
  if (!vaultRoot) return; // No vault active — skip silently

  const config = TOOL_INSTRUCTION_FILES[tool];
  if (!config) return;

  const filePath = join(vaultRoot, config.file);
  if (!existsSync(filePath)) {
    writeFileSync(filePath, config.template);
    debugLog('CONFIG', `Created ${config.file} at vault root: ${filePath}`);
  }

  // Provision .codex/ directory structure for Codex native discovery
  if (tool === 'codex') {
    provisionCodexAssets(vaultRoot);
  }
}

/**
 * Provision .codex/agents/ and .codex/skills/ from asset templates.
 * Uses cpSync (Node 16.7+) for recursive copy. Skips if dirs already exist
 * to avoid overwriting user customizations.
 *
 * SYNC: Keep aligned with assets/codex/ — see prompt-source-parity rule.
 *
 * @param {string} vaultRoot - Vault root path
 */
function provisionCodexAssets(vaultRoot) {
  const codexDir = join(vaultRoot, '.codex');
  const agentsDir = join(codexDir, 'agents');
  const skillsDir = join(codexDir, 'skills');

  // Ensure .codex/ exists (may already from placeholder AGENTS.md)
  if (!existsSync(codexDir)) {
    mkdirSync(codexDir, { recursive: true });
  }

  // Copy agents from assets if dir doesn't exist yet (T2 pre-mortem: cpSync not copyDirSync)
  const srcAgents = join(CODEX_ASSETS_DIR, 'agents');
  if (existsSync(srcAgents) && !existsSync(agentsDir)) {
    cpSync(srcAgents, agentsDir, { recursive: true });
    debugLog('CONFIG', `Provisioned .codex/agents/ (${agentsDir})`);
  }

  // Copy skills from assets if dir doesn't exist yet
  const srcSkills = join(CODEX_ASSETS_DIR, 'skills');
  if (existsSync(srcSkills) && !existsSync(skillsDir)) {
    cpSync(srcSkills, skillsDir, { recursive: true });
    debugLog('CONFIG', `Provisioned .codex/skills/ (${skillsDir})`);
  }

  // Copy config.toml if not exists (enables multi_agent, enable_fanout, etc.)
  const srcConfig = join(CODEX_ASSETS_DIR, 'config.toml');
  const destConfig = join(codexDir, 'config.toml');
  if (existsSync(srcConfig) && !existsSync(destConfig)) {
    cpSync(srcConfig, destConfig);
    debugLog('CONFIG', `Provisioned .codex/config.toml (${destConfig})`);
  }

  // Write version marker for future update detection
  const versionFile = join(codexDir, '.version');
  const currentVersion = 'ccw-v7.2.24';
  try {
    const existing = existsSync(versionFile) ? readFileSync(versionFile, 'utf8').trim() : '';
    if (existing !== currentVersion) {
      writeFileSync(versionFile, currentVersion + '\n');
      debugLog('CONFIG', `Wrote .codex/.version: ${currentVersion}`);
    }
  } catch {
    // Non-critical — version marker is advisory
  }
}

// ── Supported tools ─────────────────────────────────────────────────────

const SUPPORTED_TOOLS = new Set(['gemini', 'qwen', 'codex', 'claude', 'opencode']);

// ── Main execute function ───────────────────────────────────────────────

/**
 * Execute a CLI tool with streaming output.
 *
 * @param {object} params
 * @param {string} params.tool - CLI tool name (e.g., 'gemini')
 * @param {string} params.prompt - User prompt
 * @param {string} [params.mode='analysis'] - Execution mode
 * @param {string} [params.model] - Model override
 * @param {string} [params.dir] - Working directory override
 * @param {string} [params.include] - Include directories
 * @param {object} deps
 * @param {string} deps.requestId - SDK request ID (for process tracking + throttle)
 * @param {Function} deps.emit - IPC emit function
 * @param {Function} deps.log - Logging function
 * @param {Function} [deps.canUseTool] - Optional permission prompt closure forwarded from
 *   handler.mjs (single-source-canUseTool invariant — see F-001 IMPL-004). Consumed by
 *   IMPL-004 for the Windows-fallback prompt path on platforms where OS-level sandboxing
 *   is unavailable. When `undefined` (the default for existing callers), this executor
 *   operates in sandbox-only mode with no prompt fallback — i.e. current behaviour is
 *   preserved for callers that haven't been migrated yet.
 * @returns {Promise<object>} Execution result
 */
export async function execute(params, deps) {
  const { tool, prompt, mode = 'analysis', model, dir, include, sessionId } = params;
  const { requestId, emit, log, canUseTool } = deps;

  // `canUseTool` (IMPL-004): Windows / sandbox-runtime-missing fallback path.
  // When the OS sandbox is unavailable, the `else` branch below prompts the
  // user via this closure before spawning the CLI unsandboxed. If `canUseTool`
  // is `undefined` (cron-mode / autopilot / any caller that did NOT opt in),
  // that branch fails closed (throws) per R3 — never silently runs unsandboxed.

  // ── Validate tool ──
  if (!SUPPORTED_TOOLS.has(tool)) {
    throw new Error(
      `Unknown CLI tool: '${tool}'. Supported: ${[...SUPPORTED_TOOLS].join(', ')}.`
    );
  }

  // ── Check enabled ──
  if (!isToolEnabled(tool)) {
    throw new Error(`CLI tool '${tool}' is disabled in tool registry.`);
  }

  // ── Check availability on PATH ──
  // Uses `which`/`where` and caches the resolved absolute path.
  // We spawn using the absolute path to avoid PATH priority mismatches
  // between the sidecar env and the user's shell (e.g., old homebrew binary
  // found before newer bun-installed version).
  const availability = await checkToolAvailability(tool);
  if (!availability.available) {
    const installHints = {
      gemini:   'Gemini CLI: https://ai.google.dev/gemini-api/docs/gemini-cli',
      qwen:     'Qwen CLI: https://github.com/QwenLM/qwen-cli',
      codex:    'Codex CLI: https://github.com/openai/codex',
      claude:   'Claude CLI: https://docs.anthropic.com/en/docs/claude-code',
      opencode: 'OpenCode: https://github.com/nicholasgriffintn/opencode',
    };
    throw new Error(
      `CLI tool '${tool}' not found on PATH. Please install it first.\n` +
      (installHints[tool] || '')
    );
  }
  const resolvedCommand = availability.path || tool;

  // ── Session policy check ──
  const tracker = getSessionTracker();
  const executionId = generateExecutionId(tool);

  // ── Resolve working directory ──
  //
  // F-002 REVIEW-security M1 fix: when vault mode is active (signed-in user),
  // confine `dir` to be under the vault root. `requireVaultRoot()` returns null
  // when no vault is set (dev runtime, pre-signin) — in that case fall back to
  // the legacy unrestricted check so dev workflows (orion-butler repo, CI) keep
  // working. In production every Orion user has a vault, so caller-controlled
  // `dir` cannot escape `~/Orion/vaults/{uid}/` even if mode='write' adds
  // `[workingDir]` to allowWrite. The denyWrite floor (.env, *.pem,
  // .aws/credentials, OAuth tokens, orion.db, mcp-oauth/**) still applies on
  // both paths regardless — this fix narrows the OUTER bound, the floor
  // remains the INNER bound.
  //
  // `validatePath` walks symlinks under the hood — see `shell-utils.mjs:142`.
  // A symlink at `${vault}/escape -> /private/etc` is caught by realpath
  // comparison and rejected with `"Symlink resolves outside base directory"`.
  let workingDir;
  if (dir) {
    const vaultRoot = requireVaultRoot();
    const validation = validatePath(dir, {
      mustExist: true,
      ...(vaultRoot ? { baseDir: vaultRoot } : {}),
    });
    if (!validation.valid) {
      throw new Error(`Invalid working directory: ${validation.error}. Path: ${dir}`);
    }
    workingDir = validation.path;
  } else {
    workingDir = process.cwd();
  }

  // ── Ensure tool config dir ──
  ensureToolConfig(tool);

  // ── Resume strategy (multi-turn) ──────────────────────────────────────
  // When sessionId is provided, select a resume strategy:
  //   - native: pass --resume <id> to CLI (CLI handles context)
  //   - prompt-concat: load prior turns, prepend as context in the prompt
  //   - hybrid: try native first, fall back to prompt-concat
  let effectivePrompt = prompt;
  let resumeSessionId = sessionId;  // native session ID to pass to CLI
  let resumeStrategy = null;

  if (sessionId) {
    const priorExecution = getExecution(sessionId);
    if (priorExecution) {
      try {
        resumeStrategy = selectResumeStrategy(priorExecution);
        debugLog('RESUME', `Strategy selected: ${resumeStrategy.strategy}`, {
          sessionId: resumeStrategy.sessionId,
          hasContextPrefix: !!resumeStrategy.contextPrefix,
        });

        if (resumeStrategy.strategy === 'native' && resumeStrategy.sessionId) {
          // Native resume: pass the native session ID to buildCommand
          resumeSessionId = resumeStrategy.sessionId;
        } else if (resumeStrategy.strategy === 'prompt-concat' ||
                   (resumeStrategy.strategy === 'hybrid' && resumeStrategy.contextPrefix)) {
          // Prompt-concat: try loading the full conversation for multi-turn prompt
          const conversation = loadConversation(sessionId);
          if (conversation && conversation.turns.length > 0) {
            effectivePrompt = buildMultiTurnPrompt(conversation, prompt);
            debugLog('RESUME', `Built multi-turn prompt from ${conversation.turns.length} prior turns`);
          } else if (resumeStrategy.contextPrefix) {
            // Fallback: use the context prefix from resume-strategy (parsed from session file)
            effectivePrompt = resumeStrategy.contextPrefix + '\n\n' + prompt;
            debugLog('RESUME', 'Used context prefix from resume strategy');
          }
          // Don't pass native resume flag — we're handling context ourselves
          resumeSessionId = undefined;
        }
      } catch (err) {
        debugLog('RESUME', `Resume strategy failed, proceeding without resume: ${err.message}`);
        // Continue without resume — better than failing entirely
      }
    } else {
      debugLog('RESUME', `No prior execution found for sessionId: ${sessionId}`);
      resumeSessionId = undefined;  // Can't resume what doesn't exist
    }
  }

  // ── Resolve model ──
  const effectiveModel = model || getPrimaryModel(tool);

  // ── Build command ──
  const { command, args, useStdin, outputFormat } = buildCommand({
    tool,
    prompt: effectivePrompt,
    mode,
    model: effectiveModel,
    dir,
    include,
    resume: resumeSessionId,
  });

  // ── Create output parser ──
  const parser = createOutputParser(outputFormat, tool);
  const allOutputUnits = [];

  const startTime = Date.now();

  debugLog('EXEC', `Starting CLI execution`, {
    tool, mode, workingDir, executionId,
    promptLength: prompt.length,
    model: effectiveModel || '(default)',
  });

  // ── Spawn child process ──
  // Register session AFTER spawn succeeds to prevent slot leak on spawn failure.
  let child;
  try {
    const isWindows = process.platform === 'win32';
    // Use the resolved absolute path to avoid PATH priority mismatches
    const commandToSpawn = isWindows ? escapeWindowsArg(resolvedCommand) : resolvedCommand;
    const argsToSpawn = isWindows ? args.map(escapeWindowsArg) : args;

    const spawnEnv = buildSpawnEnv();

    // NOTE: Do NOT override CLAUDE_CONFIG_DIR for Claude CLI.
    // Claude CLI stores OAuth credentials (Claude Max subscription) in macOS
    // Keychain scoped by CLAUDE_CONFIG_DIR. Overriding it breaks auth.
    // buildSpawnEnv() already strips the Orion-internal CLAUDE_CONFIG_DIR,
    // so Claude CLI falls back to ~/.claude/ where the user's creds live.

    // ── F-002 sandbox branch ──────────────────────────────────────────
    // On macOS/Linux where sandbox-runtime is available, route the spawn
    // through `/bin/sh -c <wrapped>` so external CLIs (gemini/qwen/codex/
    // claude/opencode) run inside sandbox-exec (macOS) or bubblewrap (Linux).
    //
    // MODE-AWARE POLICY (IMPL-003):
    //   - mode='analysis' (default): userOverride.allowWrite = []
    //       → defaults still grant vault + /tmp + /private/tmp (mergePolicies
    //         is additive); the denyWrite floor still hard-blocks secrets.
    //         Caller intent: read-only investigation, no caller-scoped writes.
    //   - mode='write': userOverride.allowWrite = [workingDir]
    //       → adds the spawn's cwd to the allow-list so write-mode CLIs can
    //         persist outputs into the caller's working directory. The
    //         denyWrite floor still wins for .env/*.pem/.aws/credentials/…
    //   - Any other mode value is treated as analysis (safest default).
    //
    // F-001 IMPL-004 established the denyWrite floor invariant (31 patterns,
    // see docs/architecture/sdk-sandbox-and-permissions.md and
    // policy-loader.mjs:82-124). mode='write' CANNOT remove .env / *.pem /
    // **/.aws/credentials / **/orion.db / OAuth tokens — `mergePolicies`
    // concatenates and dedups denyWrite (no subtract op exists), so the
    // floor wins regardless of userOverride. Drift-impossible: the floor
    // lives in ONE place (policy-loader.mjs::BUILTIN_DEFAULTS).
    //
    // Per-call `customConfig` is forwarded through `wrapCommand` (IMPL-001
    // extension) so we do NOT reset the sandbox-runtime singleton if a Pi
    // session already initialised it with a different policy.
    const useSandbox = !isWindows && isSandboxAvailable();

    if (useSandbox) {
      // Mode → userOverride.allowWrite mapping. Unknown modes fall through
      // to analysis (empty allowWrite) for fail-closed safety.
      const allowWriteForMode = mode === 'write' ? [workingDir] : [];

      const policy = buildPolicy({
        fileRoot: workingDir,
        userOverride: {
          filesystem: { allowWrite: allowWriteForMode },
        },
        log,
      });
      log(
        `[ccw-cli-sandbox] mode=${mode} fileRoot=${workingDir} ` +
        `allowWriteScope=${allowWriteForMode.length === 0
          ? '(none — denies caller-scoped writes; defaults floor still applies)'
          : workingDir}`
      );
      const runtimeConfig = toSandboxRuntimeConfig(policy);

      // Lazy-init the sandbox-runtime singleton if no prior caller (e.g. a
      // Pi session in the same sidecar process) has done so. `initSandbox`
      // is idempotent — same-hash calls are no-ops. We init with the same
      // baseline config so the singleton's init-time policy matches the
      // per-call `customConfig` we forward below (avoids a spurious reset
      // when this is the first sandbox user in the process).
      await initSandbox({ config: runtimeConfig, log });

      // Convert argv → POSIX shell command via single-quote escape.
      const shellCmd = [commandToSpawn, ...argsToSpawn]
        .map(quoteArg)
        .join(' ');

      const wrapped = await wrapCommand(shellCmd, { customConfig: runtimeConfig });

      // Spawn via /bin/sh -c <wrapped>. `shell: false` because we control
      // the shell explicitly — Node must not double-wrap.
      child = spawn('/bin/sh', ['-c', wrapped], {
        cwd: workingDir,
        shell: false,
        stdio: [useStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        env: spawnEnv,
      });
    } else {
      // ── Sandbox-unavailable fallback (IMPL-004) ─────────────────────
      // The OS sandbox is unavailable on this host: Windows (no sandbox-exec
      // and no bwrap), or macOS/Linux with a missing dependency (e.g.
      // ripgrep not on PATH for sandbox-runtime). Three sub-rules apply:
      //
      //   1. canUseTool === undefined  → throw (R3 cron-mode auto-deny).
      //      Cron jobs, autopilot dispatch, and any caller that did not
      //      opt into the prompt path MUST NOT silently run unsandboxed.
      //   2. canUseTool denies          → throw before spawn.
      //   3. canUseTool grants          → spawn unsandboxed (existing path).
      //
      // The user-facing prompt names the CLI, the mode, the cwd, and the
      // reason the sandbox is unavailable so they can make an informed
      // decision. The synthetic tool name `ccw-cli-spawn` lets a future UI
      // distinguish CCW CLI prompts from MCP tool prompts (parity with
      // Pi sandbox's `pi-sandbox-bash` naming convention).
      //
      // Cross-platform: this is the ONLY path on Windows. On macOS/Linux
      // it fires only when sandbox-runtime reports unavailable (rare).
      const reason = getSandboxUnavailableReason() ?? `platform ${process.platform} not supported`;

      if (typeof canUseTool !== 'function') {
        // R3: cron-mode / no-user-available → fail closed.
        throw new Error(
          `[ccw-cli-sandbox] Sandbox unavailable (${reason}) and no canUseTool ` +
          `available (cron-mode?) — refusing to spawn unsandboxed CLI '${tool}' ` +
          `in '${mode}' mode at '${workingDir}'.`
        );
      }

      log(
        `[ccw-cli-sandbox] Sandbox unavailable (${reason}); ` +
        `prompting user before unsandboxed spawn of '${tool}' (mode=${mode}, cwd=${workingDir})`
      );

      const decision = await canUseTool('ccw-cli-spawn', {
        tool,
        mode,
        workingDir,
        command: resolvedCommand,
        args,
        reason:
          `OS sandbox unavailable: ${reason}. ` +
          `Running '${tool}' unsandboxed in '${mode}' mode at '${workingDir}'. ` +
          `Files outside this directory may be modified.`,
      });

      if (decision?.behavior !== 'allow') {
        throw new Error(
          `[ccw-cli-sandbox] User denied unsandboxed spawn of '${tool}' ` +
          `(mode=${mode}, cwd=${workingDir}, reason="${reason}").`
        );
      }

      log(
        `[ccw-cli-sandbox] User granted unsandboxed spawn of '${tool}' (mode=${mode})`
      );

      // User explicitly allowed — fall through to the existing unsandboxed spawn.
      child = spawn(commandToSpawn, argsToSpawn, {
        cwd: workingDir,
        shell: isWindows,
        stdio: [useStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        env: spawnEnv,
      });
    }

    // Register AFTER spawn succeeds — prevents session slot leak
    tracker.register(executionId, { tool, pid: child.pid });
  } catch (err) {
    throw new Error(`Failed to spawn '${tool}': ${err.message}`);
  }

  return new Promise((resolve, reject) => {
    // Track process for cleanup
    trackProcess(requestId, child);

    // ── Execution timeout ──
    const EXEC_TIMEOUT_MS = params.timeoutMs || 10 * 60 * 1000; // 10 min default
    const timeoutHandle = setTimeout(() => {
      debugLog('EXEC', `Execution timeout (${EXEC_TIMEOUT_MS}ms)`, { executionId });
      gracefulKill(child);
    }, EXEC_TIMEOUT_MS);

    debugLog('SPAWN', `Process spawned`, { pid: child.pid, command, args });

    // Write prompt to stdin if needed (Gemini uses stdin)
    // Use effectivePrompt (may include multi-turn context from resume)
    if (useStdin && child.stdin) {
      child.stdin.write(effectivePrompt);
      child.stdin.end();
    }

    let stdout = '';
    let stderr = '';

    // ── Handle stdout ──
    child.stdout.on('data', (data) => {
      const text = data.toString();
      stdout += text;

      const units = parser.parse(data, 'stdout');
      allOutputUnits.push(...units);

      // Emit each unit through throttled IPC
      for (const unit of units) {
        throttledEmit(emit, requestId, tool, unit);
      }

      tracker.touch(executionId);
    });

    // ── Handle stderr ──
    child.stderr.on('data', (data) => {
      const text = data.toString();
      stderr += text;

      const units = parser.parse(data, 'stderr');
      allOutputUnits.push(...units);

      for (const unit of units) {
        throttledEmit(emit, requestId, tool, unit);
      }
    });

    // ── Handle completion ──
    child.on('close', (code) => {
      clearTimeout(timeoutHandle);
      // Untrack process
      untrackProcess(requestId, child);
      tracker.unregister(executionId);

      // Flush remaining buffer
      const remainingUnits = parser.flush();
      allOutputUnits.push(...remainingUnits);

      // Flush final emit (T3 — unconditional final emit)
      const lastUnit = remainingUnits.length > 0
        ? remainingUnits[remainingUnits.length - 1]
        : null;
      flushEmit(emit, requestId, tool, lastUnit);

      const endTime = Date.now();
      const duration = endTime - startTime;

      debugLog('CLOSE', `Process closed`, {
        exitCode: code, duration: `${duration}ms`,
        stdoutLength: stdout.length, stderrLength: stderr.length,
        outputUnitsCount: allOutputUnits.length,
      });

      // Determine status — prioritize parsed output over exit code.
      // Codex sends output to stderr (not stdout), so check allOutputUnits too.
      let status = 'success';
      if (code !== 0) {
        const hasValidOutput = stdout.trim().length > 0 ||
          allOutputUnits.some(u => u.type === 'agent_message' || u.type === 'thought');
        const hasFatalError = stderr.includes('FATAL') ||
          stderr.includes('Authentication failed') ||
          stderr.includes('API key') ||
          stderr.includes('rate limit exceeded');

        if (hasValidOutput && !hasFatalError) {
          status = 'success';
        } else {
          status = 'error';
        }
      }

      // Compute filtered outputs
      const parsedOutput = flattenOutputUnits(allOutputUnits, {
        excludeTypes: ['stderr', 'progress', 'metadata', 'system', 'tool_call', 'thought', 'code', 'file_diff', 'streaming_content'],
        stripCommandJsonBlocks: true,
      });

      const agentOutput = flattenOutputUnits(allOutputUnits, {
        includeTypes: ['agent_message'],
        stripCommandJsonBlocks: true,
      });

      // Extract native session ID from parsed output (Claude emits in 'system' event)
      const sessionUnit = allOutputUnits.find(
        u => u.type === 'metadata' && u.meta?.sessionId
      );
      const nativeSessionId = sessionUnit?.meta?.sessionId || null;

      // Build execution record
      const record = {
        id: executionId,
        timestamp: new Date(startTime).toISOString(),
        tool,
        model: effectiveModel || '',
        mode,
        prompt,
        status,
        exitCode: code,
        durationMs: duration,
        output: {
          stdout: stdout.substring(0, 10240),
          stderr: stderr.substring(0, 2048),
          truncated: stdout.length > 10240 || stderr.length > 2048,
        },
        nativeSessionId,
        dir: workingDir,
      };

      // Persist execution
      saveExecution(record);

      // Track conversation turn for multi-turn resume
      try {
        const conversationId = sessionId || executionId;
        appendTurn(conversationId, {
          turn: 0,  // appendTurn auto-numbers based on array length
          prompt: effectivePrompt,
          output: {
            stdout: stdout.substring(0, 10240),
            structured: allOutputUnits,
          },
          timestamp: record.timestamp,
          status,
          duration_ms: duration,
        });
      } catch (convErr) {
        debugLog('CONVERSATION', `Failed to save conversation turn: ${convErr.message}`);
      }

      log(`[ccw-cli] ${tool} execution ${executionId}: ${status} (${duration}ms, exit=${code})`);

      resolve({
        success: status === 'success',
        executionId,
        tool,
        model: effectiveModel || '',
        mode,
        status,
        exitCode: code,
        durationMs: duration,
        parsedOutput: parsedOutput || '',
        agentOutput: agentOutput || '',
        stdout: stdout.substring(0, 10240),
        stderr: stderr.substring(0, 2048),
        outputUnitsCount: allOutputUnits.length,
      });
    });

    // ── Handle spawn error ──
    child.on('error', (error) => {
      clearTimeout(timeoutHandle);
      untrackProcess(requestId, child);
      tracker.unregister(executionId);
      // Clean up both throttle maps to prevent leaks
      lastEmitByQuery.delete(requestId);
      pendingUnitByQuery.delete(requestId);
      reject(new Error(`Failed to spawn '${tool}': ${error.message}`));
    });
  });
}

/**
 * Get status of all CLI tools (availability + enabled).
 * @returns {Promise<object>} Status map
 */
export async function getCliStatus() {
  const results = {};

  for (const tool of SUPPORTED_TOOLS) {
    const availability = await checkToolAvailability(tool);
    results[tool] = {
      available: availability.available,
      path: availability.path,
      enabled: isToolEnabled(tool),
      supported: true,
    };
  }

  // Add session tracker status
  const tracker = getSessionTracker();
  results._sessions = tracker.getStatus();

  return results;
}
