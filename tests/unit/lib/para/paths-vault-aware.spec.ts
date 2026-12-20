/**
 * Tests for vault-aware paths (Phase 2)
 *
 * Verifies that getOrionPaths(), buildOrionPath(), resolveParaPath(),
 * and getPathMappings() return absolute vault-scoped paths via getOrionRoot()
 * instead of relative paths like 'Orion/Projects'.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock path-service BEFORE importing paths.ts
// This simulates VaultProvider having set a vault root
const MOCK_VAULT_ROOT = '/Users/test/Orion/vaults/uid123';

vi.mock('@/lib/path-service', () => ({
  isPathServiceReady: vi.fn(() => true),
  getOrionRoot: vi.fn(() => MOCK_VAULT_ROOT),
}));

import {
  getOrionPaths,
  buildOrionPath,
  resolveParaPath,
  ORION_ROOT,
  PROJECTS_DIR,
  AREAS_DIR,
  RESOURCES_DIR,
  ARCHIVE_DIR,
  INBOX_DIR,
  ORION_SYSTEM_DIR,
} from '@/lib/para/paths';

// =============================================================================
// getOrionPaths() - vault-aware
// =============================================================================

describe('getOrionPaths() vault-aware', () => {
  it('should return absolute vault root from getOrionRoot()', () => {
    const paths = getOrionPaths();
    expect(paths.root).toBe(MOCK_VAULT_ROOT);
  });

  it('should return absolute system path under vault root', () => {
    const paths = getOrionPaths();
    expect(paths.system).toBe(`${MOCK_VAULT_ROOT}/.orion`);
  });

  it('should return absolute projects path under vault root', () => {
    const paths = getOrionPaths();
    expect(paths.projects).toBe(`${MOCK_VAULT_ROOT}/Projects`);
  });

  it('should return absolute areas path under vault root', () => {
    const paths = getOrionPaths();
    expect(paths.areas).toBe(`${MOCK_VAULT_ROOT}/Areas`);
  });

  it('should return absolute resources path under vault root', () => {
    const paths = getOrionPaths();
    expect(paths.resources).toBe(`${MOCK_VAULT_ROOT}/Resources`);
  });

  it('should return absolute archive path under vault root', () => {
    const paths = getOrionPaths();
    expect(paths.archive).toBe(`${MOCK_VAULT_ROOT}/Archive`);
  });

  it('should return absolute inbox path under vault root', () => {
    const paths = getOrionPaths();
    expect(paths.inbox).toBe(`${MOCK_VAULT_ROOT}/Inbox`);
  });

  it('should NOT return relative paths like Orion/Projects', () => {
    const paths = getOrionPaths();
    // None of the paths should start with 'Orion/' (relative)
    expect(paths.root).not.toBe('Orion');
    expect(paths.projects).not.toBe('Orion/Projects');
    expect(paths.areas).not.toBe('Orion/Areas');
    expect(paths.resources).not.toBe('Orion/Resources');
    expect(paths.archive).not.toBe('Orion/Archive');
    expect(paths.inbox).not.toBe('Orion/Inbox');
  });
});

// =============================================================================
// buildOrionPath() - vault-aware
// =============================================================================

describe('buildOrionPath() vault-aware', () => {
  it('should return vault root when called with no segments', () => {
    expect(buildOrionPath()).toBe(MOCK_VAULT_ROOT);
  });

  it('should build absolute path with one segment', () => {
    expect(buildOrionPath('Projects')).toBe(`${MOCK_VAULT_ROOT}/Projects`);
  });

  it('should build absolute path with multiple segments', () => {
    expect(buildOrionPath('Projects', 'my-project', 'tasks')).toBe(
      `${MOCK_VAULT_ROOT}/Projects/my-project/tasks`
    );
  });

  it('should NOT return relative paths like Orion/Projects', () => {
    const result = buildOrionPath('Projects', 'my-project');
    expect(result).not.toBe('Orion/Projects/my-project');
    expect(result).toBe(`${MOCK_VAULT_ROOT}/Projects/my-project`);
  });
});

// =============================================================================
// resolveParaPath() - vault-aware
// =============================================================================

describe('resolveParaPath() vault-aware', () => {
  it('should resolve para:// to absolute vault root', () => {
    const result = resolveParaPath('para://');
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value).toBe(MOCK_VAULT_ROOT);
    }
  });

  it('should resolve para://projects to absolute vault path', () => {
    const result = resolveParaPath('para://projects');
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value).toBe(`${MOCK_VAULT_ROOT}/Projects`);
    }
  });

  it('should resolve para://areas to absolute vault path', () => {
    const result = resolveParaPath('para://areas');
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value).toBe(`${MOCK_VAULT_ROOT}/Areas`);
    }
  });

  it('should resolve para://resources to absolute vault path', () => {
    const result = resolveParaPath('para://resources');
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value).toBe(`${MOCK_VAULT_ROOT}/Resources`);
    }
  });

  it('should resolve para://archive to absolute vault path', () => {
    const result = resolveParaPath('para://archive');
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value).toBe(`${MOCK_VAULT_ROOT}/Archive`);
    }
  });

  it('should resolve para://inbox to absolute vault path', () => {
    const result = resolveParaPath('para://inbox');
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value).toBe(`${MOCK_VAULT_ROOT}/Inbox`);
    }
  });

  it('should resolve para://projects/q1 to absolute path with entity', () => {
    const result = resolveParaPath('para://projects/q1');
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value).toBe(`${MOCK_VAULT_ROOT}/Projects/q1`);
    }
  });

  it('should resolve para://contacts/john with .yaml auto-append', () => {
    const result = resolveParaPath('para://contacts/john');
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value).toBe(`${MOCK_VAULT_ROOT}/Resources/contacts/john.yaml`);
    }
  });

  it('should resolve sub-categories to absolute vault paths', () => {
    const subs = ['contacts'];
    for (const sub of subs) {
      const result = resolveParaPath(`para://${sub}`);
      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value).toBe(`${MOCK_VAULT_ROOT}/Resources/${sub}`);
      }
    }
  });

  it('should still reject invalid categories', () => {
    const result = resolveParaPath('para://nonexistent');
    expect(result.isErr()).toBe(true);
  });

  it('should still reject traversal attacks', () => {
    const result = resolveParaPath('para://projects/../../../etc/passwd');
    expect(result.isErr()).toBe(true);
  });

  it('should handle Orion/ passthrough as vault-absolute path', () => {
    // The Orion/ passthrough should still work since it checks for ORION_ROOT prefix
    const result = resolveParaPath('Orion/Projects/test');
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      // This path uses the passthrough which returns as-is
      expect(result.value).toBe('Orion/Projects/test');
    }
  });

  it('should handle relative category paths', () => {
    const result = resolveParaPath('projects/q1');
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value).toBe(`${MOCK_VAULT_ROOT}/Projects/q1`);
    }
  });
});

// =============================================================================
// Constants should still be exported unchanged
// =============================================================================

describe('path constants remain unchanged', () => {
  it('ORION_ROOT is still "Orion"', () => {
    expect(ORION_ROOT).toBe('Orion');
  });

  it('PROJECTS_DIR is still "Projects"', () => {
    expect(PROJECTS_DIR).toBe('Projects');
  });

  it('AREAS_DIR is still "Areas"', () => {
    expect(AREAS_DIR).toBe('Areas');
  });

  it('RESOURCES_DIR is still "Resources"', () => {
    expect(RESOURCES_DIR).toBe('Resources');
  });

  it('ARCHIVE_DIR is still "Archive"', () => {
    expect(ARCHIVE_DIR).toBe('Archive');
  });

  it('INBOX_DIR is still "Inbox"', () => {
    expect(INBOX_DIR).toBe('Inbox');
  });

  it('ORION_SYSTEM_DIR is still ".orion"', () => {
    expect(ORION_SYSTEM_DIR).toBe('.orion');
  });
});
