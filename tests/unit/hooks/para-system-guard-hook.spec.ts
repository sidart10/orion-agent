/**
 * Tests for PARA System Guard Hook (PreToolUse)
 *
 * Verifies that the hook:
 * 1. Blocks Write/Edit to protected Orion runtime paths (prompts/agents, prompts/skills, etc.)
 * 2. Blocks Write/Edit to .claude/rules and .claude/settings files
 * 3. Allows Write/Edit to user PARA directories (Projects, Areas, etc.)
 * 4. Allows Write/Edit to vault/.orion/agents/ (user-created agents)
 * 5. Returns empty {} for non-Write/Edit tools
 * 6. Handles missing/invalid input gracefully
 * 7. Always exits 0 (never crashes the hook pipeline)
 */

import { describe, it, expect } from 'vitest';
import { execSync } from 'child_process';
import { join } from 'path';

const PROJECT_ROOT = join(__dirname, '..', '..', '..');
const HOOK_PATH = join(PROJECT_ROOT, 'src-tauri', 'sidecar', 'hooks', 'para-system-guard-hook.mjs');
const projectFile = (...segments: string[]) => join(PROJECT_ROOT, ...segments);

// ---------------------------------------------------------------------------
// Test Utilities
// ---------------------------------------------------------------------------

interface HookResult {
  hookSpecificOutput?: {
    hookEventName: string;
    permissionDecision?: string;
    reason?: string;
    additionalContext?: string;
  };
}

function runHook(input: Record<string, unknown>): HookResult {
  const inputJson = JSON.stringify(input);
  try {
    const stdout = execSync(`echo '${inputJson.replace(/'/g, "'\\''")}' | node ${HOOK_PATH}`, {
      encoding: 'utf-8',
      timeout: 5000,
      env: { ...process.env, HOME: process.env.HOME },
    });
    return JSON.parse(stdout.trim());
  } catch (err: unknown) {
    const error = err as { stdout?: string; stderr?: string };
    if (error.stdout) {
      try { return JSON.parse(error.stdout.trim()); } catch { /* fall through */ }
    }
    throw err;
  }
}

function runHookRaw(rawInput: string): Record<string, unknown> {
  try {
    const stdout = execSync(`echo '${rawInput}' | node ${HOOK_PATH}`, {
      encoding: 'utf-8',
      timeout: 5000,
    });
    return JSON.parse(stdout.trim());
  } catch (err: unknown) {
    const error = err as { stdout?: string; stderr?: string };
    if (error.stdout) {
      try { return JSON.parse(error.stdout.trim()); } catch { /* fall through */ }
    }
    throw err;
  }
}

function makePreToolInput(toolName: string, filePath: string): Record<string, unknown> {
  return {
    hook_event_name: 'PreToolUse',
    tool_name: toolName,
    tool_input: { file_path: filePath },
  };
}

function expectDeny(toolName: string, filePath: string): void {
  const result = runHook(makePreToolInput(toolName, filePath));
  expect(result).toHaveProperty('hookSpecificOutput');
  expect(result.hookSpecificOutput).toHaveProperty('hookEventName', 'PreToolUse');
  expect(result.hookSpecificOutput).toHaveProperty('permissionDecision', 'deny');
  expect(result.hookSpecificOutput!.reason).toBeTruthy();
}

function expectAllow(toolName: string, filePath: string): void {
  const result = runHook(makePreToolInput(toolName, filePath));
  expect(result).toEqual({});
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('PARA System Guard Hook', () => {
  // -----------------------------------------------------------------------
  // Blocked paths — prompts/ runtime directories
  // -----------------------------------------------------------------------
  describe('blocks writes to protected prompts/ paths', () => {
    it('blocks Write to prompts/agents/', () => {
      expectDeny('Write', projectFile('prompts', 'agents', 'planner.md'));
    });

    it('blocks Edit to prompts/agents/', () => {
      expectDeny('Edit', projectFile('prompts', 'agents', 'reviewer.md'));
    });

    it('blocks Write to prompts/skills/', () => {
      expectDeny('Write', projectFile('prompts', 'skills', 'brainstorm', 'SKILL.md'));
    });

    it('blocks Edit to prompts/skills/', () => {
      expectDeny('Edit', projectFile('prompts', 'skills', 'memory-capture', 'SKILL.md'));
    });

    it('blocks Write to prompts/system/', () => {
      expectDeny('Write', projectFile('prompts', 'system', '01-soul.md'));
    });

    it('blocks Edit to prompts/system/', () => {
      expectDeny('Edit', projectFile('prompts', 'system', '05-memory.md'));
    });

    it('blocks Write to prompts/system-reminders/', () => {
      expectDeny('Write', projectFile('prompts', 'system-reminders', 'media-generation.md'));
    });

    it('blocks Edit to prompts/system-reminders/', () => {
      expectDeny('Edit', projectFile('prompts', 'system-reminders', 'feature-discovery.md'));
    });

    it('blocks Write to prompts/settings.json', () => {
      expectDeny('Write', projectFile('prompts', 'settings.json'));
    });

    it('blocks Edit to prompts/settings.json', () => {
      expectDeny('Edit', projectFile('prompts', 'settings.json'));
    });
  });

  // -----------------------------------------------------------------------
  // Blocked paths — .claude/ config directories
  // -----------------------------------------------------------------------
  describe('blocks writes to .claude/ config paths', () => {
    it('blocks Write to .claude/rules/', () => {
      expectDeny('Write', projectFile('.claude', 'rules', 'my-rule.md'));
    });

    it('blocks Edit to .claude/rules/', () => {
      expectDeny('Edit', projectFile('.claude', 'rules', 'sdk-ipc-naming-convention.md'));
    });

    it('blocks Write to .claude/settings.json', () => {
      expectDeny('Write', projectFile('.claude', 'settings.json'));
    });

    it('blocks Edit to .claude/settings.json', () => {
      expectDeny('Edit', projectFile('.claude', 'settings.json'));
    });

    it('blocks Write to .claude/settings.orion.json', () => {
      expectDeny('Write', projectFile('.claude', 'settings.orion.json'));
    });
  });

  // -----------------------------------------------------------------------
  // Allowed paths — user PARA directories
  // -----------------------------------------------------------------------
  describe('allows writes to user PARA directories', () => {
    it('allows Write to Projects/', () => {
      expectAllow('Write', '/Users/example/Orion/vaults/abc123/Projects/my-app/README.md');
    });

    it('allows Write to Areas/', () => {
      expectAllow('Write', '/Users/example/Orion/vaults/abc123/Areas/health/_meta.yaml');
    });

    it('allows Write to Resources/', () => {
      expectAllow('Write', '/Users/example/Orion/vaults/abc123/Resources/notes/idea.md');
    });

    it('allows Write to Inbox/', () => {
      expectAllow('Write', '/Users/example/Orion/vaults/abc123/Inbox/quick-note.md');
    });

    it('allows Edit to user project files', () => {
      expectAllow('Edit', '/Users/example/Orion/vaults/abc123/Projects/my-app/src/index.ts');
    });
  });

  // -----------------------------------------------------------------------
  // Exception: vault/.orion/agents/ (user-created agents)
  // -----------------------------------------------------------------------
  describe('allows writes to vault/.orion/agents/ (user-created agents)', () => {
    it('allows Write to vault .orion/agents/', () => {
      expectAllow('Write', '/Users/example/Orion/vaults/abc123/.orion/agents/my-custom-agent.md');
    });

    it('allows Edit to vault .orion/agents/', () => {
      expectAllow('Edit', '/Users/example/Orion/vaults/abc123/.orion/agents/helper.md');
    });
  });

  // -----------------------------------------------------------------------
  // Non-Write/Edit tools should pass through
  // -----------------------------------------------------------------------
  describe('passes through non-Write/Edit tools', () => {
    it('passes through Read tool', () => {
      const result = runHook({
        hook_event_name: 'PreToolUse',
        tool_name: 'Read',
        tool_input: { file_path: projectFile('prompts', 'agents', 'planner.md') },
      });
      expect(result).toEqual({});
    });

    it('passes through Bash tool', () => {
      const result = runHook({
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_input: { command: 'cat prompts/agents/planner.md' },
      });
      expect(result).toEqual({});
    });

    it('passes through Glob tool', () => {
      const result = runHook({
        hook_event_name: 'PreToolUse',
        tool_name: 'Glob',
        tool_input: { pattern: '**/*.md' },
      });
      expect(result).toEqual({});
    });
  });

  // -----------------------------------------------------------------------
  // Output format
  // -----------------------------------------------------------------------
  describe('output format', () => {
    it('deny output includes hookEventName, permissionDecision, and reason', () => {
      const result = runHook(makePreToolInput('Write', projectFile('prompts', 'agents', 'test.md')));
      expect(result.hookSpecificOutput).toHaveProperty('hookEventName', 'PreToolUse');
      expect(result.hookSpecificOutput).toHaveProperty('permissionDecision', 'deny');
      expect(typeof result.hookSpecificOutput!.reason).toBe('string');
      expect(result.hookSpecificOutput!.reason!.length).toBeGreaterThan(0);
    });

    it('deny reason mentions the protected path', () => {
      const result = runHook(makePreToolInput('Write', projectFile('prompts', 'skills', 'brainstorm', 'SKILL.md')));
      expect(result.hookSpecificOutput!.reason).toMatch(/prompts\/skills/);
    });
  });

  // -----------------------------------------------------------------------
  // Edge cases
  // -----------------------------------------------------------------------
  describe('edge cases', () => {
    it('returns {} for missing tool_input', () => {
      const result = runHook({ hook_event_name: 'PreToolUse', tool_name: 'Write' });
      expect(result).toEqual({});
    });

    it('returns {} for missing file_path', () => {
      const result = runHook({
        hook_event_name: 'PreToolUse',
        tool_name: 'Write',
        tool_input: { content: 'hello' },
      });
      expect(result).toEqual({});
    });

    it('returns {} for empty file_path', () => {
      const result = runHook(makePreToolInput('Write', ''));
      expect(result).toEqual({});
    });

    it('returns {} for invalid JSON input', () => {
      const result = runHookRaw('not valid json');
      expect(result).toEqual({});
    });

    it('returns {} for empty JSON object', () => {
      const result = runHook({});
      expect(result).toEqual({});
    });

    it('returns {} when tool_name is missing', () => {
      const result = runHook({
        hook_event_name: 'PreToolUse',
        tool_input: { file_path: '/foo/prompts/agents/x.md' },
      });
      expect(result).toEqual({});
    });
  });

  // -----------------------------------------------------------------------
  // Performance
  // -----------------------------------------------------------------------
  describe('performance', () => {
    it('completes within 2000ms (process spawn overhead included)', () => {
      const start = Date.now();
      runHook(makePreToolInput('Write', '/app/prompts/agents/test.md'));
      const elapsed = Date.now() - start;
      expect(elapsed).toBeLessThan(2000);
    });
  });
});
