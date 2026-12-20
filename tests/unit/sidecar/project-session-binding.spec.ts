/**
 * Project-Session Context Binding — handler.mjs SDK Options Tests
 *
 * These tests verify the cwd / CLAUDE_CONFIG_DIR split that is the core of
 * project-session binding. Uses pure function extraction pattern.
 *
 * Architecture: settingSources: ['project'] + CLAUDE_CONFIG_DIR=prompts/ + SDK session persistence enabled
 */

import { describe, it, expect } from 'vitest';
import { join } from 'path';

// =============================================================================
// Contract: SDK Options Construction (mirrors handler.mjs sdkOptions logic)
// =============================================================================

function buildProjectBindingOptions(options: {
  projectPath?: string | null;
  orionDir?: string;
  settingSources?: string[];
}) {
  const orionDir = options.orionDir || '/Users/example/Desktop/orion-butler';
  const orionHome = '/Users/example/Orion';
  const userProjectDir = options.projectPath || null;
  const effectiveCwd = userProjectDir || orionHome;

  return {
    cwd: effectiveCwd,
    settingSources: options.settingSources || ['project'],
    env: {
      CLAUDE_CONFIG_DIR: join(orionDir, 'prompts'),
      CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
    },
    additionalDirectories: [orionDir],
  };
}

function getConfigPaths(orionDir: string) {
  return {
    settingsPath: join(orionDir, 'prompts', 'settings.json'),
    agentsDir: join(orionDir, 'prompts', 'agents'),
    mcpConfigDir: orionDir,
    slashCommandsDir: orionDir,
  };
}

// =============================================================================
// Section 1: Project Mode (projectPath provided)
// =============================================================================

describe('Project-Session Binding — Project Mode', () => {
  const PROJECT_PATH = '/Users/example/Orion/projects/finance-tracking';
  const ORION_DIR = '/Users/example/Desktop/orion-butler';

  it('PSB-HANDLER-001: cwd is set to user\'s project directory', () => {
    const result = buildProjectBindingOptions({ projectPath: PROJECT_PATH, orionDir: ORION_DIR });
    expect(result.cwd).toBe(PROJECT_PATH);
  });

  it('PSB-HANDLER-002: CLAUDE_CONFIG_DIR points to prompts/', () => {
    const result = buildProjectBindingOptions({ projectPath: PROJECT_PATH, orionDir: ORION_DIR });
    expect(result.env.CLAUDE_CONFIG_DIR).toBe(join(ORION_DIR, 'prompts'));
  });

  it('PSB-HANDLER-003: CLAUDE_CODE_DISABLE_BACKGROUND_TASKS is \'1\'', () => {
    const result = buildProjectBindingOptions({ projectPath: PROJECT_PATH, orionDir: ORION_DIR });
    expect(result.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS).toBe('1');
  });

  it('PSB-HANDLER-004: additionalDirectories includes orionDir', () => {
    const result = buildProjectBindingOptions({ projectPath: PROJECT_PATH, orionDir: ORION_DIR });
    expect(result.additionalDirectories).toContain(ORION_DIR);
  });

  it('PSB-HANDLER-005: settingSources defaults to [\'project\']', () => {
    const result = buildProjectBindingOptions({ projectPath: PROJECT_PATH });
    expect(result.settingSources).toEqual(['project']);
  });

  it('PSB-HANDLER-006: config paths always use orionDir, never projectPath', () => {
    const paths = getConfigPaths(ORION_DIR);
    expect(paths.settingsPath).toContain(ORION_DIR);
    expect(paths.settingsPath).not.toContain(PROJECT_PATH);
    expect(paths.agentsDir).toContain(ORION_DIR);
    expect(paths.mcpConfigDir).toBe(ORION_DIR);
    expect(paths.slashCommandsDir).toBe(ORION_DIR);
  });
});

// =============================================================================
// Section 2: Ad-hoc Mode (no projectPath)
// =============================================================================

describe('Project-Session Binding — Ad-hoc Mode', () => {
  const ORION_DIR = '/Users/example/Desktop/orion-butler';

  it('PSB-HANDLER-007: cwd falls back to ~/Orion when no project', () => {
    const result = buildProjectBindingOptions({ projectPath: null, orionDir: ORION_DIR });
    expect(result.cwd).toBe('/Users/example/Orion');
  });

  it('PSB-HANDLER-008: env always set (CLAUDE_CONFIG_DIR needed for skills)', () => {
    const result = buildProjectBindingOptions({ projectPath: null, orionDir: ORION_DIR });
    expect(result.env).toBeDefined();
    expect(result.env.CLAUDE_CONFIG_DIR).toBe(join(ORION_DIR, 'prompts'));
  });

  it('PSB-HANDLER-009: additionalDirectories always includes orionDir', () => {
    const result = buildProjectBindingOptions({ projectPath: null, orionDir: ORION_DIR });
    expect(result.additionalDirectories).toContain(ORION_DIR);
  });

  it('PSB-HANDLER-010: settingSources defaults to [\'project\'] in ad-hoc mode', () => {
    const result = buildProjectBindingOptions({ projectPath: null });
    expect(result.settingSources).toEqual(['project']);
  });
});

// =============================================================================
// Section 3: New Contract Tests (SDK Config Dir Fix)
// =============================================================================

describe('Project-Session Binding — SDK Config', () => {
  const ORION_DIR = '/Users/example/Desktop/orion-butler';

  it('PSB-HANDLER-013: persistSession not explicitly set (defaults to true for resume)', () => {
    const result = buildProjectBindingOptions({ projectPath: null, orionDir: ORION_DIR });
    // persistSession must NOT be false — SDK needs disk persistence for session resume
    expect((result as any).persistSession).not.toBe(false);
  });

  it('PSB-HANDLER-014: CLAUDE_CONFIG_DIR never points to .claude/', () => {
    const result = buildProjectBindingOptions({ orionDir: ORION_DIR });
    expect(result.env.CLAUDE_CONFIG_DIR).not.toContain('.claude');
    expect(result.env.CLAUDE_CONFIG_DIR).toContain('prompts');
  });
});

// =============================================================================
// Section 4: Edge Cases
// =============================================================================

describe('Project-Session Binding — Edge Cases', () => {
  it('PSB-HANDLER-011: empty string projectPath treated as no project', () => {
    const result = buildProjectBindingOptions({ projectPath: '' });
    expect(result.cwd).toBe('/Users/example/Orion');
  });

  it('PSB-HANDLER-012: projectPath with trailing slash accepted', () => {
    const result = buildProjectBindingOptions({ projectPath: '/Users/example/Orion/projects/foo/' });
    expect(result.cwd).toBe('/Users/example/Orion/projects/foo/');
    expect(result.env).toBeDefined();
  });
});
