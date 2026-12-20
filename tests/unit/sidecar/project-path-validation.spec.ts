/**
 * Project Path Validation Tests
 *
 * These tests define the contract for `validateProjectPath()` — the security
 * boundary that validates user-provided project paths before they reach the
 * SDK sidecar. The Rust implementation (in send_message command) must match
 * this specification.
 *
 * P0 TDD: The function IS the contract spec, included inline.
 */

import { describe, it, expect } from 'vitest';

// =============================================================================
// Contract Specification: validateProjectPath
// =============================================================================

function validateProjectPath(
  projectPath: string | undefined | null,
  orionBase: string,
  fsOps: { exists: (path: string) => boolean; isDir: (path: string) => boolean; realpath: (path: string) => string }
): { ok: string | null } | { err: string } {
  if (projectPath === undefined || projectPath === null) {
    return { ok: null };
  }
  // Security: all failures return the same generic error to prevent filesystem oracle attacks
  if (!projectPath.startsWith('/')) {
    return { err: 'Invalid project path' };
  }
  if (!fsOps.exists(projectPath)) {
    return { err: 'Invalid project path' };
  }
  if (!fsOps.isDir(projectPath)) {
    return { err: 'Invalid project path' };
  }
  const canonical = fsOps.realpath(projectPath);
  const canonicalBase = fsOps.realpath(orionBase);
  if (!canonical.startsWith(canonicalBase + '/') && canonical !== canonicalBase) {
    return { err: 'Invalid project path' };
  }
  return { ok: canonical };
}

// =============================================================================
// Test Constants & Helpers
// =============================================================================

const ORION_BASE = '/Users/testuser/Orion';
const VALID_PROJECT = '/Users/testuser/Orion/projects/finance-tracking';

function mockFsOps(overrides?: {
  existsMap?: Record<string, boolean>;
  isDirMap?: Record<string, boolean>;
  realpathMap?: Record<string, string>;
}) {
  const existsMap = overrides?.existsMap || {};
  const isDirMap = overrides?.isDirMap || {};
  const realpathMap = overrides?.realpathMap || {};
  return {
    exists: (path: string): boolean => {
      if (path in existsMap) return existsMap[path];
      return path.startsWith(ORION_BASE);
    },
    isDir: (path: string): boolean => {
      if (path in isDirMap) return isDirMap[path];
      // Default: paths ending in known file extensions are not dirs
      return !path.match(/\.[a-z]+$/i);
    },
    realpath: (path: string): string => {
      if (path in realpathMap) return realpathMap[path];
      return path;
    },
  };
}

// =============================================================================
// Section 1: Path Validation Rules
// =============================================================================

describe('validateProjectPath — path validation contract', () => {
  it('PSB-VAL-001: rejects relative paths', () => {
    const fs = mockFsOps();
    const result = validateProjectPath('projects/finance-tracking', ORION_BASE, fs);
    expect(result).toEqual({ err: 'Invalid project path' });
  });

  it('PSB-VAL-002: rejects paths outside ~/Orion/', () => {
    const fs = mockFsOps({ existsMap: { '/Users/testuser/evil-dir': true } });
    const result = validateProjectPath('/Users/testuser/evil-dir', ORION_BASE, fs);
    expect(result).toEqual({ err: 'Invalid project path' });
  });

  it('PSB-VAL-003: rejects nonexistent paths', () => {
    const fs = mockFsOps({ existsMap: { '/Users/testuser/Orion/projects/ghost': false } });
    const result = validateProjectPath('/Users/testuser/Orion/projects/ghost', ORION_BASE, fs);
    expect(result).toEqual({ err: 'Invalid project path' });
  });

  it('PSB-VAL-004: accepts valid absolute paths within ~/Orion/', () => {
    const fs = mockFsOps();
    const result = validateProjectPath(VALID_PROJECT, ORION_BASE, fs);
    expect(result).toEqual({ ok: VALID_PROJECT });
  });

  it('PSB-VAL-005: resolves symlinks before prefix check — blocks escape', () => {
    const fs = mockFsOps({
      existsMap: { '/Users/testuser/Orion/projects/legit': true },
      realpathMap: {
        '/Users/testuser/Orion/projects/legit': '/etc/passwd',
        [ORION_BASE]: ORION_BASE,
      },
    });
    const result = validateProjectPath('/Users/testuser/Orion/projects/legit', ORION_BASE, fs);
    expect(result).toEqual({ err: 'Invalid project path' });
  });

  it('PSB-VAL-006: undefined passes through as no-op', () => {
    const fs = mockFsOps();
    expect(validateProjectPath(undefined, ORION_BASE, fs)).toEqual({ ok: null });
  });

  it('PSB-VAL-007: null passes through as no-op', () => {
    const fs = mockFsOps();
    expect(validateProjectPath(null, ORION_BASE, fs)).toEqual({ ok: null });
  });

  it('PSB-VAL-008: returns canonical path, not raw input', () => {
    const rawPath = '/Users/testuser/Orion/projects/../projects/finance-tracking';
    const canonicalPath = '/Users/testuser/Orion/projects/finance-tracking';
    const fs = mockFsOps({
      existsMap: { [rawPath]: true },
      realpathMap: { [rawPath]: canonicalPath, [ORION_BASE]: ORION_BASE },
    });
    const result = validateProjectPath(rawPath, ORION_BASE, fs);
    expect(result).toEqual({ ok: canonicalPath });
    expect((result as { ok: string }).ok).not.toBe(rawPath);
  });
});

// =============================================================================
// Section 2: Edge Cases
// =============================================================================

describe('validateProjectPath — edge cases', () => {
  it('rejects path traversal via .. that escapes ~/Orion/', () => {
    const rawPath = '/Users/testuser/Orion/../.ssh/authorized_keys';
    const fs = mockFsOps({
      existsMap: { [rawPath]: true },
      realpathMap: { [rawPath]: '/Users/testuser/.ssh/authorized_keys', [ORION_BASE]: ORION_BASE },
    });
    expect(validateProjectPath(rawPath, ORION_BASE, fs)).toEqual({ err: 'Invalid project path' });
  });

  it('accepts nested subdirectories within ~/Orion/', () => {
    const fs = mockFsOps();
    expect(validateProjectPath(VALID_PROJECT + '/subdir', ORION_BASE, fs)).toEqual({ ok: VALID_PROJECT + '/subdir' });
  });

  it('accepts ~/Orion/ itself as a valid path', () => {
    const fs = mockFsOps();
    expect(validateProjectPath(ORION_BASE, ORION_BASE, fs)).toEqual({ ok: ORION_BASE });
  });

  it('rejects sibling directory with similar prefix (OrionEvil)', () => {
    const evilPath = '/Users/testuser/OrionEvil/projects/steal';
    const fs = mockFsOps({
      existsMap: { [evilPath]: true },
      realpathMap: { [evilPath]: evilPath, [ORION_BASE]: ORION_BASE },
    });
    expect(validateProjectPath(evilPath, ORION_BASE, fs)).toEqual({ err: 'Invalid project path' });
  });

  it('PSB-VAL-009: rejects file paths (not directories)', () => {
    const filePath = '/Users/testuser/Orion/projects/finance-tracking/_meta.yaml';
    const fs = mockFsOps({
      existsMap: { [filePath]: true },
      isDirMap: { [filePath]: false },
    });
    expect(validateProjectPath(filePath, ORION_BASE, fs)).toEqual({ err: 'Invalid project path' });
  });

  it('PSB-VAL-010: all failure modes return identical error message (oracle defense)', () => {
    const expectedErr = { err: 'Invalid project path' };

    // Relative path
    expect(validateProjectPath('relative/path', ORION_BASE, mockFsOps()))
      .toEqual(expectedErr);

    // Nonexistent
    expect(validateProjectPath('/Users/testuser/Orion/ghost', ORION_BASE,
      mockFsOps({ existsMap: { '/Users/testuser/Orion/ghost': false } })))
      .toEqual(expectedErr);

    // Not a directory
    expect(validateProjectPath('/Users/testuser/Orion/file.txt', ORION_BASE,
      mockFsOps({ existsMap: { '/Users/testuser/Orion/file.txt': true }, isDirMap: { '/Users/testuser/Orion/file.txt': false } })))
      .toEqual(expectedErr);

    // Outside sandbox
    expect(validateProjectPath('/tmp/evil', ORION_BASE,
      mockFsOps({ existsMap: { '/tmp/evil': true } })))
      .toEqual(expectedErr);
  });
});
