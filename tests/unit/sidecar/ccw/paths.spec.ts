/**
 * CCW Path Resolution Tests
 *
 * Tests for vault-aware path construction, null-safety for write paths,
 * and the pathToFolderName conversion utility.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Dynamic import since these are .mjs files
let paths: any;

beforeEach(async () => {
  // Reset module cache to pick up env changes
  vi.resetModules();
});

describe('pathToFolderName', () => {
  beforeEach(async () => {
    paths = await import('../../../../src-tauri/sidecar/ccw/config/paths.mjs');
  });

  it('converts Unix absolute path to folder name', () => {
    const result = paths.pathToFolderName('/Users/example/projects/foo');
    expect(result).toBe('Users-example-projects-foo');
  });

  it('handles short paths', () => {
    const result = paths.pathToFolderName('/tmp/test');
    expect(result).toBe('tmp-test');
  });

  it('collapses consecutive separators', () => {
    const result = paths.pathToFolderName('/a//b///c');
    // After resolve() the double slashes normalize, so just check it's clean
    expect(result).not.toContain('--');
  });

  it('truncates long paths with SHA256 suffix', () => {
    const longPath = '/Users/example/' + 'a'.repeat(200);
    const result = paths.pathToFolderName(longPath);
    expect(result.length).toBeLessThanOrEqual(100);
    // Last 8 chars should be hex (SHA256 suffix)
    expect(result).toMatch(/-[a-f0-9]{8}$/);
  });
});

describe('getCcwRoot', () => {
  it('returns null when ORION_VAULT_ROOT is not set', async () => {
    delete process.env.ORION_VAULT_ROOT;
    vi.resetModules();
    paths = await import('../../../../src-tauri/sidecar/ccw/config/paths.mjs');
    expect(paths.getCcwRoot()).toBeNull();
  });

  it('returns vault-aware path when ORION_VAULT_ROOT is set', async () => {
    process.env.ORION_VAULT_ROOT = '/Users/example/Orion/vaults/uid123';
    vi.resetModules();
    paths = await import('../../../../src-tauri/sidecar/ccw/config/paths.mjs');
    const result = paths.getCcwRoot();
    expect(result).toBe('/Users/example/Orion/vaults/uid123/.orion/ccw');
  });

  afterEach(() => {
    delete process.env.ORION_VAULT_ROOT;
  });
});

describe('getCcwRootForRead', () => {
  it('returns fallback path when no vault', async () => {
    delete process.env.ORION_VAULT_ROOT;
    vi.resetModules();
    paths = await import('../../../../src-tauri/sidecar/ccw/config/paths.mjs');
    const result = paths.getCcwRootForRead();
    expect(result).toContain('Orion');
    expect(result).toContain('.orion/ccw');
  });

  afterEach(() => {
    delete process.env.ORION_VAULT_ROOT;
  });
});

describe('getCcwProjectPaths', () => {
  it('returns null when no vault is active', async () => {
    delete process.env.ORION_VAULT_ROOT;
    vi.resetModules();
    paths = await import('../../../../src-tauri/sidecar/ccw/config/paths.mjs');
    expect(paths.getCcwProjectPaths('/Users/example/projects/foo')).toBeNull();
  });

  it('returns all expected path keys when vault is active', async () => {
    process.env.ORION_VAULT_ROOT = '/Users/example/Orion/vaults/uid123';
    vi.resetModules();
    paths = await import('../../../../src-tauri/sidecar/ccw/config/paths.mjs');
    const result = paths.getCcwProjectPaths('/Users/example/projects/foo');
    expect(result).not.toBeNull();
    expect(result).toHaveProperty('root');
    expect(result).toHaveProperty('sessions');
    expect(result).toHaveProperty('activeDir');
    expect(result).toHaveProperty('archiveDir');
    expect(result).toHaveProperty('checkpoints');
    expect(result).toHaveProperty('loops');
    expect(result).toHaveProperty('flows');
    expect(result).toHaveProperty('sessionState');
  });

  it('paths are under the vault ccw root', async () => {
    process.env.ORION_VAULT_ROOT = '/Users/example/Orion/vaults/uid123';
    vi.resetModules();
    paths = await import('../../../../src-tauri/sidecar/ccw/config/paths.mjs');
    const result = paths.getCcwProjectPaths('/Users/example/projects/foo');
    const ccwRoot = '/Users/example/Orion/vaults/uid123/.orion/ccw';
    expect(result.root).toContain(ccwRoot);
    expect(result.sessions).toContain(ccwRoot);
    expect(result.checkpoints).toContain(ccwRoot);
  });

  afterEach(() => {
    delete process.env.ORION_VAULT_ROOT;
  });
});
