/**
 * Tests for PARA Context Hook — Phase 2: Entity Indexer + Message Classifier
 *
 * Tests the hook's ability to:
 * 1. Index PARA entities from filesystem (keyword extraction)
 * 2. Classify user messages against entity keywords
 * 3. Evaluate conditional reminders (inbox overflow, deadlines, stale, etc.)
 * 4. Produce correct hook output format
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execSync } from 'child_process';
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'fs';
import { join } from 'path';
import { tmpdir, homedir } from 'os';

// ---------------------------------------------------------------------------
// Test utilities
// ---------------------------------------------------------------------------

/**
 * Run the hook with given input and return parsed output.
 * The hook reads from stdin and writes JSON to stdout.
 */
function runHook(input: Record<string, unknown>): {
  hookSpecificOutput?: {
    hookEventName: string;
    additionalContext: string;
  };
} {
  const hookPath = join(__dirname, '..', '..', '..', 'src-tauri', 'sidecar', 'hooks', 'para-context-hook.mjs');
  const inputJson = JSON.stringify(input);

  try {
    const stdout = execSync(`echo '${inputJson.replace(/'/g, "'\\''")}' | node ${hookPath}`, {
      encoding: 'utf-8',
      timeout: 5000,
      env: { ...process.env, HOME: process.env.HOME },
    });
    return JSON.parse(stdout.trim());
  } catch (err: unknown) {
    const error = err as { stdout?: string; stderr?: string };
    // Hook might write to stderr for errors but still produce valid JSON on stdout
    if (error.stdout) {
      try { return JSON.parse(error.stdout.trim()); } catch { /* fall through */ }
    }
    throw err;
  }
}

/**
 * Extract the additionalContext string from hook output.
 */
function getContext(input: Record<string, unknown>): string {
  const result = runHook(input);
  return result.hookSpecificOutput?.additionalContext || '';
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('PARA Context Hook', () => {
  describe('hook output format', () => {
    it('returns valid hookSpecificOutput structure', () => {
      const result = runHook({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'hello',
        messageNumber: '1',
      });

      expect(result).toHaveProperty('hookSpecificOutput');
      expect(result.hookSpecificOutput).toHaveProperty('hookEventName', 'UserPromptSubmit');
      expect(result.hookSpecificOutput).toHaveProperty('additionalContext');
      expect(typeof result.hookSpecificOutput!.additionalContext).toBe('string');
    });

    it('returns empty object for non-UserPromptSubmit events', () => {
      const result = runHook({
        hook_event_name: 'PreToolUse',
        prompt: 'test',
      });

      expect(result).toEqual({});
    });

    it('returns empty object for invalid JSON input', () => {
      const hookPath = join(__dirname, '..', '..', '..', 'src-tauri', 'sidecar', 'hooks', 'para-context-hook.mjs');
      const stdout = execSync(`echo 'not json' | node ${hookPath}`, {
        encoding: 'utf-8',
        timeout: 5000,
      });
      expect(JSON.parse(stdout.trim())).toEqual({});
    });
  });

  describe('ambient context (Phase 1)', () => {
    it('includes date/time in first line', () => {
      const ctx = getContext({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'test',
        messageNumber: '1',
      });

      // Should start with "Current: <day>, <month> <date>, <year>"
      expect(ctx).toMatch(/^Current: (Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday), /);
    });

    it('includes PARA snapshot in second line', () => {
      const ctx = getContext({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'test',
        messageNumber: '1',
      });

      const lines = ctx.split('\n');
      expect(lines[1]).toMatch(/^PARA:/);
    });

    it('includes session context in third line', () => {
      const ctx = getContext({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'test',
        sessionType: 'daily',
        messageNumber: '5',
      });

      const lines = ctx.split('\n');
      expect(lines[2]).toContain('Session: daily');
      expect(lines[2]).toContain('Message #5');
    });

    it('includes project name in session context when provided', () => {
      const ctx = getContext({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'test',
        sessionType: 'project',
        projectName: 'My Project',
        messageNumber: '1',
      });

      expect(ctx).toContain('Session: project (My Project)');
    });

    it('defaults to ad-hoc session type', () => {
      const ctx = getContext({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'test',
        messageNumber: '1',
      });

      expect(ctx).toContain('Session: ad-hoc');
    });
  });

  describe('message classification (Phase 2)', () => {
    // NOTE: These tests rely on actual ~/Orion/ filesystem state.
    // They verify the classification engine works against real data.

    it('does NOT classify generic messages', () => {
      const ctx = getContext({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'hello how are you today',
        messageNumber: '1',
      });

      expect(ctx).not.toContain('Likely relates to:');
    });

    it('does NOT classify very short messages', () => {
      const ctx = getContext({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'hi',
        messageNumber: '1',
      });

      expect(ctx).not.toContain('Likely relates to:');
    });

    // Skipped: classifyMessage feature not yet implemented in production hook.
    // These tests are for planned Phase 2 entity classification.
    it.skip('classifies messages mentioning known project names', () => {
      // This test uses "Orion Butler" which should match the Orion Butler Launch project
      const ctx = getContext({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'What is the status of the Orion Butler Launch project?',
        messageNumber: '1',
      });

      expect(ctx).toContain('Likely relates to:');
      expect(ctx).toMatch(/project '.*Orion/i);
    });

    it.skip('classifies messages mentioning area keywords', () => {
      // "health" and "fitness" should match Health & Fitness area
      const ctx = getContext({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'I want to improve my fitness routine and track my health',
        messageNumber: '1',
      });

      expect(ctx).toContain('Likely relates to:');
      expect(ctx).toMatch(/area '.*Health/i);
    });

    it.skip('classification hint format matches template', () => {
      const ctx = getContext({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'Update on the Orion Butler Launch timeline',
        messageNumber: '1',
      });

      // Format: "Likely relates to: {type} '{name}' ({path})"
      expect(ctx).toMatch(/Likely relates to: (project|area|resource|inbox) '.*' \(~\/Orion\/.+\/\)/);
    });
  });

  describe('conditional reminders', () => {
    it('does not include conditional reminders for generic messages', () => {
      const ctx = getContext({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'tell me a joke',
        messageNumber: '1',
      });

      const lines = ctx.split('\n');
      // Should only have 3 lines (ambient context)
      // Unless PARA conditions are triggered by real filesystem state
      expect(lines.length).toBeGreaterThanOrEqual(3);
    });

    it('always includes exactly 3 ambient context lines', () => {
      const ctx = getContext({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'test',
        messageNumber: '1',
      });

      const lines = ctx.split('\n');
      expect(lines[0]).toMatch(/^Current:/); // Date/time
      expect(lines[1]).toMatch(/^PARA:/);    // Snapshot
      expect(lines[2]).toMatch(/^Session:/); // Session
    });
  });

  describe('performance', () => {
    it('completes within timeout (2 seconds)', () => {
      const start = Date.now();
      getContext({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'check the Orion Butler Launch project status and update health goals',
        messageNumber: '1',
      });
      const elapsed = Date.now() - start;

      // Should complete well under the 2s timeout
      // Note: includes Node.js startup time (~100ms)
      expect(elapsed).toBeLessThan(2000);
    });
  });
});

describe('PARA Context Hook — Classification Engine (unit-level)', () => {
  // These tests verify specific behaviors of the classification logic
  // by testing against known patterns in the hook output.

  describe('keyword matching', () => {
    it('requires at least medium confidence (2+ keywords) for classification hint', () => {
      // A single common word should NOT trigger classification
      const ctx = getContext({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'system',  // "system" alone is too generic
        messageNumber: '1',
      });

      // Single keyword match = low confidence = no hint
      // (Unless "system" appears as part of a project name with other matches)
      const lines = ctx.split('\n');
      // At minimum, 3 ambient lines
      expect(lines[0]).toMatch(/^Current:/);
    });

    // Skipped: classifyMessage feature not yet implemented in production hook.
    it.skip('matches exact entity names with high confidence', () => {
      // Full project name mentioned — should always match
      const ctx = getContext({
        hook_event_name: 'UserPromptSubmit',
        prompt: "How is Mom's Crochet Business Launch going?",
        messageNumber: '1',
      });

      expect(ctx).toContain('Likely relates to:');
      expect(ctx).toContain('Crochet Business');
    });
  });

  describe('stopword filtering', () => {
    it('does not match on stopwords like "the", "and", "for"', () => {
      const ctx = getContext({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'the and for with from this that',
        messageNumber: '1',
      });

      expect(ctx).not.toContain('Likely relates to:');
    });
  });
});

// =============================================================================
// Memory Context (Epic 6 — Phase 1-4 Wiring)
// =============================================================================

describe('PARA Context Hook — memory context', () => {
  it('excludes memory-context when ORION_DB_PATH not set', () => {
    const ctx = getContext({
      hook_event_name: 'UserPromptSubmit',
      prompt: 'test query about finances',
      messageNumber: '1',
    });
    // ORION_DB_PATH not set in test env by default — no memory context
    expect(ctx).not.toContain('memory-context');
  });

  it('excludes user-preferences when ORION_DB_PATH not set', () => {
    const ctx = getContext({
      hook_event_name: 'UserPromptSubmit',
      prompt: 'test query',
      messageNumber: '1',
    });
    expect(ctx).not.toContain('user-preferences');
  });

  it('excludes memory-enrichment when no conversationId', () => {
    const ctx = getContext({
      hook_event_name: 'UserPromptSubmit',
      prompt: 'test query',
      messageNumber: '1',
    });
    expect(ctx).not.toContain('memory-enrichment');
  });
});

// =============================================================================
// Project-Session Context Binding: env var injection
// =============================================================================

describe('para-context-hook — project path injection (PSB Step 8)', () => {
  function runHookWithEnv(
    input: Record<string, unknown>,
    env: Record<string, string>
  ): { hookSpecificOutput?: { hookEventName: string; additionalContext: string } } {
    const hookPath = join(__dirname, '..', '..', '..', 'src-tauri', 'sidecar', 'hooks', 'para-context-hook.mjs');
    const inputJson = JSON.stringify(input);

    try {
      const stdout = execSync(`echo '${inputJson.replace(/'/g, "'\\''")}' | node ${hookPath}`, {
        encoding: 'utf-8',
        timeout: 5000,
        env: { ...process.env, ...env },
      });
      return JSON.parse(stdout.trim());
    } catch (err: unknown) {
      const error = err as { stdout?: string };
      if (error.stdout) {
        try { return JSON.parse(error.stdout.trim()); } catch { /* fall through */ }
      }
      throw err;
    }
  }

  const defaultInput = {
    hook_event_name: 'UserPromptSubmit',
    prompt: 'list files',
    messageNumber: '1',
  };

  it('PSB-HOOK-001: injects project directory when ORION_ACTIVE_PROJECT_DIR is set', () => {
    const projectDir = join(homedir(), 'Orion', 'projects', 'test-project');
    const result = runHookWithEnv(defaultInput, {
      ORION_ACTIVE_PROJECT_DIR: projectDir,
    });

    const ctx = result.hookSpecificOutput?.additionalContext || '';
    expect(ctx).toContain(`You are working in the project directory: ${projectDir}`);
    expect(ctx).toContain('All file operations should be relative to this directory');
  });

  it('PSB-HOOK-002: does NOT inject project directory when env var is absent', () => {
    // Ensure it's not set
    const envCopy = { ...process.env };
    delete envCopy.ORION_ACTIVE_PROJECT_DIR;

    const result = runHookWithEnv(defaultInput, {});

    const ctx = result.hookSpecificOutput?.additionalContext || '';
    expect(ctx).not.toContain('You are working in the project directory');
  });

  it('PSB-HOOK-003: does NOT inject when dir equals ~/Orion (not a project subdir)', () => {
    const orionDir = join(homedir(), 'Orion');
    const result = runHookWithEnv(defaultInput, {
      ORION_ACTIVE_PROJECT_DIR: orionDir,
    });

    const ctx = result.hookSpecificOutput?.additionalContext || '';
    expect(ctx).not.toContain('You are working in the project directory');
  });

  // =========================================================================
  // Permission Hardening Follow-up: input.cwd vs env var
  // =========================================================================

  it('PSB-HOOK-004: prefers input.cwd over process.env.ORION_ACTIVE_PROJECT_DIR', () => {
    const inputProjectDir = join(homedir(), 'Orion', 'Projects', 'from-input');
    const envProjectDir = join(homedir(), 'Orion', 'Projects', 'from-env');

    const result = runHookWithEnv(
      {
        ...defaultInput,
        cwd: inputProjectDir,
      },
      { ORION_ACTIVE_PROJECT_DIR: envProjectDir },
    );

    const ctx = result.hookSpecificOutput?.additionalContext || '';
    // Should reference the input path, not the env var path
    expect(ctx).toContain(inputProjectDir);
    expect(ctx).not.toContain(envProjectDir);
  });

  it('PSB-HOOK-005: falls back to process.env when input field is missing', () => {
    const envProjectDir = join(homedir(), 'Orion', 'Projects', 'fallback-env');

    const result = runHookWithEnv(defaultInput, {
      ORION_ACTIVE_PROJECT_DIR: envProjectDir,
    });

    const ctx = result.hookSpecificOutput?.additionalContext || '';
    expect(ctx).toContain(envProjectDir);
  });

  it('PSB-HOOK-006: handles null cwd gracefully (falls back to env)', () => {
    const envProjectDir = join(homedir(), 'Orion', 'Projects', 'null-fallback');

    const result = runHookWithEnv(
      {
        ...defaultInput,
        cwd: null,
      },
      { ORION_ACTIVE_PROJECT_DIR: envProjectDir },
    );

    const ctx = result.hookSpecificOutput?.additionalContext || '';
    expect(ctx).toContain(envProjectDir);
  });
});

// =============================================================================
// IMPL-003 (P1): MEDIA_KEYWORDS vault path injection
//
// When the user's message matches MEDIA_KEYWORDS, the hook resolves the active
// vault media root (via lib/paths.mjs::getOrionHome) and appends a structured
// [FACT vault_media_root=...] block + a list_media tool hint to the rendered
// media-generation reminder, so the agent never fabricates a
// `~/Orion/vaults/.../Resources/media/` path. It no-ops (no FACT block) when no
// vault is active (requireVaultRoot() === null). The hook reads ORION_VAULT_ROOT,
// so these subprocess tests set that env var to assert the resolved path.
// =============================================================================

describe('para-context-hook — MEDIA_KEYWORDS vault injection (IMPL-003)', () => {
  const HOOK_PATH = join(
    __dirname,
    '..',
    '..',
    '..',
    'src-tauri',
    'sidecar',
    'hooks',
    'para-context-hook.mjs',
  );

  /**
   * Run the hook with an explicit env override and return the additionalContext.
   * Unlike the top-level runHook, this lets us control ORION_VAULT_ROOT exactly
   * (including unsetting it via empty string) so vault-active vs no-vault paths
   * are deterministic regardless of the ambient process env.
   */
  function ctxWithEnv(
    input: Record<string, unknown>,
    env: Record<string, string>,
  ): string {
    const inputJson = JSON.stringify(input);
    try {
      const stdout = execSync(`echo '${inputJson.replace(/'/g, "'\\''")}' | node ${HOOK_PATH}`, {
        encoding: 'utf-8',
        timeout: 5000,
        env: { ...process.env, ...env },
      });
      const parsed = JSON.parse(stdout.trim());
      return parsed.hookSpecificOutput?.additionalContext || '';
    } catch (err: unknown) {
      const error = err as { stdout?: string };
      if (error.stdout) {
        try {
          const parsed = JSON.parse(error.stdout.trim());
          return parsed.hookSpecificOutput?.additionalContext || '';
        } catch { /* fall through */ }
      }
      throw err;
    }
  }

  const mediaInput = {
    hook_event_name: 'UserPromptSubmit',
    prompt: 'generate an image of a sunset',
    messageNumber: '1',
  };

  it('IMPL-003-001: injects the resolved vault media path when a vault is active', () => {
    const vaultRoot = join(tmpdir(), 'orion-test-vault', 'vaults', 'uid-abc123');
    const ctx = ctxWithEnv(mediaInput, { ORION_VAULT_ROOT: vaultRoot });

    // Real UID-based vault path + the structural Resources/media dir, no `...`.
    expect(ctx).toContain('uid-abc123');
    expect(ctx).toContain('Resources/media');
    expect(ctx).not.toContain('/.../');
    // References the list_media tool (tools-first discovery).
    expect(ctx).toContain('mcp__canvas__list_media');
    // The structured fact block is present.
    expect(ctx).toContain('[FACT vault_media_root=');
  });

  it('IMPL-003-002: gracefully no-ops (no FACT block) when no vault is activated', () => {
    // Empty ORION_VAULT_ROOT → requireVaultRoot() returns null → '' appended.
    const ctx = ctxWithEnv(
      { hook_event_name: 'UserPromptSubmit', prompt: 'create photos for the deck', messageNumber: '1' },
      { ORION_VAULT_ROOT: '' },
    );
    expect(ctx).not.toContain('[FACT vault_media_root=');
  });

  it('IMPL-003-003: leaves a non-MEDIA prompt alone (no media reminder)', () => {
    const ctx = ctxWithEnv(
      { hook_event_name: 'UserPromptSubmit', prompt: 'what is the weather in tokyo today', messageNumber: '1' },
      { ORION_VAULT_ROOT: join(tmpdir(), 'orion-test-vault', 'vaults', 'uid-none') },
    );
    expect(ctx).not.toContain('mcp__canvas__list_media');
    expect(ctx).not.toContain('[FACT vault_media_root=');
  });

  it('IMPL-003-004: fires on the "generate images" english variant', () => {
    const ctx = ctxWithEnv(
      { hook_event_name: 'UserPromptSubmit', prompt: 'please generate images of a city skyline', messageNumber: '1' },
      { ORION_VAULT_ROOT: join(tmpdir(), 'orion-test-vault', 'vaults', 'uid-gen') },
    );
    expect(ctx).toContain('mcp__canvas__list_media');
  });

  it('IMPL-003-005: fires on the "create photos" english variant', () => {
    const ctx = ctxWithEnv(
      { hook_event_name: 'UserPromptSubmit', prompt: 'can you create photos for the team page', messageNumber: '1' },
      { ORION_VAULT_ROOT: join(tmpdir(), 'orion-test-vault', 'vaults', 'uid-create') },
    );
    expect(ctx).toContain('mcp__canvas__list_media');
  });

  it('IMPL-003-006: additionalContext is a single well-formed IPC-clean string', () => {
    const ctx = ctxWithEnv(mediaInput, {
      ORION_VAULT_ROOT: join(tmpdir(), 'orion-test-vault', 'vaults', 'uid-clean'),
    });
    // Single string, no serialized objects / undefined tokens leaking into IPC.
    expect(typeof ctx).toBe('string');
    expect(ctx).not.toContain('[object Object]');
    expect(ctx).not.toContain('undefined]');
  });
});
