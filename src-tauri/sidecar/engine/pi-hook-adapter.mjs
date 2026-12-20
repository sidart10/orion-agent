/**
 * Pi Hook Adapter - Extension factory that bridges Orion's shell hooks to Pi SDK
 *
 * Orion's hooks in sidecar/hooks/ use the Claude SDK's shell hook protocol:
 * receive JSON on stdin, emit JSON on stdout. This module exports an
 * ExtensionFactory function that registers Pi SDK Extension event handlers
 * for each hook type, spawning the hook scripts as child processes.
 *
 * The factory is passed to DefaultResourceLoader via `extensionFactories`
 * and persists across reused sessions — hooks fire every turn automatically
 * without per-turn re-registration.
 *
 * @module engine/pi-hook-adapter
 */

import { spawn } from 'child_process';
import { join, resolve } from 'path';
import { existsSync, readFileSync } from 'fs';
import { buildSafeChildEnv } from '../permissions/run-policy-context.mjs';

// ─── Hook Configuration ─────────────────────────────────────────────────────

/**
 * Load hooks config from prompts/settings.json.
 * Returns the hooks section keyed by Claude SDK hook type.
 *
 * Path resolution (in priority order):
 *   1. Caller-supplied `settingsPath` (tests/overrides)
 *   2. `process.env.CLAUDE_PROJECT_DIR` + 'prompts/settings.json' (set by Rust
 *      sidecar manager — points to project root in dev, Resources/ in prod)
 *   3. Relative climb fallback (3 levels from engine/ → project root in dev)
 *
 * The previous 2-level relative climb only happened to resolve correctly in
 * the production bundle layout; in `npm run tauri:dev` it landed at
 * `src-tauri/prompts/settings.json` which does not exist, so loadHooksConfig()
 * returned {} and every Pi extension event handler silently early-returned
 * because `config.UserPromptSubmit` (etc.) was undefined.
 *
 * @param {string} [settingsPath] - Override path (for testing)
 * @param {object} [opts]
 * @param {function} [opts.log] - Logger for empty-config warnings
 * @returns {object} Hooks config keyed by hook type
 */
export function loadHooksConfig(settingsPath, opts = {}) {
  const { log } = opts;
  let configPath = settingsPath;
  if (!configPath) {
    const projectRoot =
      process.env.CLAUDE_PROJECT_DIR ||
      join(import.meta.dirname, '..', '..', '..');
    configPath = join(projectRoot, 'prompts', 'settings.json');
  }
  try {
    if (!existsSync(configPath)) {
      log?.(`[pi-hook-adapter] WARNING: settings.json not found at ${configPath} — Pi hooks will not fire`);
      return {};
    }
    const raw = readFileSync(configPath, 'utf-8');
    const parsed = JSON.parse(raw);
    const hooks = parsed.hooks || {};
    if (Object.keys(hooks).length === 0) {
      log?.(`[pi-hook-adapter] WARNING: settings.json has no 'hooks' section at ${configPath} — Pi hooks will not fire`);
    }
    return hooks;
  } catch (err) {
    log?.(`[pi-hook-adapter] WARNING: failed to read settings.json at ${configPath}: ${err?.message || err}`);
    return {};
  }
}

/**
 * Resolve the $ORION_SIDECAR_DIR variable in hook commands.
 *
 * Prefers `process.env.ORION_SIDECAR_DIR` (set by Rust sidecar manager via
 * `config.rs:480`, layout-aware) and falls back to a 1-level relative climb
 * from this module (engine/ → sidecar/). The relative climb happens to work
 * in BOTH dev (src-tauri/sidecar/) and prod bundle (Resources/sidecar/) since
 * `tauri.conf.json:66` maps `sidecar/` to bundle root, but using the env var
 * keeps us consistent with `loadHooksConfig()` and survives any future bundle
 * restructuring.
 *
 * @param {string} command - Hook command with potential env var
 * @returns {string} Resolved command
 */
function resolveCommand(command) {
  const sidecarDir =
    process.env.ORION_SIDECAR_DIR || join(import.meta.dirname, '..');
  return command.replace(/\$ORION_SIDECAR_DIR/g, sidecarDir);
}

/**
 * Parse a matcher string from settings.json into an array of lowercase tool names.
 * Matcher format: "Write|Edit" or "Bash|Glob|Grep"
 *
 * @param {string|undefined} matcher - Pipe-separated tool names
 * @returns {string[]|null} Lowercase tool names, or null if no matcher
 */
function parseMatcher(matcher) {
  if (!matcher || typeof matcher !== 'string') return null;
  return matcher.split('|').map(s => s.trim().toLowerCase());
}

/**
 * Check if a tool name matches a set of candidates (case-insensitive).
 *
 * Claude SDK emits TitleCase ('Write', 'Edit', 'Bash', 'Glob', 'Grep',
 * 'TodoWrite'); Pi SDK emits lowercase ('write', 'edit', 'bash', 'grep',
 * 'find', 'ls'). Normalize to lowercase for comparison.
 *
 * @param {string} toolName - Tool name from event
 * @param {string[]} candidates - Lowercase tool names to match
 * @returns {boolean}
 */
function matchesToolName(toolName, candidates) {
  if (typeof toolName !== 'string' || toolName.length === 0) return false;
  return candidates.includes(toolName.toLowerCase());
}

// ─── Script Runner ──────────────────────────────────────────────────────────

/**
 * Spawn a hook script as a child process with JSON stdin/stdout.
 *
 * @param {string} scriptPath - Absolute path to the hook script
 * @param {object} input - JSON payload to write to stdin
 * @param {object} opts - { timeout, log }
 * @returns {Promise<object|null>} Parsed JSON from stdout, or null
 */
function spawnHookScript(scriptPath, input, { timeout, log }) {
  return new Promise((resolve, reject) => {
    // Hook scripts must never inherit the ambient environment — it carries
    // provider keys, auth tokens, and connector secrets a hook has no claim to.
    // process.execPath (not 'node'): the floor env's PATH is a fixed system
    // allowlist, so binary lookup must not depend on it — hook children run
    // the same interpreter as the sidecar (bundled node in shipped builds).
    const child = spawn(process.execPath, [scriptPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout,
      env: buildSafeChildEnv('pi-hook'),
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (data) => { stdout += data; });
    child.stderr.on('data', (data) => { stderr += data; });

    child.on('close', (code) => {
      if (stderr) {
        log?.(`[pi-hook-adapter] ${scriptPath}: ${stderr.trim()}`);
      }

      if (code !== 0) {
        reject(new Error(`Hook exited with code ${code}`));
        return;
      }

      if (!stdout.trim()) {
        resolve(null);
        return;
      }

      try {
        resolve(JSON.parse(stdout));
      } catch {
        log?.(`[pi-hook-adapter] ${scriptPath}: Invalid JSON output`);
        resolve(null);
      }
    });

    child.on('error', (err) => {
      reject(err);
    });

    child.stdin.write(JSON.stringify(input));
    child.stdin.end();
  });
}

/**
 * Run a single hook script with the given input.
 * Catches errors so one failing hook doesn't block others.
 *
 * @param {string} command - Resolved command (e.g., 'node /path/to/hook.mjs')
 * @param {object} input - JSON payload for stdin
 * @param {number} timeout - Timeout in ms
 * @param {function} [log] - Logger
 * @returns {Promise<object|null>} Parsed JSON from stdout, or null
 */
// Spec 6 (C1 — brief M21): the three evaluator commands are RECOGNIZED and
// dispatched to the in-parent TrustedEvaluatorService instead of spawning a
// subprocess. The service binds runPiCompletion (all profiles 'none' —
// recursion-safe) with a sidecar-minted utility policy; Contract 3 holds
// (no policy, no credential ever rides a hook child / stdin).
const EVALUATOR_SCRIPT_METHODS = new Map([
  ['capture-evaluator-hook.mjs', 'evaluateCapture'],
  ['failure-evaluator-hook.mjs', 'evaluateFailure'],
  ['signal-detector-hook.mjs', 'detectSignals'],
]);

function matchEvaluatorMethod(scriptPath) {
  const raw = String(scriptPath || '');
  const base = raw.split(/[\\/]/).pop();
  const method = EVALUATOR_SCRIPT_METHODS.get(base);
  if (!method) return null;
  // SPEC6-GATE-3: anchor the match to the sidecar hooks directory (the same
  // $ORION_SIDECAR_DIR resolution resolveCommand applies). A vault/plugin
  // hook whose command merely ENDS in an evaluator basename is a FOREIGN
  // script — it must run through the ordinary subprocess path, never be
  // silently redirected to the TrustedEvaluatorService.
  const sidecarDir =
    process.env.ORION_SIDECAR_DIR || join(import.meta.dirname, '..');
  const canonical = resolve(join(sidecarDir, 'hooks', base));
  if (resolve(raw) !== canonical) return null;
  return method;
}

async function runHookScript(command, input, timeout, log) {
  // Extract script path from command: "node /path/to/script.mjs" → "/path/to/script.mjs"
  // Commands from settings.json always start with 'node "..path.."' or 'node ..path..'
  const match = command.match(/^node\s+"?([^"]+)"?\s*$/);
  if (!match) {
    log?.(`[pi-hook-adapter] Cannot parse command: ${command}`);
    return null;
  }
  const scriptPath = match[1];

  const evaluatorMethod = matchEvaluatorMethod(scriptPath);
  if (evaluatorMethod) {
    try {
      const { getTrustedEvaluatorService } = await import(
        '../hooks/trusted-evaluator-service.mjs'
      );
      const result = await getTrustedEvaluatorService({ log })[evaluatorMethod](input);
      return result ?? null;
    } catch (err) {
      log?.(`[pi-hook-adapter] evaluator dispatch failed (fail open): ${err?.message}`);
      return null;
    }
  }

  if (!existsSync(scriptPath)) {
    log?.(`[pi-hook-adapter] Script not found: ${scriptPath}`);
    return null;
  }

  try {
    return await spawnHookScript(scriptPath, input, { timeout: timeout * 1000, log });
  } catch (err) {
    log?.(`[pi-hook-adapter] ${scriptPath} failed: ${err?.message}`);
    return null;
  }
}

/**
 * Run all hooks in a hook group sequentially.
 * Returns accumulated results for processing.
 *
 * @param {Array<{type: string, command: string, timeout: number}>} hooks - Hook entries
 * @param {object} input - JSON payload for each hook
 * @param {function} [log] - Logger
 * @returns {Promise<Array<object>>} Non-null results
 */
async function runHookGroup(hooks, input, log) {
  const results = [];
  for (const hook of hooks) {
    if (hook.type !== 'command') continue;
    const resolved = resolveCommand(hook.command);
    const result = await runHookScript(resolved, input, hook.timeout || 10, log);
    if (result) results.push(result);
  }
  return results;
}

export function hookDenyReason(result) {
  const output = result?.hookSpecificOutput || {};
  const decision = result?.permissionDecision || output.permissionDecision;
  if (decision !== 'deny') return null;
  return result?.message
    || result?.reason
    || output.permissionDecisionReason
    || output.reason
    || 'Denied by hook';
}

// ─── Context Pruning ────────────────────────────────────────────────────────

/**
 * Prune old tool results from the context message array.
 * Replaces tool_result content blocks older than `keepTurns` turns
 * with a truncation marker. This prevents context bloat on long sessions.
 *
 * Implements a simplified version of OpenClaw's contextPruningExtension.
 *
 * @param {Array} messages - Pi session message array
 * @param {number} [keepTurns=5] - Number of recent turns to preserve
 * @returns {Array} Pruned messages (new array, originals not mutated)
 */
export function pruneOldToolResults(messages, keepTurns = 5) {
  if (!Array.isArray(messages) || messages.length === 0) return messages;

  // Count user messages backwards to find the turn boundary
  let userMsgCount = 0;
  let cutoffIndex = messages.length;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === 'user') {
      userMsgCount++;
      if (userMsgCount > keepTurns) {
        cutoffIndex = i;
        break;
      }
    }
  }

  // Nothing to prune if all messages are within the keep window
  if (cutoffIndex <= 0) return messages;

  let modified = false;
  const pruned = messages.map((msg, idx) => {
    // Only prune messages before the cutoff
    if (idx >= cutoffIndex) return msg;

    // Only prune tool result messages
    if (msg?.role !== 'tool') return msg;

    const content = msg.content;
    if (typeof content === 'string' && content.length > 200) {
      modified = true;
      return { ...msg, content: `[result truncated - ${content.length} chars]` };
    }
    if (Array.isArray(content)) {
      let anyTruncated = false;
      const prunedContent = content.map(block => {
        if (block?.type === 'text' && typeof block.text === 'string' && block.text.length > 200) {
          anyTruncated = true;
          return { ...block, text: `[result truncated - ${block.text.length} chars]` };
        }
        if (block?.type === 'tool_result' && typeof block.content === 'string' && block.content.length > 200) {
          anyTruncated = true;
          return { ...block, content: `[result truncated - ${block.content.length} chars]` };
        }
        return block;
      });
      if (anyTruncated) {
        modified = true;
        return { ...msg, content: prunedContent };
      }
    }
    return msg;
  });

  return modified ? pruned : messages;
}

// ─── Extension Factory ──────────────────────────────────────────────────────

/**
 * Create a Pi SDK ExtensionFactory that bridges all Orion hooks.
 *
 * This is the main export. Returns a factory function that receives the
 * Pi Extension API and registers event handlers for all 7 Claude hook types
 * plus context pruning.
 *
 * Hook Type Mapping:
 *   UserPromptSubmit  -> before_agent_start
 *   PreToolUse        -> tool_call
 *   PostToolUse       -> tool_result
 *   PostToolUseFailure-> tool_result (isError=true)
 *   Stop              -> agent_end
 *   SessionStart      -> session_start (via agent_start)
 *   SessionEnd        -> session_shutdown
 *   (Pi-only)         -> context (pruning)
 *
 * @param {object} [hooksConfig] - Hooks config from loadHooksConfig()
 * @param {object} [opts]
 * @param {function} [opts.log] - Logger
 * @param {string} [opts.conversationId] - Conversation ID for hook payloads
 * @param {string} [opts.requestId] - Request ID for hook payloads
 * @param {number} [opts.contextPruneKeepTurns=5] - Turns to keep for context pruning
 * @returns {function} ExtensionFactory for DefaultResourceLoader
 */
export function createOrionHookExtension(hooksConfig, opts = {}) {
  const { log, conversationId, requestId, contextPruneKeepTurns = 5 } = opts;
  const config = hooksConfig || {};

  // Track whether session_start has been fired (only fire once per extension lifetime)
  let sessionStarted = false;

  /**
   * The ExtensionFactory function. Called by Pi SDK with the Extension API.
   * Registers event handlers that persist for the lifetime of the session.
   *
   * @param {object} pi - Pi Extension API (has .on(), .sendMessage(), etc.)
   */
  return function orionHookExtension(pi) {
    // ── SessionStart -> session_start (via first before_agent_start) ──────
    // Pi SDK doesn't have a dedicated session_start extension event that fires
    // with full context. We use the first before_agent_start as our trigger.
    // This matches the lifecycle: session_start fires once at creation time.

    // ── UserPromptSubmit -> before_agent_start ───────────────────────────
    // Fires before each LLM call with the user prompt and system prompt.
    // Hook scripts can inject additional context (PARA, automation intent).
    pi.on('before_agent_start', async (event) => {
      // Fire session:start hooks on first invocation only
      if (!sessionStarted && config.SessionStart) {
        sessionStarted = true;
        const sessionInput = {
          hook_event_name: 'SessionStart',
          session_id: conversationId || '',
          prompt: event.prompt || '',
        };
        for (const group of config.SessionStart) {
          if (group.hooks) {
            await runHookGroup(group.hooks, sessionInput, log);
          }
        }
        log?.('[pi-hook-adapter] SessionStart hooks fired');
      }

      // Fire UserPromptSubmit hooks
      if (!config.UserPromptSubmit) return undefined;

      const input = {
        hook_event_name: 'UserPromptSubmit',
        prompt: event.prompt || '',
        session_id: conversationId || '',
      };

      let additionalContext = '';
      for (const group of config.UserPromptSubmit) {
        if (!group.hooks) continue;
        const results = await runHookGroup(group.hooks, input, log);
        for (const result of results) {
          if (result.hookSpecificOutput?.additionalContext) {
            additionalContext += (additionalContext ? '\n' : '') + result.hookSpecificOutput.additionalContext;
          }
        }
      }

      if (additionalContext) {
        log?.(`[pi-hook-adapter] UserPromptSubmit injecting ${additionalContext.length} chars of context`);
        // Return a custom message that Pi SDK appends to the context.
        // Also modify the system prompt to include hook context (matches
        // the old behavior where hook output was appended to systemPromptOverride).
        const newSystemPrompt = event.systemPrompt
          ? event.systemPrompt + '\n\n' + additionalContext
          : additionalContext;
        return { systemPrompt: newSystemPrompt };
      }

      return undefined;
    });

    // ── PreToolUse -> tool_call ─────────────────────────────────────────
    // Fires before each tool execution. Hooks can block the tool call.
    // Matcher patterns from settings.json filter by tool name.
    pi.on('tool_call', async (event) => {
      const toolName = event.toolName || '';
      const input = {
        hook_event_name: 'PreToolUse',
        tool_name: toolName,
        tool_input: event.input || {},
        session_id: conversationId || '',
      };

      if (process.env.ORION_VAULT_INDEX_QUEUE_HOOKS === '1') {
        const lowerTool = String(toolName).toLowerCase();
        if (lowerTool === 'write' || lowerTool === 'edit') {
          try {
            const { createVaultIndexPreToolUseGuard } = await import('../vault-index/write-guard.mjs');
            const guard = createVaultIndexPreToolUseGuard({ log });
            for (const fn of guard.hooks || []) {
              const result = await fn(input);
              const reason = hookDenyReason(result);
              if (reason) {
                log?.(`[pi-hook-adapter] PreToolUse denied: tool=${toolName}, reason=${reason}`);
                return { block: true, reason };
              }
            }
          } catch (err) {
            log?.(`[pi-hook-adapter] vault-index pre-write guard failed: ${err?.message || err}`);
          }
        }
      }

      if (!config.PreToolUse) return undefined;

      for (const group of config.PreToolUse) {
        // Check matcher: only fire hooks for matching tools
        const candidates = parseMatcher(group.matcher);
        if (candidates && !matchesToolName(toolName, candidates)) continue;

        if (!group.hooks) continue;
        const results = await runHookGroup(group.hooks, input, log);
        for (const result of results) {
          const reason = hookDenyReason(result);
          if (reason) {
            log?.(`[pi-hook-adapter] PreToolUse denied: tool=${toolName}, reason=${reason}`);
            return { block: true, reason };
          }
        }
      }

      return undefined;
    });

    // ── PostToolUse + PostToolUseFailure -> tool_result ─────────────────
    // Fires after each tool execution. Can modify result content/details.
    // PostToolUseFailure fires for error results only.
    pi.on('tool_result', async (event) => {
      const toolName = event.toolName || '';
      const isError = event.isError || false;
      const vaultIndexInput = {
        hook_event_name: 'PostToolUse',
        tool_name: toolName,
        tool_input: event.input || {},
        tool_output: typeof event.content === 'string' ? event.content : JSON.stringify(event.content || ''),
        session_id: conversationId || '',
        is_error: isError,
      };

      if (process.env.ORION_VAULT_INDEX_QUEUE_HOOKS === '1') {
        const lowerTool = String(toolName).toLowerCase();
        if (lowerTool === 'write' || lowerTool === 'edit') {
          try {
            const { createVaultIndexPostToolUseHook } = await import('../vault-index/hook-enqueue.mjs');
            const hook = createVaultIndexPostToolUseHook({ log });
            for (const fn of hook.hooks || []) {
              await fn(vaultIndexInput);
            }
          } catch (err) {
            log?.(`[pi-hook-adapter] vault-index enqueue failed: ${err?.message || err}`);
          }
        }
      }

      // Fire PostToolUseFailure hooks for error results
      if (isError && config.PostToolUseFailure) {
        const errorInput = {
          hook_event_name: 'PostToolUseFailure',
          tool_name: toolName,
          tool_input: event.input || {},
          tool_error: event.content || '',
          session_id: conversationId || '',
        };
        for (const group of config.PostToolUseFailure) {
          if (group.hooks) {
            await runHookGroup(group.hooks, errorInput, log);
          }
        }
      }

      // Fire PostToolUse hooks (for both success and error — matches Claude SDK behavior)
      if (!config.PostToolUse) return undefined;

      const input = vaultIndexInput;

      let modified = false;
      let newContent = event.content;

      for (const group of config.PostToolUse) {
        const candidates = parseMatcher(group.matcher);
        if (candidates && !matchesToolName(toolName, candidates)) continue;

        if (!group.hooks) continue;
        const results = await runHookGroup(group.hooks, input, log);
        for (const result of results) {
          // Hook can inject additional context into the tool result. It must
          // land in `content`: provider serializers build the tool_result the
          // model sees from `content` only — `details` never reaches it (#673).
          if (result.hookSpecificOutput?.additionalContext) {
            const feedback = '[Hook feedback: ' + result.hookSpecificOutput.additionalContext + ']';
            if (typeof newContent === 'string') {
              newContent = newContent + '\n\n' + feedback;
            } else if (Array.isArray(newContent)) {
              // Pi's shape: (TextContent | ImageContent)[]. Copy, don't mutate.
              newContent = [...newContent, { type: 'text', text: feedback }];
            } else {
              newContent = [{ type: 'text', text: feedback }];
            }
            modified = true;
          }
        }
      }

      if (modified) {
        log?.(`[pi-hook-adapter] PostToolUse modified result for tool=${toolName}`);
        return { content: newContent, details: event.details, isError };
      }

      return undefined;
    });

    // ── Stop -> agent_end ──────────────────────────────────────────────
    // Fires when the agent completes a full turn (end-of-turn).
    // Non-blocking — results are not used to modify behavior.
    pi.on('agent_end', async (event) => {
      if (!config.Stop) return;

      const input = {
        hook_event_name: 'Stop',
        session_id: conversationId || '',
      };
      for (const group of config.Stop) {
        if (group.hooks) {
          // Non-blocking — fire and forget, but still sequential within group
          await runHookGroup(group.hooks, input, log).catch(err =>
            log?.(`[pi-hook-adapter] Stop hook error: ${err?.message}`)
          );
        }
      }
    });

    // ── SessionEnd -> session_shutdown ──────────────────────────────────
    // Fires when the session is being disposed.
    pi.on('session_shutdown', async () => {
      if (!config.SessionEnd) return;

      const input = {
        hook_event_name: 'SessionEnd',
        session_id: conversationId || '',
      };
      for (const group of config.SessionEnd) {
        if (group.hooks) {
          await runHookGroup(group.hooks, input, log).catch(err =>
            log?.(`[pi-hook-adapter] SessionEnd hook error: ${err?.message}`)
          );
        }
      }
    });

    // ── Context Pruning (Pi-only) ──────────────────────────────────────
    // Fires before every LLM call. Prunes old tool results to prevent
    // context window bloat on long sessions with many tool calls.
    pi.on('context', (event) => {
      const pruned = pruneOldToolResults(event.messages, contextPruneKeepTurns);
      if (pruned !== event.messages) {
        const originalSize = JSON.stringify(event.messages).length;
        const prunedSize = JSON.stringify(pruned).length;
        log?.(`[pi-ctx-pruning] Pruned tool results: ${originalSize - prunedSize} chars saved (${event.messages.length} msgs, kept last ${contextPruneKeepTurns} turns)`);
        return { messages: pruned };
      }
      return undefined;
    });

    log?.(`[pi-hook-adapter] Extension registered: 7 hook types + context pruning`);
  };
}
