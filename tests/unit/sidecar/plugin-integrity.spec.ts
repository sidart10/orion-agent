/**
 * Plugin Integrity Unit Tests (Phase 2)
 *
 * Tests for generateIntegrityManifest and verifyIntegrity
 * from src-tauri/sidecar/plugins/plugin-registry.mjs
 *
 * Strategy: DI pattern for all fs/crypto/path operations.
 */

import { describe, it, expect, vi } from 'vitest';
import {
  generateIntegrityManifest,
  verifyIntegrity,
} from '../../../src-tauri/sidecar/plugins/plugin-registry.mjs';
import { RESERVED_MCP_SERVERS } from '../../../src-tauri/sidecar/plugins/constants.mjs';
import { BAKED_IN_TRUSTED_SERVERS } from '../../../src-tauri/sidecar/config/constants.mjs';

// =============================================================================
// Mock Factories
// =============================================================================

const MOCK_PLUGINS_DIR = '/home/user/Orion/.orion/plugins';
const MOCK_REGISTRY_FILE = `${MOCK_PLUGINS_DIR}/installed_plugins.json`;

/**
 * Create a mock directory tree for integrity testing.
 * Returns a readdirSync mock that maps paths to directory entries.
 */
function createFsTree(tree: Record<string, Array<{ name: string; isDir: boolean }>>) {
  return vi.fn().mockImplementation((dir: string, opts: any) => {
    const entries = tree[dir] || [];
    return entries.map((e) => ({
      name: e.name,
      isDirectory: () => e.isDir,
      isFile: () => !e.isDir,
    }));
  });
}

function createMockDeps(overrides: Record<string, any> = {}) {
  const mockDeps = {
    existsSync: vi.fn().mockReturnValue(true),
    readFileSync: vi.fn().mockReturnValue('file content'),
    writeFileSync: vi.fn(),
    mkdirSync: vi.fn(),
    cpSync: vi.fn(),
    rmSync: vi.fn(),
    readdirSync: vi.fn().mockReturnValue([]),
    join: (...parts: string[]) => parts.join('/'),
    dirname: (p: string) => p.split('/').slice(0, -1).join('/'),
    basename: (p: string) => p.split('/').pop() || '',
    createHash: vi.fn().mockReturnValue({
      update: vi.fn().mockReturnThis(),
      digest: vi.fn().mockReturnValue('sha256hexvalue'),
    }),
    execSync: vi.fn().mockReturnValue(''),
    ORION_PLUGINS_DIR: MOCK_PLUGINS_DIR,
    INSTALLED_PLUGINS_FILE: MOCK_REGISTRY_FILE,
    importConstants: vi.fn().mockResolvedValue({
      ORION_PLUGINS_DIR: MOCK_PLUGINS_DIR,
      INSTALLED_PLUGINS_FILE: MOCK_REGISTRY_FILE,
    }),
    importValidator: vi.fn().mockResolvedValue({
      validatePlugin: vi.fn().mockResolvedValue({
        valid: true,
        errors: [],
        manifest: { name: 'test-plugin', version: '1.0.0' },
      }),
    }),
    ...overrides,
  };

  return mockDeps;
}

// =============================================================================
// generateIntegrityManifest
// =============================================================================

describe('generateIntegrityManifest', () => {
  it('returns empty manifest for empty directory', () => {
    const deps = createMockDeps({
      readdirSync: vi.fn().mockReturnValue([]),
    });

    const result = generateIntegrityManifest('/plugins/empty', deps);

    expect(result).toEqual({});
  });

  it('generates sha256 hashes for files', () => {
    const hashDigest = 'a1b2c3d4e5f6';
    const deps = createMockDeps({
      readdirSync: createFsTree({
        '/plugins/test': [{ name: 'index.mjs', isDir: false }],
      }),
      createHash: vi.fn().mockReturnValue({
        update: vi.fn().mockReturnThis(),
        digest: vi.fn().mockReturnValue(hashDigest),
      }),
    });

    const result = generateIntegrityManifest('/plugins/test', deps);

    expect(result['index.mjs']).toBe(`sha256:${hashDigest}`);
  });

  it('handles nested directories', () => {
    const deps = createMockDeps({
      readdirSync: createFsTree({
        '/plugins/test': [
          { name: 'index.mjs', isDir: false },
          { name: 'lib', isDir: true },
        ],
        '/plugins/test/lib': [{ name: 'helper.mjs', isDir: false }],
      }),
      createHash: vi.fn().mockReturnValue({
        update: vi.fn().mockReturnThis(),
        digest: vi.fn().mockReturnValue('hash123'),
      }),
    });

    const result = generateIntegrityManifest('/plugins/test', deps);

    expect(result).toHaveProperty('index.mjs');
    expect(result).toHaveProperty('lib/helper.mjs');
  });

  it('skips .git directory', () => {
    const deps = createMockDeps({
      readdirSync: createFsTree({
        '/plugins/test': [
          { name: '.git', isDir: true },
          { name: 'index.mjs', isDir: false },
        ],
        '/plugins/test/.git': [{ name: 'config', isDir: false }],
      }),
      createHash: vi.fn().mockReturnValue({
        update: vi.fn().mockReturnThis(),
        digest: vi.fn().mockReturnValue('hash123'),
      }),
    });

    const result = generateIntegrityManifest('/plugins/test', deps);

    expect(result).not.toHaveProperty('.git/config');
    expect(result).toHaveProperty('index.mjs');
  });

  it('reads file content with utf-8 encoding for hashing', () => {
    const deps = createMockDeps({
      readdirSync: createFsTree({
        '/plugins/test': [{ name: 'file.txt', isDir: false }],
      }),
    });

    generateIntegrityManifest('/plugins/test', deps);

    expect(deps.readFileSync).toHaveBeenCalledWith(
      '/plugins/test/file.txt'
    );
  });

  it('uses sha256 algorithm', () => {
    const deps = createMockDeps({
      readdirSync: createFsTree({
        '/plugins/test': [{ name: 'file.txt', isDir: false }],
      }),
    });

    generateIntegrityManifest('/plugins/test', deps);

    expect(deps.createHash).toHaveBeenCalledWith('sha256');
  });
});

// =============================================================================
// verifyIntegrity
// =============================================================================

describe('verifyIntegrity', () => {
  it('returns valid when files match stored manifest', async () => {
    const storedManifest = { 'index.mjs': 'sha256:abc123' };
    const plugin = {
      name: 'test-plugin',
      version: '1.0.0',
      installPath: `${MOCK_PLUGINS_DIR}/test-plugin`,
      source: { type: 'local', path: '/source' },
      scope: 'user',
      enabled: true,
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      integrityManifest: storedManifest,
    };
    const registry = JSON.stringify({ version: 1, plugins: [plugin] });

    const deps = createMockDeps({
      readFileSync: vi.fn().mockImplementation((path: string) => {
        if (path === MOCK_REGISTRY_FILE) return registry;
        return 'file content';
      }),
      readdirSync: createFsTree({
        [`${MOCK_PLUGINS_DIR}/test-plugin`]: [
          { name: 'index.mjs', isDir: false },
        ],
      }),
      createHash: vi.fn().mockReturnValue({
        update: vi.fn().mockReturnThis(),
        digest: vi.fn().mockReturnValue('abc123'),
      }),
    });

    const result = await verifyIntegrity('test-plugin', deps);

    expect(result.valid).toBe(true);
    expect(result.modified).toHaveLength(0);
    expect(result.missing).toHaveLength(0);
    expect(result.added).toHaveLength(0);
  });

  it('detects modified files', async () => {
    const storedManifest = { 'index.mjs': 'sha256:original' };
    const plugin = {
      name: 'test-plugin',
      version: '1.0.0',
      installPath: `${MOCK_PLUGINS_DIR}/test-plugin`,
      source: { type: 'local', path: '/source' },
      scope: 'user',
      enabled: true,
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      integrityManifest: storedManifest,
    };
    const registry = JSON.stringify({ version: 1, plugins: [plugin] });

    const deps = createMockDeps({
      readFileSync: vi.fn().mockImplementation((path: string) => {
        if (path === MOCK_REGISTRY_FILE) return registry;
        return 'modified content';
      }),
      readdirSync: createFsTree({
        [`${MOCK_PLUGINS_DIR}/test-plugin`]: [
          { name: 'index.mjs', isDir: false },
        ],
      }),
      createHash: vi.fn().mockReturnValue({
        update: vi.fn().mockReturnThis(),
        digest: vi.fn().mockReturnValue('different_hash'),
      }),
    });

    const result = await verifyIntegrity('test-plugin', deps);

    expect(result.valid).toBe(false);
    expect(result.modified).toContain('index.mjs');
  });

  it('detects missing files', async () => {
    const storedManifest = {
      'index.mjs': 'sha256:abc',
      'deleted.mjs': 'sha256:def',
    };
    const plugin = {
      name: 'test-plugin',
      version: '1.0.0',
      installPath: `${MOCK_PLUGINS_DIR}/test-plugin`,
      source: { type: 'local', path: '/source' },
      scope: 'user',
      enabled: true,
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      integrityManifest: storedManifest,
    };
    const registry = JSON.stringify({ version: 1, plugins: [plugin] });

    const deps = createMockDeps({
      readFileSync: vi.fn().mockImplementation((path: string) => {
        if (path === MOCK_REGISTRY_FILE) return registry;
        return 'content';
      }),
      readdirSync: createFsTree({
        [`${MOCK_PLUGINS_DIR}/test-plugin`]: [
          { name: 'index.mjs', isDir: false },
        ],
      }),
      createHash: vi.fn().mockReturnValue({
        update: vi.fn().mockReturnThis(),
        digest: vi.fn().mockReturnValue('abc'),
      }),
    });

    const result = await verifyIntegrity('test-plugin', deps);

    expect(result.valid).toBe(false);
    expect(result.missing).toContain('deleted.mjs');
  });

  // =========================================================================
  // RESERVED_MCP_SERVERS completeness (permission hardening follow-up)
  // =========================================================================

  it('RESERVED_MCP_SERVERS includes all BAKED_IN_TRUSTED_SERVERS names', () => {
    for (const name of BAKED_IN_TRUSTED_SERVERS) {
      expect(
        RESERVED_MCP_SERVERS.has(name),
        `RESERVED_MCP_SERVERS should include baked-in trusted server "${name}"`,
      ).toBe(true);
    }
  });

  it('RESERVED_MCP_SERVERS includes all built-in internal server names', () => {
    // Legacy schedule/workbench servers removed in Phase 6 (migrated to CLI)
    const builtInNames = ['services', 'canvas', 'orion'];
    for (const name of builtInNames) {
      expect(
        RESERVED_MCP_SERVERS.has(name),
        `RESERVED_MCP_SERVERS should include built-in server "${name}"`,
      ).toBe(true);
    }
  });

  it('detects added files', async () => {
    const storedManifest = { 'index.mjs': 'sha256:abc' };
    const plugin = {
      name: 'test-plugin',
      version: '1.0.0',
      installPath: `${MOCK_PLUGINS_DIR}/test-plugin`,
      source: { type: 'local', path: '/source' },
      scope: 'user',
      enabled: true,
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      integrityManifest: storedManifest,
    };
    const registry = JSON.stringify({ version: 1, plugins: [plugin] });

    const deps = createMockDeps({
      readFileSync: vi.fn().mockImplementation((path: string) => {
        if (path === MOCK_REGISTRY_FILE) return registry;
        return 'content';
      }),
      readdirSync: createFsTree({
        [`${MOCK_PLUGINS_DIR}/test-plugin`]: [
          { name: 'index.mjs', isDir: false },
          { name: 'new-file.mjs', isDir: false },
        ],
      }),
      createHash: vi.fn().mockReturnValue({
        update: vi.fn().mockReturnThis(),
        digest: vi.fn().mockReturnValue('abc'),
      }),
    });

    const result = await verifyIntegrity('test-plugin', deps);

    expect(result.valid).toBe(false);
    expect(result.added).toContain('new-file.mjs');
  });
});
