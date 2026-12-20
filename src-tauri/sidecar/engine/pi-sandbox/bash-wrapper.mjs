/**
 * Bash Wrapper — Sandboxed Bash Tool for Pi
 *
 * Replaces Pi's default `bashTool` with one that:
 *   - On macOS/Linux (with sandbox-exec/bwrap available): routes commands
 *     through sandbox-runtime for OS-level network + filesystem isolation
 *   - On Windows / when sandbox-runtime unavailable: prompts canUseTool per
 *     command before executing unsandboxed
 *
 * Env hardening is applied in BOTH paths (sandbox wrappers still inherit
 * env, so strip dangerous vars before handoff).
 *
 * Implementation strategy: provide a custom `BashOperations.exec` via Pi's
 * createBashTool options. We fully control the async execution flow; the
 * sandbox-runtime's wrapWithSandbox() is async, so spawnHook (sync) isn't
 * sufficient.
 *
 * @module engine/pi-sandbox/bash-wrapper
 */

import { spawn } from 'child_process';
import { createBashTool } from '@earendil-works/pi-coding-agent';
import {
  isCredentialFloorAvailable,
  isSandboxAvailable,
  wrapCommand,
  wrapWithCredentialFloor,
  annotateStderr,
  cleanupAfterCommand,
} from './sandbox-runtime.mjs';
import { validateHostEnv } from './env-hardening.mjs';
import { log as defaultLog } from '../../protocol/emit.mjs';
import { buildSafeChildEnv } from '../../permissions/run-policy-context.mjs';

/**
 * Typed cancellation for the Pi command tool. Pi's bash tool rethrows
 * non-"aborted" errors from operations.exec unchanged, so this surfaces
 * intact to the session instead of the misleading "exited with code null".
 */
export class PiCommandCancelledError extends Error {
  constructor() {
    super('Pi command execution cancelled');
    this.name = 'PiCommandCancelledError';
    this.code = 'PI_COMMAND_CANCELLED';
  }
}

/**
 * Create a Pi AgentTool for Bash with sandboxing.
 *
 * @param {object} params
 * @param {string} params.cwd - Working directory for Bash commands
 * @param {object} params.promptBridge - From createSandboxPromptBridge()
 * @param {string[]} [params.deniedCommandPrefixes] - P5.4 (G13): first-token
 *   CLI slugs the user disabled in Settings — hard-refused, never executed.
 * @param {Function} [params.log]
 * @returns {import('@earendil-works/pi-agent-core').AgentTool}
 */
export function createSandboxedBashTool({
  cwd,
  promptBridge,
  accessMode = 'sandboxed',
  deniedCommandPrefixes = [],
  log = defaultLog,
}) {
  // First-token prefix semantics ONLY (the `orion` vs `orion:*` lesson in
  // sdk-sandbox-and-permissions.md): match the command's first whitespace-
  // delimited token exactly against the slug — never substring-match the
  // command line.
  const deniedSet = new Set(deniedCommandPrefixes);

  const operations = {
    async exec(command, bashCwd, options) {
      const { onData, signal, timeout, env: caller_env } = options;

      if (signal?.aborted) throw new PiCommandCancelledError();

      // Always harden env — even inside sandbox, dynamic-linker hijack is cheap
      // to prevent at this layer. The base is the deterministic safe floor,
      // never process.env: bash children must not inherit ambient secrets.
      // Explicit caller vars still layer on top (and are still hardened).
      const baseEnv = { ...buildSafeChildEnv('pi-bash'), ...(caller_env || {}) };
      const hardenedEnv = validateHostEnv(baseEnv);

      const firstToken = String(command || "").trim().split(/\s+/)[0] || "";

      // Settings-disabled native slugs remain a hard refusal. Enabled slugs do
      // not receive a raw-shell exemption; the complete command is sandboxed.
      if (firstToken && deniedSet.has(firstToken)) {
        log(`[pi-sandbox/bash] Denied disabled CLI tool: ${firstToken}`);
        const msg = `The '${firstToken}' CLI tool is disabled in Settings. Re-enable it in Settings to use it.\n`;
        onData(Buffer.from(msg));
        return { exitCode: 126 }; // permission denied convention
      }

      if (accessMode === 'unrestricted') {
        if (!isCredentialFloorAvailable()) return refuseNoFloor(onData, log);
        log('[pi-sandbox/bash] Unrestricted access — applying mandatory credential floor');
        return runSandboxed({
          command,
          ordinarySandbox: false,
          cwd: bashCwd,
          env: hardenedEnv,
          onData,
          signal,
          timeout,
          log,
        });
      }

      if (isSandboxAvailable()) {
        return runSandboxed({
          command,
          cwd: bashCwd,
          env: hardenedEnv,
          onData,
          signal,
          timeout,
          log,
        });
      }

      // Fallback path: approval cannot remove the mandatory credential floor.
      // Where that floor cannot be applied (off macOS) the command could never
      // run, so refuse before asking the user to approve it.
      if (!isCredentialFloorAvailable()) return refuseNoFloor(onData, log);
      log(`[pi-sandbox/bash] Sandbox unavailable — prompting canUseTool for: ${truncate(command, 120)}`);
      const decision = await promptBridge.promptBash(
        command,
        `OS sandbox not available on this platform (${process.platform})`,
      );
      if (!decision.allowed) {
        // Emit synthetic output so Pi's tool result reflects the denial
        const msg = 'Sandbox unavailable on this platform and user denied execution.\n';
        onData(Buffer.from(msg));
        return { exitCode: 126 }; // permission denied convention
      }
      return runSandboxed({
        command,
        ordinarySandbox: false,
        cwd: bashCwd,
        env: hardenedEnv,
        onData,
        signal,
        timeout,
        log,
      });
    },
  };

  return createBashTool(cwd, { operations });
}

/**
 * Fail-closed refusal for paths that need the standalone credential floor on
 * a platform where it cannot be applied (everything but macOS). Bash stays
 * unavailable there until a non-overridable floor exists for that platform.
 * @returns {{ exitCode: number }}
 */
function refuseNoFloor(onData, log) {
  log(`[pi-sandbox/bash] Credential floor unavailable on ${process.platform} — refusing`);
  onData(Buffer.from(
    `Shell commands are not available on this platform (${process.platform}) yet: ` +
    'Orion cannot enforce its credential protection here.\n',
  ));
  return { exitCode: 126 }; // permission denied convention
}

/**
 * Execute a command wrapped by sandbox-runtime.
 * @returns {Promise<{ exitCode: number | null }>}
 */
async function runSandboxed({
  command,
  cwd,
  env,
  onData,
  signal,
  timeout,
  log,
  ordinarySandbox = true,
}) {
  let wrapped;
  try {
    // Exactly ONE sandbox-exec layer per path. macOS refuses a nested
    // sandbox_apply (EPERM, exit 71), so floor(wrapCommand(cmd)) can never
    // execute. The ordinary profile already carries the identical credential
    // floor (toSandboxRuntimeConfig merges hardDenyRead/denyWrite from
    // config/secret-path-floor.mjs); the standalone floor wrapper remains for
    // the paths that skip the ordinary sandbox.
    wrapped = ordinarySandbox
      ? await wrapCommand(command, { abortSignal: signal })
      : wrapWithCredentialFloor(command);
  } catch (err) {
    log(`[pi-sandbox/bash] wrapCommand failed: ${err?.message}`);
    const msg = `Sandbox wrap failed: ${err?.message || err}\n`;
    onData(Buffer.from(msg));
    return { exitCode: 1 };
  }

  return new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', ['-c', wrapped], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderrBuf = '';
    let killed = false;
    let abortedBySignal = false;

    const timer = timeout
      ? setTimeout(() => {
          killed = true;
          try { child.kill('SIGTERM'); } catch { /* already dead */ }
        }, timeout)
      : null;

    const onAbort = () => {
      killed = true;
      abortedBySignal = true;
      try { child.kill('SIGTERM'); } catch { /* already dead */ }
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (chunk) => onData(chunk));
    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString();
      onData(chunk);
    });

    child.on('close', (exitCode) => {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);

      // Surface sandbox violation context if the command failed
      if (exitCode !== 0 && stderrBuf) {
        const annotated = annotateStderr(command, stderrBuf);
        if (annotated && annotated !== stderrBuf) {
          onData(Buffer.from(`\n[sandbox] ${annotated}\n`));
        }
      }
      cleanupAfterCommand();
      if (abortedBySignal) {
        reject(new PiCommandCancelledError());
        return;
      }
      resolve({ exitCode: killed ? null : (exitCode ?? 0) });
    });

    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      log(`[pi-sandbox/bash] spawn error: ${err?.message}`);
      onData(Buffer.from(`spawn error: ${err?.message}\n`));
      cleanupAfterCommand();
      resolve({ exitCode: 1 });
    });
  });
}

function truncate(s, n) {
  if (!s || s.length <= n) return s;
  return s.slice(0, n) + '…';
}
