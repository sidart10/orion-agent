/**
 * Pi Sandbox — Orion's sandbox layer for Pi engine tools.
 *
 * Achieves parity with the removed Claude Agent SDK's sandbox posture:
 *   - macOS/Linux: Bash routed through @carderne/sandbox-runtime (ASRT)
 *   - Windows / fallback: canUseTool prompts per-invocation
 *   - All platforms: file tools (Read/Write/Edit/Grep/Find/Ls) wrapped with
 *     in-process path policy checks (assertSandboxPath + symlink walk)
 *
 * Policy comes from Orion capability settings with sensible defaults.
 * Permission prompts reuse the existing canUseTool IPC + frontend modal.
 *
 * See: docs/architecture/sdk-sandbox-and-permissions.md
 *
 * @module engine/pi-sandbox
 */

export {
  isSandboxAvailable,
  getSandboxUnavailableReason,
  initSandbox,
  wrapCommand,
  wrapWithCredentialFloor,
  cleanupAfterCommand,
  resetSandbox,
  annotateStderr,
  getViolationStore,
} from './sandbox-runtime.mjs';

export {
  assertSandboxPath,
  isAllowedRead,
  checkAllowedRead,
  isAllowedWrite,
  matchesPattern,
  expandTilde,
  realpathSyncSafe,
  SandboxViolationError,
} from './path-policy.mjs';

export { createSandboxedBashTool, PiCommandCancelledError } from './bash-wrapper.mjs';
export { createSandboxedFsTools } from './fs-wrappers.mjs';
export {
  buildPolicy,
  toSandboxRuntimeConfig,
  USER_POLICY_SHAPE,
} from './policy-loader.mjs';
export {
  createSandboxPromptBridge,
  createNoUserBridge,
} from './prompt-bridge.mjs';
export { validateHostEnv, DANGEROUS_ENV_VARS } from './env-hardening.mjs';

import { createSandboxedBashTool } from './bash-wrapper.mjs';
import { createSandboxedFsTools } from './fs-wrappers.mjs';
import { buildPolicy, toSandboxRuntimeConfig } from './policy-loader.mjs';
import { createSandboxPromptBridge, createNoUserBridge } from './prompt-bridge.mjs';
import { initSandbox, isSandboxAvailable } from './sandbox-runtime.mjs';
import { log as defaultLog } from '../../protocol/emit.mjs';

/**
 * One-shot factory: builds a complete sandboxed Pi tool set + initializes
 * sandbox-runtime if available. This is the primary entry point called by
 * pi-session.mjs, pi-subagent-runner.mjs and cron/context.mjs.
 *
 * @param {object} params
 * @param {string} params.cwd - Pi session cwd (not permission authority)
 * @param {string | null} [params.projectRoot] - Explicit trusted user-project binding
 * @param {Function} [params.canUseTool] - Bound canUseTool from createCanUseTool(ctx)
 * @param {boolean} [params.noUserAvailable] - Cron mode: auto-deny prompts
 * @param {object} [params.userPolicyOverride] - User capability settings for pi_sandbox
 * @param {boolean} [params.enabled] - Master switch (default true)
 * @param {'sandboxed'|'unrestricted'} [params.accessMode]
 * @param {string[]} [params.commandPrefixBypass] - P1.5 (G14): first-token CLI
 *   slugs that run outside sandbox-runtime with hardened env (Claude
 *   excludedCommands parity)
 * @param {string[]} [params.deniedCommandPrefixes] - P5.4 (G13): first-token
 *   slugs disabled in Settings — bash-wrapper hard-refuses them
 * @param {Function} [params.log]
 * @returns {Promise<{
 *   tools: import('@earendil-works/pi-agent-core').AgentTool[],
 *   policy: object,
 *   sandboxActive: boolean,
 * }>}
 */
export async function createSandboxedPiTools({
  cwd,
  projectRoot = null,
  canUseTool,
  noUserAvailable = false,
  userPolicyOverride,
  enabled = true,
  accessMode,
  commandPrefixBypass = [],
  deniedCommandPrefixes = [],
  // #587 Phase C2: active path grants from the trusted RunPolicyContext.
  pathGrants = [],
  log = defaultLog,
} = {}) {
  // fileRoot = cwd (tighter than vault root) — traversal detection is
  // scoped to the session's working directory. Falls back to vault inside
  // buildPolicy when cwd isn't provided.
  const effectiveAccessMode =
    accessMode === 'sandboxed' || accessMode === 'unrestricted'
      ? accessMode
      : enabled === false
        ? 'unrestricted'
        : 'sandboxed';
  const containmentEnabled = effectiveAccessMode === 'sandboxed';
  const policy = buildPolicy({
    userOverride: userPolicyOverride,
    enabled: containmentEnabled,
    fileRoot: cwd,
    // Only a trusted project binding grants access. Background host cwd may
    // be the installed app Resources directory and must not become writable.
    projectRoot,
    log,
  });

  const promptBridge = noUserAvailable
    ? createNoUserBridge()
    : createSandboxPromptBridge({ canUseTool, policy, noUserAvailable: false, log });

  let sandboxActive = false;
  if (containmentEnabled && isSandboxAvailable()) {
    // Initialize the OS-level sandbox with our runtime config.
    sandboxActive = await initSandbox({
      config: toSandboxRuntimeConfig(policy),
      log,
    });
  }

  const fsTools = createSandboxedFsTools({
    cwd,
    policy,
    promptBridge,
    accessMode: effectiveAccessMode,
    pathGrants,
    log,
  });
  const bashTool = createSandboxedBashTool({
    cwd,
    promptBridge,
    accessMode: effectiveAccessMode,
    commandPrefixBypass,
    deniedCommandPrefixes,
    log,
  });

  return {
    tools: [...fsTools, bashTool],
    policy,
    sandboxActive,
  };
}
