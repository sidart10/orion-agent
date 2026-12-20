// @vitest-environment node
/**
 * Env Isolation Hook Tests
 *
 * These tests verify:
 * - createEnvIsolationHook() returns a PreToolUse hook config for 'Bash' tools
 * - The hook prepends `unset VAR1 VAR2 ... 2>/dev/null\n` to bash commands
 * - Non-bash / missing commands pass through unchanged
 * - All 17 ORION_INTERNAL_ENV_VARS appear in the unset prefix
 * - The hook returns permissionDecision: 'allow' with updatedInput
 * - Regression: all config.rs env vars are stripped, subprocess-needed vars are NOT
 */

import { describe, it, expect } from 'vitest';

// Import from handler.mjs - these exports do NOT exist yet (RED phase)
import {
  createEnvIsolationHook,
  ORION_INTERNAL_ENV_VARS,
} from '../../../src-tauri/sidecar/query/handler.mjs';

// =============================================================================
// Constants
// =============================================================================

/**
 * The expected list of environment variables that should be stripped.
 * This mirrors what the implementation WILL define.
 */
const EXPECTED_ENV_VARS = [
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  'LANGFUSE_PUBLIC_KEY',
  'LANGFUSE_SECRET_KEY',
  'LANGFUSE_BASE_URL',
  'DEVICE_ID',
  'ORION_DB_PATH',
  'ORION_CRON_JOB',
  'CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING',
  'GEMINI_API_KEY',
  'ORION_ACTIVE_PROJECT_DIR',
  'ORION_APP_DATA_DIR',
];

// =============================================================================
// Tests
// =============================================================================

describe('ORION_INTERNAL_ENV_VARS constant', () => {
  it('should export ORION_INTERNAL_ENV_VARS as an array', () => {
    expect(Array.isArray(ORION_INTERNAL_ENV_VARS)).toBe(true);
  });

  it('should contain at least 21 environment variable names', () => {
    expect(ORION_INTERNAL_ENV_VARS.length).toBeGreaterThanOrEqual(21);
  });

  it('should include all expected Anthropic variables', () => {
    expect(ORION_INTERNAL_ENV_VARS).toContain('ANTHROPIC_BASE_URL');
    expect(ORION_INTERNAL_ENV_VARS).toContain('ANTHROPIC_AUTH_TOKEN');
    expect(ORION_INTERNAL_ENV_VARS).toContain('ANTHROPIC_API_KEY');
  });

  it('should include all expected Langfuse variables', () => {
    expect(ORION_INTERNAL_ENV_VARS).toContain('LANGFUSE_PUBLIC_KEY');
    expect(ORION_INTERNAL_ENV_VARS).toContain('LANGFUSE_SECRET_KEY');
    expect(ORION_INTERNAL_ENV_VARS).toContain('LANGFUSE_BASE_URL');
  });

  it('should include all expected Orion-internal variables', () => {
    expect(ORION_INTERNAL_ENV_VARS).toContain('DEVICE_ID');
    expect(ORION_INTERNAL_ENV_VARS).toContain('ORION_DB_PATH');
    expect(ORION_INTERNAL_ENV_VARS).toContain('ORION_CRON_JOB');
    expect(ORION_INTERNAL_ENV_VARS).toContain('CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING');
  });

  it('should include session-specific project dir', () => {
    expect(ORION_INTERNAL_ENV_VARS).toContain('ORION_ACTIVE_PROJECT_DIR');
  });

  it('should include app data dir', () => {
    expect(ORION_INTERNAL_ENV_VARS).toContain('ORION_APP_DATA_DIR');
  });

  it('should include Gemini API key', () => {
    expect(ORION_INTERNAL_ENV_VARS).toContain('GEMINI_API_KEY');
  });

  it('should strip all env vars set by config.rs (regression test)', () => {
    // Cross-reference: every env var set in config.rs that is Orion-internal
    // should appear in ORION_INTERNAL_ENV_VARS
    const configRsVars = [
      'ANTHROPIC_BASE_URL',
      'ANTHROPIC_AUTH_TOKEN',
      'ANTHROPIC_API_KEY',
      'LANGFUSE_PUBLIC_KEY',
      'LANGFUSE_SECRET_KEY',
      'LANGFUSE_BASE_URL',
      'DEVICE_ID',
      'ORION_DB_PATH',
      'ORION_CRON_JOB',
      'CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING',
      'GEMINI_API_KEY',
      'ORION_PROXY_URL',
      'ORION_APP_DATA_DIR',
      'ORION_ACTIVE_PROJECT_DIR',
      'FIREBASE_UID',
      'FIREBASE_EMAIL',
      'FIREBASE_TOKEN',
    ];

    // These are explicitly excluded (needed by subprocesses):
    const excludedVars = [
      'CLAUDE_PROJECT_DIR',
      'ORION_UV_PATH',
      'PATH',
      'UV_PYTHON_INSTALL_DIR',
      'UV_CACHE_DIR',
      'UV_PYTHON_PREFERENCE',
      'UV_PYTHON_DOWNLOADS',
      'UV_NO_CONFIG',
      'UV_LINK_MODE',
    ];

    for (const v of configRsVars) {
      expect(ORION_INTERNAL_ENV_VARS, `Expected ${v} to be in strip list`).toContain(v);
    }
    for (const v of excludedVars) {
      expect(ORION_INTERNAL_ENV_VARS, `Expected ${v} to NOT be in strip list`).not.toContain(v);
    }
  });
});

describe('createEnvIsolationHook', () => {
  it('should be a function', () => {
    expect(typeof createEnvIsolationHook).toBe('function');
  });

  it('should return an object with matcher set to "Bash"', () => {
    const hook = createEnvIsolationHook();
    expect(hook.matcher).toBe('Bash');
  });

  it('should return an object with a hooks array', () => {
    const hook = createEnvIsolationHook();
    expect(Array.isArray(hook.hooks)).toBe(true);
    expect(hook.hooks.length).toBeGreaterThan(0);
  });

  describe('hook function behavior', () => {
    it('should prepend unset to a bash command', async () => {
      const hook = createEnvIsolationHook();
      const hookFn = hook.hooks[0];

      const result = await hookFn({
        tool_input: { command: 'pip install requests' },
      });

      expect(result).toHaveProperty('hookSpecificOutput');
      const output = result.hookSpecificOutput!;
      expect(output.hookEventName).toBe('PreToolUse');
      expect(output.permissionDecision).toBe('allow');
      expect(output.updatedInput).toHaveProperty('command');

      // The command should start with unset ... 2>/dev/null
      const updatedCommand = output.updatedInput.command;
      expect(updatedCommand).toMatch(/^unset .+ 2>\/dev\/null(?: \|\| true)?\n/);
    });

    it('should preserve the original command after the unset prefix', async () => {
      const hook = createEnvIsolationHook();
      const hookFn = hook.hooks[0];
      const originalCommand = 'pip install requests';

      const result = await hookFn({
        tool_input: { command: originalCommand },
      });

      const updatedCommand = result.hookSpecificOutput!.updatedInput.command;
      expect(updatedCommand).toContain(originalCommand);
      // The original command should appear after the unset line
      expect(updatedCommand.endsWith(originalCommand)).toBe(true);
    });

    it('should include all 17 ORION_INTERNAL_ENV_VARS in the unset command', async () => {
      const hook = createEnvIsolationHook();
      const hookFn = hook.hooks[0];

      const result = await hookFn({
        tool_input: { command: 'echo hello' },
      });

      const updatedCommand = result.hookSpecificOutput!.updatedInput.command;
      // Extract the unset line (first line)
      const unsetLine = updatedCommand.split('\n')[0];

      for (const envVar of EXPECTED_ENV_VARS) {
        expect(unsetLine).toContain(envVar);
      }
    });

    it('should return empty object when command is undefined', async () => {
      const hook = createEnvIsolationHook();
      const hookFn = hook.hooks[0];

      const result = await hookFn({
        tool_input: {},
      });

      // No modification needed - return empty object
      expect(result).toEqual({});
    });

    it('should return empty object when command is null', async () => {
      const hook = createEnvIsolationHook();
      const hookFn = hook.hooks[0];

      const result = await hookFn({
        tool_input: { command: null },
      });

      expect(result).toEqual({});
    });

    it('should return empty object when command is empty string', async () => {
      const hook = createEnvIsolationHook();
      const hookFn = hook.hooks[0];

      const result = await hookFn({
        tool_input: { command: '' },
      });

      expect(result).toEqual({});
    });

    it('should return permissionDecision: allow', async () => {
      const hook = createEnvIsolationHook();
      const hookFn = hook.hooks[0];

      const result = await hookFn({
        tool_input: { command: 'ls -la' },
      });

      expect(result.hookSpecificOutput!.permissionDecision).toBe('allow');
    });

    it('should handle commands with special characters (quotes, pipes)', async () => {
      const hook = createEnvIsolationHook();
      const hookFn = hook.hooks[0];
      const specialCommand = `echo "hello world" | grep 'hello' && cat foo.txt`;

      const result = await hookFn({
        tool_input: { command: specialCommand },
      });

      const updatedCommand = result.hookSpecificOutput!.updatedInput.command;
      expect(updatedCommand).toContain(specialCommand);
      expect(updatedCommand).toMatch(/^unset .+ 2>\/dev\/null(?: \|\| true)?\n/);
    });

    it('should handle commands with heredocs', async () => {
      const hook = createEnvIsolationHook();
      const hookFn = hook.hooks[0];
      const heredocCommand = `cat <<'EOF'\nhello world\nEOF`;

      const result = await hookFn({
        tool_input: { command: heredocCommand },
      });

      const updatedCommand = result.hookSpecificOutput!.updatedInput.command;
      expect(updatedCommand).toContain(heredocCommand);
    });

    it('should be stateless across multiple invocations', async () => {
      const hook = createEnvIsolationHook();
      const hookFn = hook.hooks[0];

      const result1 = await hookFn({
        tool_input: { command: 'command-one' },
      });
      const result2 = await hookFn({
        tool_input: { command: 'command-two' },
      });

      // Extract unset lines from both results
      const unsetLine1 = result1.hookSpecificOutput!.updatedInput.command.split('\n')[0];
      const unsetLine2 = result2.hookSpecificOutput!.updatedInput.command.split('\n')[0];

      // The unset prefix should be identical (stateless)
      expect(unsetLine1).toBe(unsetLine2);

      // But the full commands should differ (different originals)
      expect(result1.hookSpecificOutput!.updatedInput.command).toContain('command-one');
      expect(result2.hookSpecificOutput!.updatedInput.command).toContain('command-two');
      expect(result1.hookSpecificOutput!.updatedInput.command).not.toContain('command-two');
    });

    it('should produce an unset line with proper format: unset VAR1 VAR2 ... 2>/dev/null', async () => {
      const hook = createEnvIsolationHook();
      const hookFn = hook.hooks[0];

      const result = await hookFn({
        tool_input: { command: 'whoami' },
      });

      const updatedCommand = result.hookSpecificOutput!.updatedInput.command;
      const unsetLine = updatedCommand.split('\n')[0];

      // Should start with 'unset '
      expect(unsetLine.startsWith('unset ')).toBe(true);
      // Should end with ' 2>/dev/null' or ' 2>/dev/null || true'
      expect(unsetLine.endsWith(' 2>/dev/null') || unsetLine.endsWith(' 2>/dev/null || true')).toBe(
        true,
      );
      // Should have space-separated var names between 'unset ' and ' 2>/dev/null'
      const varsPart = unsetLine.slice('unset '.length, unsetLine.indexOf(' 2>/dev/null'));
      const vars = varsPart.split(' ').filter(Boolean);
      expect(vars.length).toBeGreaterThanOrEqual(21);
    });
  });

  describe('prefix-matched dynamic secrets (ORION_CONNECTOR_*)', () => {
    it('includes ORION_CONNECTOR_* vars from process.env in the unset prefix', async () => {
      process.env.ORION_CONNECTOR_TESTFIXTURE = 'fake-secret';
      process.env.ORION_CONNECTOR_MCP_TESTFIXTURE = 'fake-secret-2';
      try {
        const hook = createEnvIsolationHook();
        const hookFn = hook.hooks[0];
        const result = await hookFn({ tool_input: { command: 'echo hi' } });
        const unsetLine = result.hookSpecificOutput!.updatedInput.command.split('\n')[0];
        expect(unsetLine).toContain('ORION_CONNECTOR_TESTFIXTURE');
        expect(unsetLine).toContain('ORION_CONNECTOR_MCP_TESTFIXTURE');
      } finally {
        delete process.env.ORION_CONNECTOR_TESTFIXTURE;
        delete process.env.ORION_CONNECTOR_MCP_TESTFIXTURE;
      }
    });
  });
});
