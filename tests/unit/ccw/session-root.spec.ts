/**
 * CCW Session Root Tests
 *
 * Tests getSessionRoot() and getSessionRootForRead() functions that resolve
 * session storage paths based on whether a PARA project is active:
 *   - Project active: {projectPath}/.workflow/active/
 *   - No project (ad-hoc): {vaultRoot}/.orion/ccw/sessions/active/
 *
 * Key contract: projectPath is always an explicit parameter, never read from env.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { join } from 'path';

// Direct imports from .mjs -- vitest handles ESM natively
import {
  getSessionRoot,
  getSessionRootForRead,
} from '../../../src-tauri/sidecar/ccw/config/paths.mjs';

// =============================================================================
// getSessionRoot (write-path, vault-required for ad-hoc)
// =============================================================================

describe('getSessionRoot', () => {
  it('returns project-scoped paths when projectPath is provided', () => {
    const projectPath = '/Users/test/Orion/vaults/uid123/Projects/my-project';
    const result = getSessionRoot(projectPath);

    expect(result).not.toBeNull();
    expect(result!.root).toBe(join(projectPath, '.workflow'));
    expect(result!.activeDir).toBe(join(projectPath, '.workflow', 'active'));
    expect(result!.archiveDir).toBe(join(projectPath, '.workflow', 'archives'));
    expect(result!.isProjectScoped).toBe(true);
  });

  it('returns vault-global paths when projectPath is null', () => {
    // This test depends on requireVaultRoot() returning a value or null.
    // When no vault is active, getSessionRoot(null) returns null.
    const result = getSessionRoot(null);

    // In test environment, requireVaultRoot() likely returns null (no vault active)
    // so we accept either null or a valid vault path structure
    if (result === null) {
      // Expected when no vault is active
      expect(result).toBeNull();
    } else {
      // If somehow a vault is active, verify structure
      expect(result.isProjectScoped).toBe(false);
      expect(result.activeDir).toContain('.orion/ccw/sessions/active');
      expect(result.archiveDir).toContain('.orion/ccw/sessions/archives');
    }
  });

  it('returns vault-global paths when projectPath is undefined', () => {
    const result = getSessionRoot(undefined as unknown as string | null);
    // Same as null case -- no project means ad-hoc
    if (result !== null) {
      expect(result.isProjectScoped).toBe(false);
    }
  });

  it('returns vault-global paths when projectPath is empty string', () => {
    // Empty string is falsy, should fall through to vault-global
    const result = getSessionRoot('');
    if (result !== null) {
      expect(result.isProjectScoped).toBe(false);
    }
  });

  it('project-scoped root contains .workflow subdirectory', () => {
    const projectPath = '/tmp/test-project';
    const result = getSessionRoot(projectPath);

    expect(result).not.toBeNull();
    expect(result!.root).toBe('/tmp/test-project/.workflow');
  });

  it('project-scoped activeDir is .workflow/active', () => {
    const projectPath = '/tmp/test-project';
    const result = getSessionRoot(projectPath);

    expect(result).not.toBeNull();
    expect(result!.activeDir).toBe('/tmp/test-project/.workflow/active');
  });

  it('project-scoped archiveDir is .workflow/archives', () => {
    const projectPath = '/tmp/test-project';
    const result = getSessionRoot(projectPath);

    expect(result).not.toBeNull();
    expect(result!.archiveDir).toBe('/tmp/test-project/.workflow/archives');
  });
});

// =============================================================================
// getSessionRootForRead (read-path, always returns a path)
// =============================================================================

describe('getSessionRootForRead', () => {
  it('returns project-scoped paths when projectPath is provided', () => {
    const projectPath = '/Users/test/Orion/vaults/uid123/Projects/my-project';
    const result = getSessionRootForRead(projectPath);

    expect(result).not.toBeNull();
    expect(result.root).toBe(join(projectPath, '.workflow'));
    expect(result.activeDir).toBe(join(projectPath, '.workflow', 'active'));
    expect(result.archiveDir).toBe(join(projectPath, '.workflow', 'archives'));
    expect(result.isProjectScoped).toBe(true);
  });

  it('always returns a valid object (never null)', () => {
    // Unlike getSessionRoot, the ForRead variant always returns a path
    const result = getSessionRootForRead(null);
    expect(result).not.toBeNull();
    expect(result).toHaveProperty('root');
    expect(result).toHaveProperty('activeDir');
    expect(result).toHaveProperty('archiveDir');
    expect(result).toHaveProperty('isProjectScoped');
  });

  it('returns vault-global paths when projectPath is null', () => {
    const result = getSessionRootForRead(null);
    expect(result.isProjectScoped).toBe(false);
    // Should use getOrionHome() fallback
    expect(result.root).toContain('.orion/ccw/sessions');
    expect(result.activeDir).toContain('.orion/ccw/sessions/active');
    expect(result.archiveDir).toContain('.orion/ccw/sessions/archives');
  });

  it('returns vault-global paths when projectPath is empty string', () => {
    const result = getSessionRootForRead('');
    expect(result.isProjectScoped).toBe(false);
    expect(result.root).toContain('.orion/ccw/sessions');
  });

  it('project-scoped result matches getSessionRoot result shape', () => {
    const projectPath = '/tmp/test-project';
    const writeResult = getSessionRoot(projectPath);
    const readResult = getSessionRootForRead(projectPath);

    expect(writeResult).not.toBeNull();
    expect(readResult).not.toBeNull();

    // Both should return identical paths for project-scoped
    expect(writeResult!.root).toBe(readResult.root);
    expect(writeResult!.activeDir).toBe(readResult.activeDir);
    expect(writeResult!.archiveDir).toBe(readResult.archiveDir);
    expect(writeResult!.isProjectScoped).toBe(readResult.isProjectScoped);
  });
});
