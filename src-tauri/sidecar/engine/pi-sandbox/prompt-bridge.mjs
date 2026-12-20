/**
 * Prompt Bridge — Sandbox Violations → canUseTool IPC
 *
 * Translates sandbox block events into synthetic canUseTool calls so Pi
 * violations prompt the user through the same UI Claude SDK uses. Grants
 * are invocation-scoped. An approval is returned only to the currently
 * waiting wrapper; it never mutates a session/path allow-list.
 *
 * Synthetic tool names:
 *   - pi-sandbox-read    (file read policy miss)
 *   - pi-sandbox-write   (file write policy miss)
 *   - pi-sandbox-bash    (Bash fallback when OS sandbox unavailable)
 *   - pi-sandbox-network (network domain policy miss — future)
 *
 * Cron context: if `noUserAvailable=true` is passed, all prompts auto-deny
 * immediately (no user to respond). Hard-blocks (denyWrite) still apply.
 *
 * @module engine/pi-sandbox/prompt-bridge
 */

import { log as defaultLog } from '../../protocol/emit.mjs';

/**
 * Create a prompt bridge bound to a canUseTool instance and a policy.
 *
 * @param {object} params
 * @param {Function} params.canUseTool - Bound canUseTool(toolName, input) from createCanUseTool()
 * @param {boolean} [params.noUserAvailable] - Cron mode: auto-deny all prompts
 * @param {Function} [params.log]
 * @returns {{
 *   promptRead: (filePath: string, reason?: string, context?: { toolCallId?: string | null, obligation?: object | null }) => Promise<{ allowed: boolean }>,
 *   promptWrite: (filePath: string, reason?: string, context?: { toolCallId?: string | null, obligation?: object | null }) => Promise<{ allowed: boolean }>,
 *   promptBash: (command: string, reason?: string, context?: { toolCallId?: string | null }) => Promise<{ allowed: boolean }>,
 * }}
 */
export function createSandboxPromptBridge({ canUseTool, noUserAvailable, log = defaultLog }) {
  async function prompt(syntheticToolName, input, reason, context) {
    if (noUserAvailable) {
      log(`[pi-sandbox] Auto-deny (no user available): ${syntheticToolName} reason="${reason}"`);
      return { allowed: false };
    }
    if (!canUseTool || typeof canUseTool !== 'function') {
      log(`[pi-sandbox] No canUseTool available — auto-deny: ${syntheticToolName}`);
      return { allowed: false };
    }
    try {
      // B5 (#587): forward the native tool-call id so the permissionRequest
      // event can name the transcript card this prompt blocks.
      // #587 Phase C (D2): the wrapper already assessed the path; hand the
      // obligation through so the prompt names the exact resource and its
      // capability, and offers only the scopes the runtime allows (`once`).
      const result = await canUseTool(
        syntheticToolName,
        { ...input, reason },
        {
          toolCallId: context?.toolCallId || null,
          resourceObligations: context?.obligation ? [context.obligation] : null,
        },
      );
      return { allowed: result?.behavior === 'allow' };
    } catch (err) {
      log(`[pi-sandbox] Prompt failed (${syntheticToolName}): ${err?.message}`);
      return { allowed: false };
    }
  }

  return {
    async promptRead(filePath, reason = 'path not in allowRead', context) {
      return prompt('pi-sandbox-read', { filePath }, reason, context);
    },

    async promptWrite(filePath, reason = 'path not in allowWrite', context) {
      return prompt('pi-sandbox-write', { filePath }, reason, context);
    },

    async promptBash(command, reason = 'sandbox unavailable on this platform', context) {
      // No session persistence for Bash — every command prompts individually.
      // Bash commands are too varied to cache grants meaningfully.
      return prompt('pi-sandbox-bash', { command }, reason, context);
    },
  };
}

/**
 * No-op bridge for contexts where no user is available (cron, memory-extractor).
 * Every prompt auto-denies. Hard-blocks via denyWrite still apply at policy layer.
 */
export function createNoUserBridge() {
  return {
    promptRead: async () => ({ allowed: false }),
    promptWrite: async () => ({ allowed: false }),
    promptBash: async () => ({ allowed: false }),
  };
}
