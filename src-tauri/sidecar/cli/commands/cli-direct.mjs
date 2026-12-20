/**
 * cli-direct.mjs — Direct executor import for `orion cli`
 *
 * Keeps terminal usage on the in-process sidecar path instead of routing
 * back through `ccw-proxy.mjs` and the standalone `ccw` binary.
 *
 * Direct terminal usage emits structured progress events to stderr and the
 * final JSON result to stdout. The frontend streaming path is handled
 * separately by the `execute_cli_inprocess` MCP tool in
 * ccw/services/cli-runner.mjs.
 */

import { execute } from '../../ccw/cli/executor.mjs';

/**
 * Emit progress events to stderr (not captured by Bash tool).
 * Phase 3 will optionally parse these for real-time UI updates.
 */
function localEmit(event) {
  try {
    process.stderr.write(JSON.stringify(event) + '\n');
  } catch {
    // stderr write failure — non-fatal
  }
}

function localLog(msg) {
  process.stderr.write(`[orion-cli-direct] ${msg}\n`);
}

/**
 * Command handler for `orion cli` — matches the COMMAND_GROUPS interface.
 *
 * @param {string} command - Subcommand (unused for cli group)
 * @param {string[]} positional - Positional args
 * @param {Record<string, unknown>} flags - Parsed flags
 * @param {boolean} jsonMode - Whether --json was passed
 */
export async function run(command, positional, flags, jsonMode) {
  const prompt = flags.p || flags.prompt;
  const tool = flags.tool || flags.t;

  if (!prompt) {
    const err = { error: 'Missing required flag: -p or --prompt' };
    process.stderr.write(JSON.stringify(err) + '\n');
    process.exitCode = 1;
    return;
  }

  if (!tool) {
    const err = { error: 'Missing required flag: --tool' };
    process.stderr.write(JSON.stringify(err) + '\n');
    process.exitCode = 1;
    return;
  }

  // Request ID: prefer env var from sidecar, fall back to CLI arg, then generate
  const requestId = flags['request-id']
    || process.env.ORION_SDK_REQUEST_ID
    || `cli-${Date.now()}`;

  try {
    const result = await execute(
      {
        tool,
        prompt,
        mode: flags.mode || 'analysis',
        model: flags.model,
        dir: flags.dir || flags.cd || process.cwd(),
        include: flags.include || flags.includeDirs,
        sessionId: flags['session-id'] || flags.sessionId,
      },
      { requestId, emit: localEmit, log: localLog },
    );

    // Output JSON result to stdout for Bash tool capture
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } catch (err) {
    const errorResult = {
      success: false,
      error: err.message || String(err),
      tool,
      mode: flags.mode || 'analysis',
    };
    process.stdout.write(JSON.stringify(errorResult, null, 2) + '\n');
    process.exitCode = 1;
  }
}
