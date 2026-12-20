/**
 * delegate.mjs — `orion delegate` CLI command
 *
 * Phase 4: Unified Delegation Pipeline
 *
 * Spawns a background delegation via delegation-manager and returns
 * immediately with a delegationId. The delegation runs asynchronously
 * and emits completion events through the sidecar IPC pipeline.
 *
 * Usage: orion delegate -p "..." --tool gemini [--mode analysis] [--json]
 * Returns: { "delegationId": "dlg-...", "tool": "gemini", "status": "started" }
 */

import { startDelegation, cancelDelegation } from '../../ccw/services/delegation-manager.mjs';

/**
 * Command handler for `orion delegate`.
 *
 * @param {string} command - Subcommand ('cancel' or empty for start)
 * @param {string[]} positional - Positional args
 * @param {Record<string, unknown>} flags - Parsed flags
 * @param {boolean} jsonMode - Whether --json was passed
 */
export async function run(command, positional, flags, jsonMode) {
  // Handle cancel subcommand: orion delegate cancel --id <delegationId>
  if (command === 'cancel') {
    const delegationId = flags.id || positional[0];
    if (!delegationId) {
      const err = { error: 'Missing delegation ID. Usage: orion delegate cancel --id <delegationId>' };
      process.stdout.write(JSON.stringify(err, null, 2) + '\n');
      process.exitCode = 1;
      return;
    }
    const cancelled = cancelDelegation(delegationId);
    const result = { delegationId, cancelled };
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return;
  }

  // Start a new delegation
  const prompt = flags.p || flags.prompt;
  const tool = flags.tool || flags.t;

  if (!prompt) {
    const err = { error: 'Missing required flag: -p or --prompt' };
    process.stdout.write(JSON.stringify(err, null, 2) + '\n');
    process.exitCode = 1;
    return;
  }

  if (!tool) {
    const err = { error: 'Missing required flag: --tool' };
    process.stdout.write(JSON.stringify(err, null, 2) + '\n');
    process.exitCode = 1;
    return;
  }

  // Request ID: prefer env var from sidecar context, fall back to CLI arg, then generate
  const requestId = flags['request-id']
    || process.env.ORION_SDK_REQUEST_ID
    || `dlg-req-${Date.now()}`;

  const { delegationId } = startDelegation(
    {
      tool,
      prompt,
      mode: flags.mode || 'analysis',
      model: flags.model,
      dir: flags.dir || flags.cd || process.cwd(),
      include: flags.include || flags.includeDirs,
      sessionId: flags['session-id'] || flags.sessionId,
    },
    requestId,
  );

  // Return immediately — delegation runs in background
  const result = {
    delegationId,
    tool,
    status: 'started',
    message: `Delegation started. You will be notified when ${tool} completes.`,
  };
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}
