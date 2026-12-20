/**
 * CCW CLI Resume Strategy
 *
 * Decides HOW to resume a past CLI execution. Three strategies:
 *
 * 1. **native** — CLI supports resume + native session file exists on disk.
 *    Pass the resume flag directly to the CLI (--resume, -r, --continue, etc.)
 *
 * 2. **prompt-concat** — CLI doesn't support resume, OR native session not found.
 *    Parse the previous session and prepend conversation context to the new prompt.
 *
 * 3. **hybrid** (default) — Try native first. If the native session file is not
 *    found on disk, fall back to prompt-concat.
 *
 * @typedef {Object} ResumeStrategy
 * @property {'native'|'prompt-concat'|'hybrid'} strategy
 * @property {string|null} sessionId - Native session ID to pass to CLI (for native/hybrid)
 * @property {string|null} sessionFilePath - Path to native session file (for prompt-concat fallback)
 * @property {string} tool - CLI tool name
 * @property {{ flag: string, style: 'flag'|'subcommand' }} resumeFlag - CLI flag to use
 * @property {string|null} contextPrefix - Prepended context from parsed session (for prompt-concat)
 */

import { discoverSession } from './session-discovery.mjs';
import { parseSession } from './session-parsers.mjs';
import { debugLog } from './command-builder.mjs';

// ── Per-CLI Resume Flags ────────────────────────────────────────────────────

/**
 * Resume flag map. Each CLI has its own flag and invocation style.
 *
 * | CLI       | Flag        | Style       | Notes                          |
 * |-----------|-------------|-------------|--------------------------------|
 * | gemini    | --resume    | flag        | Also --list-sessions, cwd-scoped |
 * | claude    | --resume    | flag        | Also -c (latest), -r (specific) |
 * | codex     | resume      | subcommand  | codex resume <id>              |
 * | qwen      | --resume    | flag        | Also --continue (latest)       |
 * | opencode  | --session   | flag        | Also --continue / -c, --fork   |
 *
 * @type {Record<string, { flag: string, style: 'flag'|'subcommand' }>}
 */
const RESUME_FLAGS = {
  gemini:   { flag: '--resume',   style: 'flag' },
  claude:   { flag: '--resume',   style: 'flag' },
  codex:    { flag: 'resume',     style: 'subcommand' },
  qwen:     { flag: '--resume',   style: 'flag' },
  opencode: { flag: '--session',  style: 'flag' },
};

/** @type {Set<string>} Tools known to support native resume */
const NATIVE_RESUME_TOOLS = new Set(['gemini', 'claude', 'codex', 'qwen', 'opencode']);

/** @type {Set<string>} Tools with session parsing support (can do prompt-concat) */
const PARSEABLE_TOOLS = new Set(['gemini', 'claude', 'codex', 'qwen']);

// ── Main Entry Point ────────────────────────────────────────────────────────

/**
 * Select the best resume strategy for a past execution.
 *
 * Decision tree:
 * 1. If preferred strategy is 'prompt-concat', skip native discovery entirely.
 * 2. Otherwise, try native discovery first.
 *    - If session found and tool supports native resume -> 'native'
 *    - If session not found and strategy is 'hybrid' -> fall through to prompt-concat
 *    - If session not found and strategy is 'native' -> return with sessionId: null
 * 3. For prompt-concat: parse previous session, build context prefix, return.
 *
 * @param {import('./state.mjs').ExecutionRecord} execution - The execution to resume
 * @param {object} [options]
 * @param {'native'|'prompt-concat'|'hybrid'} [options.preferredStrategy='hybrid'] - Override strategy
 * @param {number} [options.maxContextTokens=8000] - Max token estimate for prompt-concat context
 * @returns {ResumeStrategy}
 */
export function selectResumeStrategy(execution, options = {}) {
  const {
    preferredStrategy = 'hybrid',
    maxContextTokens = 8000,
    preDiscovered,          // ← add this
  } = options;

  const tool = execution?.tool;

  if (!execution || !tool) {
    debugLog('RESUME', 'No execution or tool provided');
    return makeResult({
      strategy: preferredStrategy,
      tool: tool || 'unknown',
    });
  }

  debugLog('RESUME', `Selecting resume strategy for ${tool}`, {
    id: execution.id,
    preferredStrategy,
    nativeSessionId: execution.nativeSessionId || null,
  });

  const resumeFlag = getResumeFlag(tool);

  // ── Strategy: prompt-concat only ────────────────────────────────────

  if (preferredStrategy === 'prompt-concat') {
    debugLog('RESUME', 'Preferred strategy is prompt-concat, skipping native discovery');
    return buildPromptConcatResult(execution, { maxContextTokens, resumeFlag, alreadyDiscovered: undefined });
  }

  // ── Strategy: native or hybrid (try native first) ──────────────────

  if (!supportsNativeResume(tool)) {
    debugLog('RESUME', `Tool '${tool}' does not support native resume`);

    if (preferredStrategy === 'native') {
      // User explicitly asked for native, but tool doesn't support it
      return makeResult({
        strategy: 'native',
        sessionId: null,
        sessionFilePath: null,
        tool,
        resumeFlag,
        contextPrefix: null,
      });
    }

    // Hybrid: fall through to prompt-concat
    return buildPromptConcatResult(execution, { maxContextTokens, resumeFlag, alreadyDiscovered: undefined });
  }

  // Tool supports native resume — try to discover the session file
  const discovered = preDiscovered !== undefined ? preDiscovered : discoverSession(execution);

  if (discovered) {
    debugLog('RESUME', 'Native session discovered', {
      filePath: discovered.filePath,
      sessionId: discovered.sessionId || null,
      confidence: discovered.confidence,
    });

    // Use the discovered session ID, or fall back to the execution's nativeSessionId
    const sessionId = discovered.sessionId || execution.nativeSessionId || null;

    return makeResult({
      strategy: 'native',
      sessionId,
      sessionFilePath: discovered.filePath,
      tool,
      resumeFlag,
      contextPrefix: null,
    });
  }

  // Native session not found on disk
  debugLog('RESUME', 'Native session not found on disk');

  if (preferredStrategy === 'native') {
    // User explicitly asked for native — return with null sessionId
    // Caller can still try using execution.nativeSessionId directly
    return makeResult({
      strategy: 'native',
      sessionId: execution.nativeSessionId || null,
      sessionFilePath: null,
      tool,
      resumeFlag,
      contextPrefix: null,
    });
  }

  // Hybrid: fall back to prompt-concat
  debugLog('RESUME', 'Hybrid: falling back to prompt-concat');
  return buildPromptConcatResult(execution, { maxContextTokens, resumeFlag, alreadyDiscovered: null });
}

// ── Public Helpers ──────────────────────────────────────────────────────────

/**
 * Get the native resume flag for a CLI tool.
 *
 * @param {string} tool - CLI tool name
 * @returns {{ flag: string, style: 'flag'|'subcommand' }}
 */
export function getResumeFlag(tool) {
  return RESUME_FLAGS[tool] || { flag: '--resume', style: 'flag' };
}

/**
 * Check if a CLI tool supports native session resume.
 *
 * All 5 currently supported CLIs have native resume, but this function
 * exists so future CLIs that lack resume can be handled gracefully.
 *
 * @param {string} tool - CLI tool name
 * @returns {boolean}
 */
export function supportsNativeResume(tool) {
  return NATIVE_RESUME_TOOLS.has(tool);
}

/**
 * Build a context prefix from parsed session messages for prompt concatenation.
 *
 * Formats previous conversation turns as a structured summary that can be
 * prepended to a new prompt. Keeps the most recent messages when truncation
 * is needed (recent context is most valuable).
 *
 * Format:
 * ```
 * <previous_conversation>
 * [User]: message text
 * [Assistant]: response text
 * [Assistant used tool: ToolName]
 * ...
 * </previous_conversation>
 *
 * Continue from where we left off. Here is my new request:
 *
 * ```
 *
 * @param {import('./session-parsers.mjs').SessionMessage[]} messages
 * @param {object} [options]
 * @param {number} [options.maxTokens=8000] - Approximate max token budget (chars/4 heuristic)
 * @returns {string} Formatted context prefix
 */
export function buildContextPrefix(messages, options = {}) {
  const { maxTokens = 8000 } = options;

  if (!messages || messages.length === 0) {
    debugLog('RESUME', 'No messages to build context from');
    return '';
  }

  // Format each message into a readable line
  const formatted = messages.map(formatMessage);

  // Estimate budget in characters (chars/4 ~ tokens)
  const maxChars = maxTokens * 4;

  // Assemble with potential truncation
  const { lines, truncated } = truncateToFit(formatted, maxChars);

  if (lines.length === 0) {
    debugLog('RESUME', 'All messages truncated due to token budget');
    return '';
  }

  const parts = ['<previous_conversation>'];

  if (truncated) {
    parts.push('[...earlier messages truncated...]');
  }

  parts.push(...lines);
  parts.push('</previous_conversation>');
  parts.push('');
  parts.push('Continue from where we left off. Here is my new request:');
  parts.push('');

  const result = parts.join('\n');

  debugLog('RESUME', 'Built context prefix', {
    messageCount: messages.length,
    includedCount: lines.length,
    truncated,
    charCount: result.length,
    estimatedTokens: Math.ceil(result.length / 4),
  });

  return result;
}

// ── Internal Helpers ────────────────────────────────────────────────────────

/**
 * Build a prompt-concat result by discovering + parsing the session file.
 *
 * @param {import('./state.mjs').ExecutionRecord} execution
 * @param {object} opts
 * @param {number} opts.maxContextTokens
 * @param {{ flag: string, style: 'flag'|'subcommand' }} opts.resumeFlag
 * @returns {ResumeStrategy}
 */
function buildPromptConcatResult(execution, { maxContextTokens, resumeFlag, alreadyDiscovered }) {
  const tool = execution.tool;

  // Check if we can parse this tool's sessions
  if (!PARSEABLE_TOOLS.has(tool)) {
    debugLog('RESUME', `Tool '${tool}' does not have a session parser`);
    return makeResult({
      strategy: 'prompt-concat',
      sessionId: null,
      sessionFilePath: null,
      tool,
      resumeFlag,
      contextPrefix: null,
    });
  }

  // Try to find the session file
  const discovered = alreadyDiscovered !== undefined ? alreadyDiscovered : discoverSession(execution);
  const sessionFilePath = discovered?.filePath || null;

  if (!sessionFilePath) {
    debugLog('RESUME', 'No session file found for prompt-concat');
    return makeResult({
      strategy: 'prompt-concat',
      sessionId: null,
      sessionFilePath: null,
      tool,
      resumeFlag,
      contextPrefix: null,
    });
  }

  // Parse the session file
  /** @type {import('./session-parsers.mjs').SessionMessage[]} */
  let messages;
  try {
    messages = parseSession(sessionFilePath, tool);
  } catch (err) {
    debugLog('RESUME', `Failed to parse session file: ${err.message}`);
    return makeResult({
      strategy: 'prompt-concat',
      sessionId: null,
      sessionFilePath,
      tool,
      resumeFlag,
      contextPrefix: null,
    });
  }

  // Build the context prefix from parsed messages
  const contextPrefix = buildContextPrefix(messages, { maxTokens: maxContextTokens });

  return makeResult({
    strategy: 'prompt-concat',
    sessionId: discovered?.sessionId || execution.nativeSessionId || null,
    sessionFilePath,
    tool,
    resumeFlag,
    contextPrefix: contextPrefix || null,
  });
}

/**
 * Format a single session message into a human-readable line.
 *
 * @param {import('./session-parsers.mjs').SessionMessage} msg
 * @returns {string}
 */
function formatMessage(msg) {
  const roleLabel = msg.role === 'user' ? 'User'
    : msg.role === 'assistant' ? 'Assistant'
    : 'System';

  // Tool use messages get special formatting
  if (msg.toolName && msg.toolInput != null) {
    return `[${roleLabel} used tool: ${msg.toolName}]`;
  }

  // Tool result messages
  if (msg.toolName && msg.toolResult != null) {
    const preview = msg.toolResult.length > 200
      ? msg.toolResult.slice(0, 200) + '...'
      : msg.toolResult;
    return `[Tool result: ${msg.toolName}] ${preview}`;
  }

  // Regular text messages — truncate very long individual messages
  const content = msg.content.length > 2000
    ? msg.content.slice(0, 2000) + '...'
    : msg.content;

  return `[${roleLabel}]: ${content}`;
}

/**
 * Truncate formatted lines to fit within a character budget.
 * Keeps the LAST N lines (most recent context is most valuable).
 *
 * @param {string[]} lines - Formatted message lines
 * @param {number} maxChars - Maximum total character count
 * @returns {{ lines: string[], truncated: boolean }}
 */
function truncateToFit(lines, maxChars) {
  // Try all lines first
  const totalChars = lines.reduce((sum, l) => sum + l.length + 1, 0); // +1 for newline
  if (totalChars <= maxChars) {
    return { lines, truncated: false };
  }

  // Need to truncate — keep lines from the end (most recent) that fit
  const kept = [];
  let charCount = 0;

  for (let i = lines.length - 1; i >= 0; i--) {
    const lineLen = lines[i].length + 1; // +1 for newline
    if (charCount + lineLen > maxChars) break;  // stop — keep contiguous recent block
    charCount += lineLen;
    kept.unshift(lines[i]);
  }

  return { lines: kept, truncated: true };
}

/**
 * Construct a ResumeStrategy result object with defaults.
 *
 * @param {Partial<ResumeStrategy> & { tool: string }} overrides
 * @returns {ResumeStrategy}
 */
function makeResult(overrides) {
  return {
    strategy: 'hybrid',
    sessionId: null,
    sessionFilePath: null,
    tool: overrides.tool,
    resumeFlag: overrides.resumeFlag || getResumeFlag(overrides.tool),
    contextPrefix: null,
    ...overrides,
  };
}
