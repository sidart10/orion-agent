/**
 * Tests for capture-evaluator-hook.mjs (Phase 2 of stream-closed-crash-fix).
 *
 * This hook replaces the type:"prompt" Stop hook with a type:"command" hook
 * that makes its own Anthropic API call. It must:
 * - Read JSON from stdin
 * - Return {"ok": true} for short messages (< 200 chars)
 * - Return {"ok": true} when stop_hook_active is true
 * - Return {"ok": true} when env vars are missing (fail open)
 * - Make Anthropic API call for substantive messages
 * - Return {"ok": true} on API error (fail open)
 * - Parse Haiku's JSON response correctly
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { execFile } from 'child_process';
import { join } from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

const HOOK_PATH = join(__dirname, '../../../src-tauri/sidecar/hooks/capture-evaluator-hook.mjs');

/**
 * Helper: Run the hook with stdin input and environment variables.
 * Returns { stdout, stderr }.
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
        // The hook always exits 0 (fail-open), so error should only be timeout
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

describe('capture-evaluator-hook', () => {
  describe('fast-path guards (no API call)', () => {
    it('returns {"ok": true} when stop_hook_active is true', async () => {
      const result = await runHook({
        stop_hook_active: true,
        last_assistant_message: 'A'.repeat(500),
      });
      const parsed = JSON.parse(result.stdout);
      expect(parsed).toEqual({ ok: true });
    });

    it('returns {"ok": true} when stopHookActive is true (camelCase variant)', async () => {
      const result = await runHook({
        stopHookActive: true,
        lastAssistantMessage: 'A'.repeat(500),
      });
      const parsed = JSON.parse(result.stdout);
      expect(parsed).toEqual({ ok: true });
    });

    it('returns {"ok": true} when last_assistant_message is shorter than 200 chars', async () => {
      const result = await runHook({
        last_assistant_message: 'Short response',
      });
      const parsed = JSON.parse(result.stdout);
      expect(parsed).toEqual({ ok: true });
    });

    it('returns {"ok": true} when last_assistant_message is exactly 199 chars', async () => {
      const result = await runHook({
        last_assistant_message: 'A'.repeat(199),
      });
      const parsed = JSON.parse(result.stdout);
      expect(parsed).toEqual({ ok: true });
    });

    it('returns {"ok": true} when last_assistant_message is empty string', async () => {
      const result = await runHook({
        last_assistant_message: '',
      });
      const parsed = JSON.parse(result.stdout);
      expect(parsed).toEqual({ ok: true });
    });

    it('returns {"ok": true} when last_assistant_message is missing', async () => {
      const result = await runHook({});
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
        child.stdin!.write('not valid json {{{');
        child.stdin!.end();
      });
      const parsed = JSON.parse(result.stdout);
      expect(parsed).toEqual({ ok: true });
    });
  });

  describe('missing environment variables (fail open)', () => {
    it('returns {"ok": true} when ANTHROPIC_BASE_URL is missing', async () => {
      const env = { ...process.env } as Record<string, string>;
      delete env.ANTHROPIC_BASE_URL;
      delete env.ANTHROPIC_AUTH_TOKEN;

      const result = await runHook(
        { last_assistant_message: 'A'.repeat(300) },
        { ANTHROPIC_BASE_URL: '', ANTHROPIC_AUTH_TOKEN: '' },
      );
      const parsed = JSON.parse(result.stdout);
      expect(parsed).toEqual({ ok: true });
    });
  });

  describe('session-type env var awareness', () => {
    it('hook source reads ORION_SESSION_TYPE from process.env', async () => {
      // Verify the hook source code references ORION_SESSION_TYPE
      const { readFileSync } = await import('fs');
      const hookSource = readFileSync(HOOK_PATH, 'utf-8');
      expect(hookSource).toContain('ORION_SESSION_TYPE');
    });

    it('hook source reads ORION_ACTIVE_PROJECT_NAME from process.env', async () => {
      const { readFileSync } = await import('fs');
      const hookSource = readFileSync(HOOK_PATH, 'utf-8');
      expect(hookSource).toContain('ORION_ACTIVE_PROJECT_NAME');
    });

    it('hook evaluation prompt includes session type context for project sessions', async () => {
      // Spec 6 (C1) re-anchor: the evaluation prompt moved VERBATIM into
      // hooks/capture-evaluator-core.mjs (the wrapper is a transport-free
      // guard shim; the in-parent TrustedEvaluatorService owns the verdict).
      const { readFileSync } = await import('fs');
      const hookSource = readFileSync(HOOK_PATH, 'utf-8');
      const coreSource = readFileSync(
        HOOK_PATH.replace('capture-evaluator-hook.mjs', 'capture-evaluator-core.mjs'),
        'utf-8',
      );
      // The wrapper still threads session-type context to the core.
      expect(hookSource).toContain('project');
      // The core carries the session-type branching + task-creation prompt.
      expect(coreSource).toContain('project');
      expect(coreSource).toContain('create_task');
    });

    it('hook defaults to ad-hoc when ORION_SESSION_TYPE is not set', async () => {
      const { readFileSync } = await import('fs');
      const hookSource = readFileSync(HOOK_PATH, 'utf-8');
      // Should have a fallback default of 'ad-hoc'
      expect(hookSource).toMatch(/ORION_SESSION_TYPE.*\|\|.*'ad-hoc'/);
    });
  });

  describe('ORION_INTERNAL_ENV_VARS integration', () => {
    it('ORION_SESSION_TYPE is in the env var strip list', async () => {
      // VAL-A2: env strip list moved to config/env-strip.mjs; assert against the
      // exported constant directly instead of regex-scanning handler.mjs source.
      const { ENV_STRIP_LIST } = await import(
        '../../../src-tauri/sidecar/config/env-strip.mjs'
      );
      // Must be in ENV_STRIP_LIST for security
      expect(ENV_STRIP_LIST).toContain('ORION_SESSION_TYPE');
    });

    it('ORION_ACTIVE_PROJECT_NAME is in the env var strip list', async () => {
      // VAL-A2: assert against the exported constant directly.
      const { ENV_STRIP_LIST } = await import(
        '../../../src-tauri/sidecar/config/env-strip.mjs'
      );
      expect(ENV_STRIP_LIST).toContain('ORION_ACTIVE_PROJECT_NAME');
    });

    it('query helper sets ORION_SESSION_TYPE from options', async () => {
      // WFS-handler-decompose TASK-103: env var mutations moved from
      // handler.mjs into ./build-query-context.mjs (Phoenix I1 invariant).
      // The mutation site stays in the query module — check the helper file.
      const { readFileSync } = await import('fs');
      const helperPath = join(
        __dirname,
        '../../../src-tauri/sidecar/query/build-query-context.mjs',
      );
      const helperSource = readFileSync(helperPath, 'utf-8');
      // Helper must mutate process.env (NOT return a fresh env object) so
      // hook subprocesses inherit the value.
      expect(helperSource).toContain('process.env.ORION_SESSION_TYPE');
    });

    it('query helper sets ORION_ACTIVE_PROJECT_NAME from options', async () => {
      // WFS-handler-decompose TASK-103: same I1 invariant — env var
      // mutation lives in build-query-context.mjs.
      const { readFileSync } = await import('fs');
      const helperPath = join(
        __dirname,
        '../../../src-tauri/sidecar/query/build-query-context.mjs',
      );
      const helperSource = readFileSync(helperPath, 'utf-8');
      expect(helperSource).toContain('process.env.ORION_ACTIVE_PROJECT_NAME');
    });
  });

  describe('settings.json integration', () => {
    it('settings.json Stop hook should be type "command" pointing to capture-evaluator-hook.mjs', async () => {
      const { readFileSync } = await import('fs');
      const settingsPath = join(__dirname, '../../../prompts/settings.json');
      const settings = JSON.parse(readFileSync(settingsPath, 'utf-8'));

      const stopHooks = settings.hooks?.Stop;
      expect(stopHooks).toBeDefined();
      expect(stopHooks.length).toBeGreaterThan(0);

      const hook = stopHooks[0].hooks[0];
      expect(hook.type).toBe('command');
      expect(hook.command).toContain('capture-evaluator-hook.mjs');
      expect(hook.timeout).toBe(15);
    });

    it('settings.json should have NO type:"prompt" hooks remaining', async () => {
      const { readFileSync } = await import('fs');
      const settingsPath = join(__dirname, '../../../prompts/settings.json');
      const settings = JSON.parse(readFileSync(settingsPath, 'utf-8'));

      // Walk all hook events and check for type: "prompt"
      const hooks = settings.hooks || {};
      for (const [eventName, hookConfigs] of Object.entries(hooks)) {
        if (!Array.isArray(hookConfigs)) continue;
        for (const config of hookConfigs as Array<{ hooks?: Array<{ type: string }> }>) {
          if (!config.hooks) continue;
          for (const hook of config.hooks) {
            expect(
              hook.type,
              `Hook in ${eventName} should not be type "prompt" (found in settings.json)`,
            ).not.toBe('prompt');
          }
        }
      }
    });
  });
});
