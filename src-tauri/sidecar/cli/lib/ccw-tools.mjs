/**
 * Shared CCW CLI tool invocation utilities.
 *
 * Used by Plan G workflow commands (discover, plan) to run ccw subcommands
 * like `modules`, `classify`, `changes`, `outline`, `spec load`, `index search`.
 */

import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

/**
 * Resolve path to ccw-cli.mjs.
 * From: sidecar/cli/lib/ccw-tools.mjs
 * To:   sidecar/ccw/cli/ccw-cli.mjs
 */
function getCcwCliPath() {
  return join(import.meta.dirname, '..', '..', 'ccw', 'cli', 'ccw-cli.mjs');
}

/**
 * Run a ccw subcommand and return parsed JSON output.
 *
 * @param {string} subcommand - CCW subcommand (e.g., 'modules', 'outline', 'spec')
 * @param {string[]} args - Additional arguments
 * @param {string} cwd - Working directory
 * @param {object} [options]
 * @param {number} [options.timeout=30000] - Timeout in ms
 * @returns {object|null} Parsed JSON result, or null on failure
 */
export function runCcwTool(subcommand, args, cwd, options = {}) {
  const { timeout = 30_000 } = options;
  const ccwPath = getCcwCliPath();
  try {
    const result = execFileSync(process.execPath, [ccwPath, subcommand, ...args], {
      cwd,
      encoding: 'utf-8',
      timeout,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    try {
      return JSON.parse(result.trim());
    } catch {
      return null;
    }
  } catch {
    // Tool failed, unavailable, or timed out — graceful degradation
    return null;
  }
}
