/**
 * Tests for failure-evaluator-hook.mjs (Phase 2 of stream-closed-crash-fix).
 *
 * This hook replaces the type:"prompt" PostToolUseFailure hook with a
 * type:"command" hook that makes its own Anthropic API call. It must:
 * - Read JSON from stdin
 * - Return {"ok": true} for user interrupts (is_interrupt: true)
 * - Return {"ok": true} when env vars are missing (fail open)
 * - Make Anthropic API call for tool failure evaluation
 * - Return {"ok": true} on API error (fail open)
 * - Parse Haiku's JSON response correctly
 */

import { describe, it, expect } from 'vitest';
import { execFile } from 'child_process';
import { join } from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

const HOOK_PATH = join(__dirname, '../../../src-tauri/sidecar/hooks/failure-evaluator-hook.mjs');

/**
 * Helper: Run the hook with stdin input and environment variables.
 */
async function runHook(
  input: Record<string, unknown>,
  env: Record<string, string> = {},
): Promise<{ stdout: string; stderr: string }> {
  const childEnv = {
    ...process.env,
    ...env,
  };

  return new Promise((resolve, reject) => {
    const child = execFile(
      'node',
      [HOOK_PATH],
      { env: childEnv, timeout: 10000 },
      (error, stdout, stderr) => {
        if (error && error.killed) {
          reject(new Error('Hook timed out'));
          return;
        }
        resolve({ stdout: stdout.toString(), stderr: stderr.toString() });
      },
    );
    child.stdin!.write(JSON.stringify(input));
    child.stdin!.end();
  });
}

describe('failure-evaluator-hook', () => {
  describe('fast-path guards (no API call)', () => {
    it('returns {"ok": true} when is_interrupt is true', async () => {
      const result = await runHook({
        is_interrupt: true,
        tool_name: 'Bash',
        error: 'User cancelled',
      });
      const parsed = JSON.parse(result.stdout);
      expect(parsed).toEqual({ ok: true });
    });

    it('returns {"ok": true} when isInterrupt is true (camelCase variant)', async () => {
      const result = await runHook({
        isInterrupt: true,
        toolName: 'Bash',
        error: 'User cancelled',
      });
      const parsed = JSON.parse(result.stdout);
      expect(parsed).toEqual({ ok: true });
    });

    it('returns {"ok": true} when stdin is invalid JSON', async () => {
      const result = await new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
        const child = execFile(
          'node',
          [HOOK_PATH],
          { env: process.env, timeout: 10000 },
          (error, stdout, stderr) => {
            if (error && error.killed) {
              reject(new Error('Hook timed out'));
              return;
            }
            resolve({ stdout: stdout.toString(), stderr: stderr.toString() });
          },
        );
        child.stdin!.write('invalid json!!!');
        child.stdin!.end();
      });
      const parsed = JSON.parse(result.stdout);
      expect(parsed).toEqual({ ok: true });
    });
  });

  describe('missing environment variables (fail open)', () => {
    it('returns {"ok": true} when ANTHROPIC_BASE_URL is missing', async () => {
      const result = await runHook(
        {
          tool_name: 'Bash',
          error: 'Permission denied',
        },
        { ANTHROPIC_BASE_URL: '', ANTHROPIC_AUTH_TOKEN: '' },
      );
      const parsed = JSON.parse(result.stdout);
      expect(parsed).toEqual({ ok: true });
    });
  });

  describe('settings.json integration', () => {
    it('settings.json PostToolUseFailure hook should be type "command" pointing to failure-evaluator-hook.mjs', async () => {
      const { readFileSync } = await import('fs');
      const settingsPath = join(__dirname, '../../../prompts/settings.json');
      const settings = JSON.parse(readFileSync(settingsPath, 'utf-8'));

      const failureHooks = settings.hooks?.PostToolUseFailure;
      expect(failureHooks).toBeDefined();
      expect(failureHooks.length).toBeGreaterThan(0);

      const hook = failureHooks[0].hooks[0];
      expect(hook.type).toBe('command');
      expect(hook.command).toContain('failure-evaluator-hook.mjs');
      expect(hook.timeout).toBe(10);
    });
  });
});
