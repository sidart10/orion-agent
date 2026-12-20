/**
 * Tests for PARA Path Resolver
 * Story 4.14: PARA Path Resolver
 *
 * Updated for vault-aware paths: resolveParaPath(), getOrionPaths(),
 * and buildOrionPath() now return absolute vault-scoped paths via getOrionRoot().
 *
 * The global mock in tests/setup.tsx mocks getOrionRoot() => '/mock/home/Orion'.
 */
import { describe, it, expect } from 'vitest';

// The global mock in setup.tsx sets getOrionRoot() => '/mock/home/Orion'
const MOCK_ROOT = '/mock/home/Orion';

// These imports will fail until we implement the functions
import {
  resolveParaPath,
  type PathResolveError,
  // Existing exports (regression tests)
  getOrionPaths,
  buildOrionPath,
  ORION_ROOT,
  PROJECTS_DIR,
  AREAS_DIR,
  RESOURCES_DIR,
  ARCHIVE_DIR,
  INBOX_DIR,
} from '@/lib/para/paths';

// =============================================================================
// resolveParaPath - para:// scheme tests
// =============================================================================

describe('resolveParaPath (Story 4.14)', () => {
  describe('para:// scheme - root and categories', () => {
    it('should resolve para:// to absolute vault root', () => {
      const result = resolveParaPath('para://');
      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value).toBe(MOCK_ROOT);
      }
    });

    it('should resolve para://projects to absolute Projects path', () => {
      const result = resolveParaPath('para://projects');
      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value).toBe(`${MOCK_ROOT}/Projects`);
      }
    });

    it('should resolve para://projects/q1-launch to absolute path', () => {
      const result = resolveParaPath('para://projects/q1-launch');
      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value).toBe(`${MOCK_ROOT}/Projects/q1-launch`);
      }
    });

    it('should resolve para://areas to absolute Areas path', () => {
      const result = resolveParaPath('para://areas');
      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value).toBe(`${MOCK_ROOT}/Areas`);
      }
    });

    it('should resolve para://resources to absolute Resources path', () => {
      const result = resolveParaPath('para://resources');
      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value).toBe(`${MOCK_ROOT}/Resources`);
      }
    });

    it('should resolve para://archive to absolute Archive path', () => {
      const result = resolveParaPath('para://archive');
      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value).toBe(`${MOCK_ROOT}/Archive`);
      }
    });

    it('should resolve para://inbox to absolute Inbox path', () => {
      const result = resolveParaPath('para://inbox');
      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value).toBe(`${MOCK_ROOT}/Inbox`);
      }
    });
  });

  describe('para:// scheme - resource shortcuts with auto .yaml', () => {
    it('should resolve para://contacts/john with .yaml auto-append', () => {
      const result = resolveParaPath('para://contacts/john');
      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value).toBe(`${MOCK_ROOT}/Resources/contacts/john.yaml`);
      }
    });

    it('should reject para://notes as invalid category (removed in PARA cleanup)', () => {
      const result = resolveParaPath('para://notes/research');
      expect(result.isErr()).toBe(true);
    });

    it('should reject para://templates as invalid category (removed in PARA cleanup)', () => {
      const result = resolveParaPath('para://templates/meeting');
      expect(result.isErr()).toBe(true);
    });

    it('should NOT add .yaml if already present', () => {
      const result = resolveParaPath('para://contacts/john.yaml');
      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value).toBe(`${MOCK_ROOT}/Resources/contacts/john.yaml`);
        // Ensure no double extension
        expect(result.value).not.toContain('.yaml.yaml');
      }
    });
  });

  describe('para:// scheme - error cases', () => {
    it('should return error for invalid category', () => {
      const result = resolveParaPath('para://invalid');
      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        expect(result.error.code).toBe('INVALID_CATEGORY');
      }
    });

    it('should return error for unknown category', () => {
      const result = resolveParaPath('para://foobar/test');
      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        expect(result.error.code).toBe('INVALID_CATEGORY');
      }
    });
  });

  describe('security - path sanitization', () => {
    it('should reject path traversal with ..', () => {
      const result = resolveParaPath('para://projects/../../../etc/passwd');
      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        expect(result.error.code).toBe('NOT_PARA_PATH');
        expect(result.error.message).toContain('traversal');
      }
    });

    it('should reject path traversal in Orion paths', () => {
      const result = resolveParaPath('Orion/Projects/../../../etc/passwd');
      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        expect(result.error.code).toBe('NOT_PARA_PATH');
        expect(result.error.message).toContain('traversal');
      }
    });

    it('should reject null byte injection', () => {
      const result = resolveParaPath('para://projects/test\0.yaml');
      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        expect(result.error.code).toBe('NOT_PARA_PATH');
        expect(result.error.message).toContain('null byte');
      }
    });

    it('should reject absolute paths starting with /', () => {
      const result = resolveParaPath('/etc/passwd');
      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        expect(result.error.code).toBe('NOT_PARA_PATH');
        expect(result.error.message).toContain('Absolute paths');
      }
    });

    it('should reject empty paths', () => {
      const result = resolveParaPath('');
      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        expect(result.error.code).toBe('NOT_PARA_PATH');
        expect(result.error.message).toContain('empty');
      }
    });

    it('should reject whitespace-only paths', () => {
      const result = resolveParaPath('   ');
      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        expect(result.error.code).toBe('NOT_PARA_PATH');
      }
    });

    it('should normalize multiple slashes', () => {
      const result = resolveParaPath('para://projects//test///file');
      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        // Multiple slashes should be normalized
        expect(result.value).toBe(`${MOCK_ROOT}/Projects/test/file`);
      }
    });

    it('should allow .. in filenames (not as path segment)', () => {
      const result = resolveParaPath('para://projects/file..backup.yaml');
      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value).toContain('file..backup');
      }
    });

    it('should allow paths with special characters that are valid', () => {
      const result = resolveParaPath('para://projects/test-project (2026)');
      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value).toBe(`${MOCK_ROOT}/Projects/test-project (2026)`);
      }
    });
  });

  describe('para:// scheme - case insensitivity', () => {
    it('should handle uppercase category: para://PROJECTS/TEST', () => {
      const result = resolveParaPath('para://PROJECTS/TEST');
      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value).toBe(`${MOCK_ROOT}/Projects/TEST`);
      }
    });

    it('should handle mixed case: para://ArEaS/Health', () => {
      const result = resolveParaPath('para://ArEaS/Health');
      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value).toBe(`${MOCK_ROOT}/Areas/Health`);
      }
    });

    it('should handle uppercase scheme: PARA://projects/test', () => {
      const result = resolveParaPath('PARA://projects/test');
      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value).toBe(`${MOCK_ROOT}/Projects/test`);
      }
    });
  });

  describe('passthrough paths', () => {
    it('should passthrough Orion/Projects/q1 unchanged', () => {
      const result = resolveParaPath('Orion/Projects/q1');
      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value).toBe('Orion/Projects/q1');
      }
    });

    it('should passthrough bare Orion path', () => {
      const result = resolveParaPath('Orion');
      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value).toBe('Orion');
      }
    });

    it('should resolve relative path projects/q1 to absolute path', () => {
      const result = resolveParaPath('projects/q1');
      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value).toBe(`${MOCK_ROOT}/Projects/q1`);
      }
    });

    it('should resolve relative path areas/health to absolute path', () => {
      const result = resolveParaPath('areas/health');
      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value).toBe(`${MOCK_ROOT}/Areas/health`);
      }
    });

    it('should return error for absolute non-PARA path', () => {
      const result = resolveParaPath('/Users/test/other');
      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        expect(result.error.code).toBe('NOT_PARA_PATH');
      }
    });

    it('should return error for non-PARA relative path', () => {
      const result = resolveParaPath('Documents/file.txt');
      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        expect(result.error.code).toBe('NOT_PARA_PATH');
      }
    });
  });

  describe('edge cases', () => {
    it('should normalize multiple slashes: para://projects//q1', () => {
      const result = resolveParaPath('para://projects//q1');
      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value).toBe(`${MOCK_ROOT}/Projects/q1`);
        expect(result.value).not.toMatch(/\/\/Projects/);
      }
    });

    it('should handle trailing slash: para://projects/', () => {
      const result = resolveParaPath('para://projects/');
      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value).toBe(`${MOCK_ROOT}/Projects`);
        expect(result.value).not.toMatch(/\/$/);
      }
    });

    it('should preserve special characters: para://projects/my-project_v2.1', () => {
      const result = resolveParaPath('para://projects/my-project_v2.1');
      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value).toBe(`${MOCK_ROOT}/Projects/my-project_v2.1`);
      }
    });

    it('should handle deeply nested paths', () => {
      const result = resolveParaPath('para://projects/q1/tasks/sprint-1/backlog');
      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value).toBe(`${MOCK_ROOT}/Projects/q1/tasks/sprint-1/backlog`);
      }
    });

    it('should handle empty path after scheme', () => {
      const result = resolveParaPath('para://');
      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value).toBe(MOCK_ROOT);
      }
    });

    it('should handle paths with dots in directory names', () => {
      const result = resolveParaPath('para://projects/v1.0.0-release');
      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value).toBe(`${MOCK_ROOT}/Projects/v1.0.0-release`);
      }
    });

    it('should handle paths with spaces', () => {
      const result = resolveParaPath('para://projects/my project');
      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value).toBe(`${MOCK_ROOT}/Projects/my project`);
      }
    });
  });
});

// =============================================================================
// PathResolveError type tests
// =============================================================================

describe('PathResolveError type (Story 4.14)', () => {
  it('should have INVALID_CATEGORY error code', () => {
    const result = resolveParaPath('para://invalid');
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      const error: PathResolveError = result.error;
      expect(error.code).toBe('INVALID_CATEGORY');
      expect(typeof error.message).toBe('string');
    }
  });

  it('should have NOT_PARA_PATH error code', () => {
    const result = resolveParaPath('/Users/test/Documents');
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      const error: PathResolveError = result.error;
      expect(error.code).toBe('NOT_PARA_PATH');
      expect(typeof error.message).toBe('string');
    }
  });

  it('should include helpful error message for INVALID_CATEGORY', () => {
    const result = resolveParaPath('para://foobar');
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.message).toMatch(/foobar|invalid|category/i);
    }
  });
});

// =============================================================================
// Regression tests - existing functions should still work
// =============================================================================

describe('Regression tests - existing paths.ts exports (Story 4.14)', () => {
  describe('Constants should remain unchanged', () => {
    it('should export ORION_ROOT as "Orion"', () => {
      expect(ORION_ROOT).toBe('Orion');
    });

    it('should export PROJECTS_DIR as "Projects"', () => {
      expect(PROJECTS_DIR).toBe('Projects');
    });

    it('should export AREAS_DIR as "Areas"', () => {
      expect(AREAS_DIR).toBe('Areas');
    });

    it('should export RESOURCES_DIR as "Resources"', () => {
      expect(RESOURCES_DIR).toBe('Resources');
    });

    it('should export ARCHIVE_DIR as "Archive"', () => {
      expect(ARCHIVE_DIR).toBe('Archive');
    });

    it('should export INBOX_DIR as "Inbox"', () => {
      expect(INBOX_DIR).toBe('Inbox');
    });
  });

  describe('getOrionPaths should return absolute vault-scoped paths', () => {
    it('should return all PARA directory paths as absolute', () => {
      const paths = getOrionPaths();
      expect(paths.root).toBe(MOCK_ROOT);
      expect(paths.projects).toBe(`${MOCK_ROOT}/Projects`);
      expect(paths.areas).toBe(`${MOCK_ROOT}/Areas`);
      expect(paths.resources).toBe(`${MOCK_ROOT}/Resources`);
      expect(paths.archive).toBe(`${MOCK_ROOT}/Archive`);
      expect(paths.inbox).toBe(`${MOCK_ROOT}/Inbox`);
    });

    it('should return system directory path as absolute', () => {
      const paths = getOrionPaths();
      expect(paths.system).toBe(`${MOCK_ROOT}/.orion`);
    });
  });

  describe('buildOrionPath should return absolute vault-scoped paths', () => {
    it('should build absolute path with single segment', () => {
      expect(buildOrionPath('Projects')).toBe(`${MOCK_ROOT}/Projects`);
    });

    it('should build absolute path with multiple segments', () => {
      expect(buildOrionPath('Projects', 'my-project', 'tasks')).toBe(
        `${MOCK_ROOT}/Projects/my-project/tasks`
      );
    });

    it('should return absolute vault root with no segments', () => {
      expect(buildOrionPath()).toBe(MOCK_ROOT);
    });
  });
});
