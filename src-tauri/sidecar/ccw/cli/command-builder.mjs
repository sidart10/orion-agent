/**
 * CCW CLI Command Builder
 *
 * Builds spawn arguments for external CLI tools and checks tool availability
 * via cached PATH lookup.
 *
 * Supports all 5 CLIs: Gemini, Qwen, Codex, Claude, OpenCode.
 * Ported from CCW cli-executor-utils.ts buildCommand() + checkToolAvailability().
 */

import { spawn } from 'child_process';

// ── Debug Logging ───────────────────────────────────────────────────────────

/**
 * Check if debug output is enabled via environment variables.
 * Recognizes DEBUG=true, DEBUG=1, or CCW_DEBUG=true.
 *
 * @returns {boolean}
 */
export function isDebugEnabled() {
  return (
    process.env.DEBUG === 'true' ||
    process.env.DEBUG === '1' ||
    process.env.CCW_DEBUG === 'true'
  );
}

/**
 * Emit a categorized debug message to stderr.
 * No-op when debug is not enabled.
 *
 * @param {string} category - Log category (e.g., 'BUILD', 'AVAIL', 'SPAWN')
 * @param {string} message  - Human-readable message
 * @param {*}      [data]   - Optional data to JSON-serialize
 */
export function debugLog(category, message, data) {
  if (!isDebugEnabled()) return;
  const ts = new Date().toISOString();
  const prefix = `[${ts}] [CCW-CLI] [${category}]`;
  if (data !== undefined) {
    console.error(`${prefix} ${message}`, JSON.stringify(data, null, 2));
  } else {
    console.error(`${prefix} ${message}`);
  }
}

// ── Argument Validation ─────────────────────────────────────────────────────

/** Strict validation patterns for CLI arguments */
const ARG_PATTERNS = {
  model: /^[a-zA-Z0-9._:/-]+$/,
  resume: /^[a-zA-Z0-9_-]+$/,
  effort: /^(low|medium|high)$/,
  mode: /^(analysis|write|review|read_only)$/,
  base: /^[a-zA-Z0-9_./-]+$/,
  commit: /^[0-9a-f]{6,40}$/,
};

/** Path-safe pattern for include/dir parameters */
const PATH_SAFE_PATTERN = /^[a-zA-Z0-9_./ ,:-]+$/;

/**
 * Validate a CLI argument value against a strict pattern.
 * Throws if the value contains disallowed characters.
 * No-op for null/undefined values or names without a known pattern.
 *
 * @param {string} name - Argument name (used in error message and pattern lookup)
 * @param {*} value - Value to validate
 * @param {RegExp} [pattern] - Override pattern (falls back to ARG_PATTERNS[name])
 */
export function validateCliArg(name, value, pattern) {
  if (value == null) return;
  const pat = pattern || ARG_PATTERNS[name];
  if (!pat) return;
  if (!pat.test(String(value))) {
    throw new Error(`Invalid ${name}: contains disallowed characters`);
  }
}

// ── Tool Availability Cache ─────────────────────────────────────────────────

/** @type {Map<string, { result: { available: boolean, path: string|null }, timestamp: number }>} */
const toolAvailabilityCache = new Map();
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Check if a CLI tool binary exists on PATH.
 *
 * Uses `which` (Unix) or `where` (Windows). Results are cached for 5 minutes
 * on success. Failed lookups are NOT cached so retries after install work
 * immediately.
 *
 * @param {string} tool - Binary name to look up (e.g., 'gemini', 'qwen')
 * @returns {Promise<{ available: boolean, path: string|null }>}
 */
export async function checkToolAvailability(tool) {
  // Return cached result if still valid
  const cached = toolAvailabilityCache.get(tool);
  if (cached && (Date.now() - cached.timestamp < CACHE_TTL_MS)) {
    debugLog('AVAIL', `Cache hit for '${tool}'`, cached.result);
    return cached.result;
  }

  // Evict expired entries
  for (const [key, val] of toolAvailabilityCache) {
    if (Date.now() - val.timestamp >= CACHE_TTL_MS) {
      toolAvailabilityCache.delete(key);
    }
  }

  return new Promise((resolve) => {
    const isWindows = process.platform === 'win32';
    const command = isWindows ? 'where' : 'which';

    debugLog('AVAIL', `Looking up '${tool}' via ${command}`);

    const child = spawn(command, [tool], {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    child.stdout.on('data', (d) => {
      stdout += d.toString();
    });

    // Safety timeout — don't hang indefinitely
    const timer = setTimeout(() => {
      child.kill();
      resolve({ available: false, path: null });
    }, 5000);

    child.on('close', (code) => {
      clearTimeout(timer);
      const trimmed = stdout.trim();
      const result =
        code === 0 && trimmed
          ? { available: true, path: trimmed.split('\n')[0] }
          : { available: false, path: null };

      // Only cache successful lookups
      if (result.available) {
        toolAvailabilityCache.set(tool, { result, timestamp: Date.now() });
      }

      debugLog('AVAIL', `'${tool}' lookup result`, result);
      resolve(result);
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      debugLog('AVAIL', `'${tool}' lookup error: ${err.message}`);
      resolve({ available: false, path: null });
    });
  });
}

/**
 * Clear the tool availability cache.
 * Useful after installing a new tool or in tests.
 */
export function clearToolCache() {
  toolAvailabilityCache.clear();
}

// ── Command Builder ─────────────────────────────────────────────────────────

/**
 * @typedef {object} BuildCommandParams
 * @property {string}  tool    - CLI tool name ('gemini', 'qwen', etc.)
 * @property {string}  prompt  - User prompt (passed via stdin for most tools)
 * @property {string}  [mode]  - Execution mode: 'analysis' | 'write' | 'review'
 * @property {string}  [model] - Override model (tool-specific)
 * @property {string}  [dir]   - Working directory override
 * @property {string}  [include] - Include directories / files filter
 * @property {string}  [resume]  - Session ID to resume (Codex/Claude/OpenCode)
 * @property {boolean} [continueSession] - Continue last session (Claude/OpenCode)
 * @property {string}  [base]   - Base branch for Codex review mode
 * @property {string}  [commit] - Commit SHA for Codex review mode
 * @property {string}  [effort] - Effort level for Claude CLI ('low'|'medium'|'high')
 */

/**
 * @typedef {object} BuildCommandResult
 * @property {string}   command      - Binary name to spawn
 * @property {string[]} args         - Arguments array for spawn()
 * @property {boolean}  useStdin     - Whether prompt should be piped via stdin
 * @property {string}   outputFormat - Expected output format: 'json-lines' | 'text'
 */

/**
 * Build the command and arguments for spawning an external CLI tool.
 *
 * Supports all 5 CLIs: gemini, qwen, codex, claude, opencode.
 *
 * @param {BuildCommandParams} params
 * @returns {BuildCommandResult}
 * @throws {Error} If tool is unknown
 */
export function buildCommand(params) {
  const { tool, prompt, mode, model, dir, include } = params || {};

  if (!tool) {
    throw new Error('buildCommand requires a tool parameter');
  }

  // ── Validate user-supplied arguments before building args array ──
  validateCliArg('model', model);
  validateCliArg('resume', params?.resume);
  validateCliArg('effort', params?.effort);
  validateCliArg('base', params?.base);
  validateCliArg('commit', params?.commit);
  validateCliArg('include', include, PATH_SAFE_PATTERN);
  validateCliArg('dir', dir, PATH_SAFE_PATTERN);

  debugLog('BUILD', 'Building command', { tool, mode, model, dir, include });

  /** @type {string[]} */
  const args = [];

  switch (tool) {
    // ── Gemini (fully implemented in C1) ──────────────────────────────
    case 'gemini': {
      // Model override
      if (model) {
        args.push('-m', model);
      }

      // Write mode = auto-approve all changes
      if (mode === 'write') {
        args.push('--approval-mode', 'yolo');
      }

      // Directory include filter
      if (include) {
        args.push('--include-directories', include);
      }

      // Native resume support
      if (params.resume) {
        args.push('--resume', params.resume);
      } else if (params.continueSession) {
        args.push('--continue');
      }

      // JSON-line output for structured parsing
      args.push('-o', 'stream-json');

      break;
    }

    // ── Qwen (identical flags to Gemini) ────────────────────────────
    case 'qwen': {
      if (model) {
        args.push('-m', model);
      }
      if (mode === 'write') {
        args.push('--approval-mode', 'yolo');
      }
      if (include) {
        args.push('--include-directories', include);
      }
      // Native resume support
      if (params.resume) {
        args.push('--resume', params.resume);
      } else if (params.continueSession) {
        args.push('--continue');
      }

      args.push('-o', 'stream-json');
      break;
    }

    // ── Codex (3 modes: exec, resume, review) ────────────────────────
    case 'codex': {
      // Detect review mode (prompt starts with 'review' or mode is 'review')
      const isReview = mode === 'review';
      const isResume = params.resume != null;

      if (isReview) {
        // codex review --uncommitted --json
        // or: codex review --base <branch> --json
        // or: codex review --commit <sha> --json
        args.push('review');
        if (params.base) {
          args.push('--base', params.base);
        } else if (params.commit) {
          args.push('--commit', params.commit);
        } else {
          args.push('--uncommitted');
        }
        args.push('--json');
        // Model uses -c config syntax for review
        if (model) {
          args.push('-c', `model=${model}`);
        }
        return {
          command: tool,
          args,
          useStdin: false,
          outputFormat: 'json-lines',
        };
      }

      if (isResume) {
        // codex exec resume <session-id> [prompt]
        // NOTE: `codex resume` is the interactive TUI version (requires TTY).
        // `codex exec resume` is the non-interactive version.
        // --json IS supported on Codex >=0.100 (verified via `codex exec resume --help`).
        args.push('exec', 'resume', params.resume, '--json');
        if (prompt) args.push(prompt);
        return {
          command: tool,
          args,
          useStdin: false,
          outputFormat: 'json-lines',
        };
      }

      // Default: codex exec
      args.push('exec', '--full-auto', '--json');
      if (model) {
        args.push('-m', model);
      }
      // --add-dir is optional and only available in newer Codex versions (>= 0.100).
      // Skip it when dir is not explicitly different from cwd (executor already
      // sets cwd to workingDir). This avoids breaking on older Codex versions
      // that lack --add-dir.
      if (include) {
        // Use --add-dir for explicitly requested additional directories
        for (const d of include.split(',').map(s => s.trim()).filter(Boolean)) {
          args.push('--add-dir', d);
        }
      }
      args.push('--skip-git-repo-check');
      // Stdin marker: `-` means read prompt from stdin
      args.push('-');
      break;
    }

    // ── Claude CLI (highest value — uses user's subscription credits) ─
    case 'claude': {
      args.push('-p'); // Non-interactive (print) mode
      args.push('--output-format', 'stream-json');
      args.push('--verbose');

      // Non-interactive CCW launches use Claude's safe default permission
      // posture. Orion no longer converts write intent into an unrestricted
      // bypass; missing approval fails closed when no user is available.

      if (model) {
        args.push('--model', model);
      }

      // Effort level (Claude-specific)
      if (params.effort) {
        args.push('--effort', params.effort);
      }

      if (dir) {
        args.push('--add-dir', dir);
      }

      // Native resume support
      if (params.resume) {
        args.push('--resume', params.resume);
      } else if (params.continueSession) {
        args.push('--continue');
      }

      break;
    }

    // ── OpenCode ─────────────────────────────────────────────────────
    case 'opencode': {
      args.push('run', '--format', 'json');

      if (model) {
        args.push('--model', model);
      }

      // Resume support
      if (params.resume) {
        args.push('--session', params.resume);
      } else if (params.continueSession) {
        args.push('--continue');
      }

      // OpenCode takes prompt as positional arg, NOT stdin
      if (prompt) {
        args.push(prompt);
      }

      return {
        command: tool,
        args,
        useStdin: false,
        outputFormat: 'json-lines',
      };
    }

    // ── Unknown ───────────────────────────────────────────────────────
    default:
      throw new Error(`Unknown CLI tool: ${tool}`);
  }

  // All 5 CLIs use json-lines output format (T1 fix — was hardcoded to 'text' for non-Gemini)
  const outputFormat = 'json-lines';

  const result = {
    command: tool,
    args,
    useStdin: true,
    outputFormat,
  };

  debugLog('BUILD', 'Command built', result);
  return result;
}
