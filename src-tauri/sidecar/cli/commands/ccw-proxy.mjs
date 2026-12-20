/**
 * CCW Proxy — Delegates orion CLI groups to the ccw binary via subprocess.
 *
 * The ccw-cli.mjs handlers are private functions with their own parseArgs()
 * that is incompatible with orion-cli's run(command, positional, flags, jsonMode)
 * contract. Instead of refactoring ccw-cli internals, we reconstruct raw argv
 * and spawn `ccw <group> <args>` as a subprocess.
 *
 * ~100-300ms Node.js cold-start per invocation, acceptable for I/O-bound CLI commands.
 *
 * Uses a factory pattern (createRun) to bind the group name via closure,
 * avoiding shared mutable state on the module export.
 */

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ccwBin = resolve(__dirname, '../../bin/ccw');
if (!existsSync(ccwBin)) {
  throw new Error(`CCW binary not found: ${ccwBin}. Ensure sidecar/bin/ccw exists.`);
}

/**
 * Reconstruct raw argv from orion-cli's parsed format.
 *
 * @param {string|null} command   - Subcommand (e.g., 'load' for `orion spec load`)
 * @param {string[]}    positional - Remaining positional args
 * @param {Record<string, string|boolean|string[]>} flags - Parsed flags
 * @param {boolean}     jsonMode  - Whether --json was passed
 * @returns {string[]}
 */
function toArgv(command, positional, flags, jsonMode) {
  const argv = [];
  if (command) argv.push(command);
  argv.push(...positional);

  for (const [k, v] of Object.entries(flags)) {
    // --json is handled separately below; --help already consumed by orion-cli
    if (k === 'json') continue;
    argv.push(`--${k}`);
    if (v === true) continue; // boolean flags: --flag (no value)
    if (Array.isArray(v)) {
      // Known multi-value flags pass each element separately; all others
      // rejoin into a single string (orion parser accidentally splits them).
      const MULTI_VALUE_FLAGS = new Set(['inputs', 'refs', 'paths', 'files']);
      if (MULTI_VALUE_FLAGS.has(k)) {
        for (const item of v) argv.push(String(item));
      } else {
        argv.push(v.join(' '));
      }
    } else {
      argv.push(String(v));
    }
  }

  if (jsonMode) argv.push('--json');
  return argv;
}

/**
 * Create a run function bound to a specific ccw command group.
 * Each group gets its own closure — no shared mutable state.
 *
 * @param {string} group - The ccw command group name (e.g., 'spec', 'context', 'index')
 * @returns {function} A run(command, positional, flags, jsonMode) function
 */
export function createRun(group) {
  return async function run(command, positional, flags, jsonMode) {
    const argv = toArgv(command, positional, flags, jsonMode);

    try {
      const result = execFileSync(ccwBin, [group, ...argv], {
        encoding: 'utf8',
        env: process.env,
        cwd: process.cwd(),
        maxBuffer: 10 * 1024 * 1024, // 10MB — ccw index search can return large results
      });
      if (result) process.stdout.write(result);
    } catch (err) {
      if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
        const msg = `Error: orion ${group} output exceeded 10MB limit. Use --limit or --max-files to reduce output.\n`;
        process.stderr.write(msg);
        process.exit(1);
      }
      // execFileSync throws on non-zero exit. Forward stderr + exit code.
      if (err.stderr) process.stderr.write(err.stderr);
      if (err.stdout) process.stdout.write(err.stdout);
      process.exit(err.status || 1);
    }
  };
}
