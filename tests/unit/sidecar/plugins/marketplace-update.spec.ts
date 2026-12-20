/**
 * Marketplace Update & Manifest Index Tests (Phase 2)
 *
 * Tests for:
 * 1. updatePlugin() marketplace source support (G5 fix)
 * 2. Manifest index build during syncMarketplace()
 * 3. listMarketplacePlugins() reading from manifest index
 * 4. Clone timeout increase to 120s
 *
 * Uses DI pattern consistent with plugin-loader.spec.ts
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

import {
  updatePlugin,
  readRegistry,
  writeRegistry,
  installFromMarketplace,
} from '../../../../src-tauri/sidecar/plugins/plugin-registry.mjs';

import {
  syncMarketplace,
  syncMarketplaceIfStale,
  listMarketplacePlugins,
  buildManifestIndex,
} from '../../../../src-tauri/sidecar/plugins/marketplace-sync.mjs';

// =============================================================================
// Fixtures
// =============================================================================

const FAKE_PLUGINS_DIR = '/fake/.orion/plugins';
const FAKE_REGISTRY_FILE = '/fake/.orion/plugins/installed_plugins.json';
const FAKE_MARKETPLACES_DIR = '/fake/.orion/plugins/marketplaces';
const FAKE_CACHE_DIR = '/fake/.orion/plugins/cache';
const FAKE_MANIFESTS_DIR = '/fake/.orion/plugins/.install-manifests';

function makeMarketplacePlugin(name: string) {
  return {
    name,
    version: '1.0.0',
    installPath: `/fake/.orion/plugins/cache/test-market/${name}/1.0.0`,
    source: { type: 'marketplace', marketplace: 'test-market', dirName: name },
    scope: 'user',
    enabled: true,
    installedAt: '2026-03-13T00:00:00.000Z',
    updatedAt: '2026-03-13T00:00:00.000Z',
  };
}

function makeRegistry(plugins: object[]) {
  return { version: 1, plugins };
}

// =============================================================================
// updatePlugin — marketplace source (G5 fix)
// =============================================================================

describe('updatePlugin — marketplace source', () => {
  it('should sync marketplace and reinstall for marketplace-sourced plugins', async () => {
    const plugin = makeMarketplacePlugin('my-plugin');
    const registry = makeRegistry([plugin]);

    // Track calls
    const syncCalled: string[] = [];
    const installCalled: { marketplace: string; dirName: string }[] = [];

    const updatedEntry = {
      ...plugin,
      version: '1.1.0',
      updatedAt: '2026-03-13T01:00:00.000Z',
    };

    const deps: Record<string, any> = {
      existsSync: vi.fn().mockReturnValue(true),
      readFileSync: vi.fn().mockReturnValue(JSON.stringify(registry)),
      writeFileSync: vi.fn(),
      mkdirSync: vi.fn(),
      cpSync: vi.fn(),
      rmSync: vi.fn(),
      readdirSync: vi.fn().mockReturnValue([]),
      join: vi.fn((...args: string[]) => args.join('/')),
      dirname: vi.fn((p: string) => p.split('/').slice(0, -1).join('/')),
      basename: vi.fn((p: string) => p.split('/').pop()),
      createHash: vi.fn(),
      execSync: vi.fn(),
      tmpdir: vi.fn(() => '/tmp'),
      ORION_PLUGINS_DIR: FAKE_PLUGINS_DIR,
      INSTALLED_PLUGINS_FILE: FAKE_REGISTRY_FILE,
      importConstants: () =>
        Promise.resolve({
          ORION_PLUGINS_DIR: FAKE_PLUGINS_DIR,
          INSTALLED_PLUGINS_FILE: FAKE_REGISTRY_FILE,
          MARKETPLACES_DIR: FAKE_MARKETPLACES_DIR,
          PLUGIN_CACHE_DIR: FAKE_CACHE_DIR,
          INSTALL_MANIFESTS_DIR: FAKE_MANIFESTS_DIR,
          PLUGIN_MANIFEST_DIR: '.claude-plugin',
          PLUGIN_MANIFEST_FILE: 'plugin.json',
        }),
      importValidator: () =>
        Promise.resolve({
          validatePlugin: vi.fn().mockResolvedValue({
            valid: true,
            errors: [],
            manifest: { name: 'my-plugin', version: '1.1.0' },
          }),
        }),
      importMarketplaceSync: () =>
        Promise.resolve({
          syncMarketplace: vi.fn().mockImplementation((name: string) => {
            syncCalled.push(name);
            return { path: `${FAKE_MARKETPLACES_DIR}/${name}`, commitSha: 'abc123', isNew: false };
          }),
        }),
    };

    // P4 added an `options` middle parameter — deps ride third.
    const result = await updatePlugin('my-plugin', {}, deps);

    // syncMarketplace should have been called with the marketplace name
    expect(syncCalled).toContain('test-market');

    // The result should be a fresh entry from installFromMarketplace
    expect(result).toBeDefined();
    expect((result as any).name).toBe('my-plugin');
  });

  it('should throw for unknown plugin name', async () => {
    const registry = makeRegistry([]);

    const deps: Record<string, any> = {
      existsSync: vi.fn().mockReturnValue(true),
      readFileSync: vi.fn().mockReturnValue(JSON.stringify(registry)),
      writeFileSync: vi.fn(),
      mkdirSync: vi.fn(),
      join: vi.fn((...args: string[]) => args.join('/')),
      dirname: vi.fn((p: string) => p.split('/').slice(0, -1).join('/')),
      ORION_PLUGINS_DIR: FAKE_PLUGINS_DIR,
      INSTALLED_PLUGINS_FILE: FAKE_REGISTRY_FILE,
      importConstants: () => Promise.resolve({}),
      importValidator: () => Promise.resolve({}),
    };

    await expect(updatePlugin('nonexistent', {}, deps)).rejects.toThrow('not found');
  });

  it('should NOT throw "not yet supported" for marketplace source', async () => {
    const plugin = makeMarketplacePlugin('test-plugin');
    const registry = makeRegistry([plugin]);

    const deps: Record<string, any> = {
      existsSync: vi.fn().mockReturnValue(true),
      readFileSync: vi.fn().mockReturnValue(JSON.stringify(registry)),
      writeFileSync: vi.fn(),
      mkdirSync: vi.fn(),
      cpSync: vi.fn(),
      rmSync: vi.fn(),
      readdirSync: vi.fn().mockReturnValue([]),
      join: vi.fn((...args: string[]) => args.join('/')),
      dirname: vi.fn((p: string) => p.split('/').slice(0, -1).join('/')),
      basename: vi.fn((p: string) => p.split('/').pop()),
      createHash: vi.fn(),
      execSync: vi.fn().mockReturnValue('abc123\n'),
      tmpdir: vi.fn(() => '/tmp'),
      ORION_PLUGINS_DIR: FAKE_PLUGINS_DIR,
      INSTALLED_PLUGINS_FILE: FAKE_REGISTRY_FILE,
      importConstants: () =>
        Promise.resolve({
          ORION_PLUGINS_DIR: FAKE_PLUGINS_DIR,
          INSTALLED_PLUGINS_FILE: FAKE_REGISTRY_FILE,
          MARKETPLACES_DIR: FAKE_MARKETPLACES_DIR,
          PLUGIN_CACHE_DIR: FAKE_CACHE_DIR,
          INSTALL_MANIFESTS_DIR: FAKE_MANIFESTS_DIR,
          PLUGIN_MANIFEST_DIR: '.claude-plugin',
          PLUGIN_MANIFEST_FILE: 'plugin.json',
        }),
      importValidator: () =>
        Promise.resolve({
          validatePlugin: vi.fn().mockResolvedValue({
            valid: true,
            errors: [],
            manifest: { name: 'test-plugin', version: '1.0.0' },
          }),
        }),
      importMarketplaceSync: () =>
        Promise.resolve({
          syncMarketplace: vi.fn().mockReturnValue({
            path: `${FAKE_MARKETPLACES_DIR}/test-market`,
            commitSha: 'abc123',
            isNew: false,
          }),
        }),
    };

    // This should NOT throw "not yet supported"
    await expect(updatePlugin('test-plugin', {}, deps)).resolves.toBeDefined();
  });
});

// =============================================================================
// buildManifestIndex
// =============================================================================

describe('buildManifestIndex', () => {
  it('should scan plugin directories and write .manifest-index.json', () => {
    const fakeMarketplacePath = '/fake/marketplaces/test-market';

    // Simulate directory entries: two plugins and .git
    const topLevelEntries = [
      { name: 'plugin-a', isDirectory: () => true, isFile: () => false },
      { name: 'plugin-b', isDirectory: () => true, isFile: () => false },
      { name: '.git', isDirectory: () => true, isFile: () => false },
      { name: '.github', isDirectory: () => true, isFile: () => false },
      { name: 'README.md', isDirectory: () => false, isFile: () => true },
    ];

    // plugin-a has a standard manifest, plugin-b has a root manifest
    const manifestA = JSON.stringify({
      name: 'plugin-a',
      description: 'First plugin',
      version: '1.0.0',
    });
    const manifestB = JSON.stringify({
      name: 'plugin-b',
      description: 'Second plugin',
      version: '2.0.0',
    });

    let writtenPath = '';
    let writtenContent = '';

    const deps = {
      readdirSync: vi.fn().mockReturnValue(topLevelEntries),
      readFileSync: vi.fn().mockImplementation((path: string) => {
        if (path.includes('plugin-a/.claude-plugin/plugin.json')) return manifestA;
        if (path.includes('plugin-b/plugin.json')) return manifestB;
        throw new Error('ENOENT');
      }),
      writeFileSync: vi.fn().mockImplementation((path: string, content: string) => {
        writtenPath = path;
        writtenContent = content;
      }),
      existsSync: vi.fn().mockImplementation((path: string) => {
        if (path.includes('plugin-a/.claude-plugin/plugin.json')) return true;
        if (path.includes('plugin-a/plugin.json')) return false;
        if (path.includes('plugin-b/.claude-plugin/plugin.json')) return false;
        if (path.includes('plugin-b/plugin.json')) return true;
        return false;
      }),
      join: vi.fn((...args: string[]) => args.join('/')),
      PLUGIN_MANIFEST_DIR: '.claude-plugin',
      PLUGIN_MANIFEST_FILE: 'plugin.json',
    };

    buildManifestIndex(fakeMarketplacePath, deps);

    // Should have written to .manifest-index.json in the marketplace dir
    expect(writtenPath).toBe('/fake/marketplaces/test-market/.manifest-index.json');
    expect(writtenContent).toBeTruthy();

    const index = JSON.parse(writtenContent);
    expect(index.generatedAt).toBeDefined();
    expect(index.plugins).toHaveLength(2);

    const pluginA = index.plugins.find((p: any) => p.name === 'plugin-a');
    const pluginB = index.plugins.find((p: any) => p.name === 'plugin-b');

    expect(pluginA).toEqual({
      name: 'plugin-a',
      dirName: 'plugin-a',
      description: 'First plugin',
      version: '1.0.0',
      author: undefined,
      keywords: [],
      agentCount: 0,
      skillCount: 0,
      commandCount: 0,
    });
    expect(pluginB).toEqual({
      name: 'plugin-b',
      dirName: 'plugin-b',
      description: 'Second plugin',
      version: '2.0.0',
      author: undefined,
      keywords: [],
      agentCount: 0,
      skillCount: 0,
      commandCount: 0,
    });
  });

  it('enriches entries with author, keywords, and component counts', () => {
    const fakeMarketplacePath = '/fake/marketplaces/test-market';

    const topLevelEntries = [{ name: 'rich-plugin', isDirectory: () => true, isFile: () => false }];
    const agentEntries = [
      { name: 'helper.md', isDirectory: () => false, isFile: () => true },
      { name: 'notes.txt', isDirectory: () => false, isFile: () => true },
    ];
    const skillEntries = [
      { name: 'skill-a', isDirectory: () => true, isFile: () => false },
      { name: 'skill-b', isDirectory: () => true, isFile: () => false },
      { name: 'README.md', isDirectory: () => false, isFile: () => true },
    ];
    const commandEntries = [{ name: 'run.md', isDirectory: () => false, isFile: () => true }];

    const manifest = JSON.stringify({
      name: 'rich-plugin',
      description: 'Enriched',
      version: '1.2.3',
      author: 'Orion',
      keywords: ['alpha', 'beta'],
    });

    let writtenContent = '';

    const deps = {
      readdirSync: vi.fn().mockImplementation((path: string) => {
        if (path.endsWith('rich-plugin/agents')) return agentEntries;
        if (path.endsWith('rich-plugin/skills')) return skillEntries;
        if (path.endsWith('rich-plugin/commands')) return commandEntries;
        return topLevelEntries;
      }),
      readFileSync: vi.fn().mockImplementation((path: string) => {
        if (path.includes('rich-plugin/.claude-plugin/plugin.json')) return manifest;
        throw new Error('ENOENT');
      }),
      writeFileSync: vi.fn().mockImplementation((_path: string, content: string) => {
        writtenContent = content;
      }),
      existsSync: vi.fn().mockImplementation((path: string) => {
        if (path.includes('rich-plugin/.claude-plugin/plugin.json')) return true;
        if (path.endsWith('rich-plugin/agents')) return true;
        if (path.endsWith('rich-plugin/skills')) return true;
        if (path.endsWith('rich-plugin/commands')) return true;
        return false;
      }),
      join: vi.fn((...args: string[]) => args.join('/')),
      PLUGIN_MANIFEST_DIR: '.claude-plugin',
      PLUGIN_MANIFEST_FILE: 'plugin.json',
    };

    buildManifestIndex(fakeMarketplacePath, deps);

    const index = JSON.parse(writtenContent);
    expect(index.plugins).toHaveLength(1);
    expect(index.plugins[0]).toEqual({
      name: 'rich-plugin',
      dirName: 'rich-plugin',
      description: 'Enriched',
      version: '1.2.3',
      author: 'Orion',
      keywords: ['alpha', 'beta'],
      agentCount: 1,
      skillCount: 2,
      commandCount: 1,
    });
  });

  it('should skip directories with no valid manifest', () => {
    const fakeMarketplacePath = '/fake/marketplaces/test-market';

    const topLevelEntries = [
      { name: 'valid-plugin', isDirectory: () => true, isFile: () => false },
      { name: 'no-manifest', isDirectory: () => true, isFile: () => false },
    ];

    const manifest = JSON.stringify({
      name: 'valid-plugin',
      description: 'Works',
      version: '1.0.0',
    });

    let writtenContent = '';

    const deps = {
      readdirSync: vi.fn().mockReturnValue(topLevelEntries),
      readFileSync: vi.fn().mockImplementation((path: string) => {
        if (path.includes('valid-plugin/.claude-plugin/plugin.json')) return manifest;
        throw new Error('ENOENT');
      }),
      writeFileSync: vi.fn().mockImplementation((_path: string, content: string) => {
        writtenContent = content;
      }),
      existsSync: vi.fn().mockImplementation((path: string) => {
        if (path.includes('valid-plugin/.claude-plugin/plugin.json')) return true;
        return false;
      }),
      join: vi.fn((...args: string[]) => args.join('/')),
      PLUGIN_MANIFEST_DIR: '.claude-plugin',
      PLUGIN_MANIFEST_FILE: 'plugin.json',
    };

    buildManifestIndex(fakeMarketplacePath, deps);

    const index = JSON.parse(writtenContent);
    expect(index.plugins).toHaveLength(1);
    expect(index.plugins[0].name).toBe('valid-plugin');
  });
});

// =============================================================================
// listMarketplacePlugins — reads from manifest index
// =============================================================================

describe('listMarketplacePlugins — manifest index', () => {
  it('should read from .manifest-index.json when available', () => {
    const indexContent = JSON.stringify({
      generatedAt: '2026-03-13T00:00:00.000Z',
      plugins: [
        { name: 'plugin-a', dirName: 'plugin-a', description: 'First', version: '1.0.0' },
        { name: 'plugin-b', dirName: 'plugin-b', description: 'Second', version: '2.0.0' },
      ],
    });

    const deps = {
      existsSync: vi.fn().mockImplementation((path: string) => {
        if (path.includes('.manifest-index.json')) return true;
        if (path === `${FAKE_MARKETPLACES_DIR}/test-market`) return true;
        return false;
      }),
      readFileSync: vi.fn().mockImplementation((path: string) => {
        if (path.includes('.manifest-index.json')) return indexContent;
        throw new Error('ENOENT');
      }),
      readdirSync: vi.fn(),
      join: vi.fn((...args: string[]) => args.join('/')),
      MARKETPLACES_DIR: FAKE_MARKETPLACES_DIR,
      PLUGIN_MANIFEST_DIR: '.claude-plugin',
      PLUGIN_MANIFEST_FILE: 'plugin.json',
    };

    const result = listMarketplacePlugins('test-market', deps);

    expect(result).toHaveLength(2);
    expect(result[0].name).toBe('plugin-a');
    expect(result[0].dirName).toBe('plugin-a');
    expect(result[1].name).toBe('plugin-b');

    // Should NOT have called readdirSync (read from index)
    expect(deps.readdirSync).not.toHaveBeenCalled();
  });

  it('should fall back to directory scan when index is missing', () => {
    const topLevelEntries = [{ name: 'plugin-c', isDirectory: () => true, isFile: () => false }];

    const manifest = JSON.stringify({
      name: 'plugin-c',
      description: 'Fallback plugin',
      version: '3.0.0',
    });

    const deps = {
      existsSync: vi.fn().mockImplementation((path: string) => {
        if (path.includes('.manifest-index.json')) return false;
        if (path === `${FAKE_MARKETPLACES_DIR}/test-market`) return true;
        if (path.includes('plugin-c/.claude-plugin/plugin.json')) return true;
        return false;
      }),
      readFileSync: vi.fn().mockImplementation((path: string) => {
        if (path.includes('plugin-c/.claude-plugin/plugin.json')) return manifest;
        throw new Error('ENOENT');
      }),
      readdirSync: vi.fn().mockReturnValue(topLevelEntries),
      join: vi.fn((...args: string[]) => args.join('/')),
      MARKETPLACES_DIR: FAKE_MARKETPLACES_DIR,
      PLUGIN_MANIFEST_DIR: '.claude-plugin',
      PLUGIN_MANIFEST_FILE: 'plugin.json',
    };

    const result = listMarketplacePlugins('test-market', deps);

    expect(result).toHaveLength(1);
    expect(result[0].name).toBe('plugin-c');

    // SHOULD have called readdirSync (no index available)
    expect(deps.readdirSync).toHaveBeenCalled();
  });
});

// =============================================================================
// syncMarketplace — clone timeout
// =============================================================================

describe('syncMarketplace — clone timeout', () => {
  it('should use 120s timeout for git clone', () => {
    const known = {
      version: 1,
      marketplaces: {
        'test-market': { repo: 'test-org/test-repo', description: 'Test' },
      },
    };

    // Mock getKnownMarketplaces to return our test data
    // Since syncMarketplace reads from file, we need to intercept the call
    const deps = {
      existsSync: vi.fn().mockReturnValue(false), // no .git = will clone
      mkdirSync: vi.fn(),
      execSync: vi.fn().mockReturnValue('abc123\n'),
      log: vi.fn(),
      getKnownMarketplaces: vi.fn().mockReturnValue(known),
      join: vi.fn((...args: string[]) => args.join('/')),
      MARKETPLACES_DIR: FAKE_MARKETPLACES_DIR,
    };

    syncMarketplace('test-market', deps);

    // Verify git clone was called with 120000ms timeout
    const cloneCall = deps.execSync.mock.calls.find(
      (call: any[]) => typeof call[0] === 'string' && call[0].includes('git clone'),
    );
    expect(cloneCall).toBeDefined();
    expect(cloneCall![1]).toMatchObject({ timeout: 120000 });
  });
});

// =============================================================================
// syncMarketplace — ff-only pull self-heal
// =============================================================================

describe('syncMarketplace — pull failure self-heal', () => {
  const known = {
    version: 1,
    marketplaces: {
      'test-market': { repo: 'test-org/test-repo', description: 'Test' },
    },
  };
  const localPath = `${FAKE_MARKETPLACES_DIR}/test-market`;
  const tmpPath = `${localPath}.reclone`;

  function makeDeps(execSync: any) {
    return {
      existsSync: vi.fn().mockImplementation((path: string) => path.endsWith('/.git')),
      mkdirSync: vi.fn(),
      execSync,
      rmSync: vi.fn(),
      renameSync: vi.fn(),
      readFileSync: vi.fn(),
      log: vi.fn(),
      getKnownMarketplaces: vi.fn().mockReturnValue(known),
      join: vi.fn((...args: string[]) => args.join('/')),
      MARKETPLACES_DIR: FAKE_MARKETPLACES_DIR,
    };
  }

  it('re-clones once into a temp path and swaps when ff-only pull fails (force-pushed remote)', () => {
    const execSync = vi.fn().mockImplementation((cmd: string) => {
      if (cmd.includes('git pull')) throw new Error('fatal: Not possible to fast-forward');
      return 'abc123\n';
    });
    const deps = makeDeps(execSync);

    const result = syncMarketplace('test-market', deps);

    const cloneCall = execSync.mock.calls.find(
      (call: any[]) => typeof call[0] === 'string' && call[0].includes('git clone'),
    );
    expect(cloneCall).toBeDefined();
    expect(cloneCall![0]).toContain(tmpPath);
    expect(deps.rmSync).toHaveBeenCalledWith(localPath, { recursive: true, force: true });
    expect(deps.renameSync).toHaveBeenCalledWith(tmpPath, localPath);
    expect(result.isNew).toBe(true);
  });

  it('preserves the existing clone when the re-clone also fails (offline → serve stale)', () => {
    const execSync = vi.fn().mockImplementation((cmd: string) => {
      if (cmd.includes('git pull')) throw new Error('fatal: unable to access');
      if (cmd.includes('git clone')) throw new Error('fatal: could not resolve host');
      return 'abc123\n';
    });
    const deps = makeDeps(execSync);

    expect(() => syncMarketplace('test-market', deps)).toThrow('could not resolve host');

    // Only the temp path is cleaned up — the existing clone is never deleted
    expect(deps.rmSync).not.toHaveBeenCalledWith(localPath, expect.anything());
    expect(deps.renameSync).not.toHaveBeenCalled();
  });
});

// =============================================================================
// syncMarketplaceIfStale
// =============================================================================

describe('syncMarketplaceIfStale', () => {
  const known = {
    version: 1,
    marketplaces: {
      'test-market': { repo: 'test-org/test-repo', description: 'Test' },
    },
  };
  const localPath = `${FAKE_MARKETPLACES_DIR}/test-market`;
  const indexPath = `${localPath}/.manifest-index.json`;

  function makeDeps(generatedAt: string | null) {
    return {
      existsSync: vi.fn().mockImplementation((path: string) => {
        if (path === indexPath) return generatedAt !== null;
        if (path.endsWith('/.git')) return true;
        return false;
      }),
      readFileSync: vi.fn().mockImplementation((path: string) => {
        if (path === indexPath && generatedAt !== null) {
          return JSON.stringify({ generatedAt, plugins: [] });
        }
        throw new Error('ENOENT');
      }),
      mkdirSync: vi.fn(),
      execSync: vi.fn().mockReturnValue('abc123\n'),
      rmSync: vi.fn(),
      renameSync: vi.fn(),
      log: vi.fn(),
      getKnownMarketplaces: vi.fn().mockReturnValue(known),
      join: vi.fn((...args: string[]) => args.join('/')),
      MARKETPLACES_DIR: FAKE_MARKETPLACES_DIR,
    };
  }

  it('skips git entirely when the index is fresh', () => {
    const deps = makeDeps(new Date().toISOString());

    const result = syncMarketplaceIfStale('test-market', 15 * 60_000, deps);

    expect(result).toEqual({ path: localPath, skipped: true });
    expect(deps.execSync).not.toHaveBeenCalled();
  });

  it('runs a full sync when the index is stale', () => {
    const staleAt = new Date(Date.now() - 60 * 60_000).toISOString();
    const deps = makeDeps(staleAt);

    const result = syncMarketplaceIfStale('test-market', 15 * 60_000, deps);

    expect(result.skipped).toBeUndefined();
    const pullCall = deps.execSync.mock.calls.find(
      (call: any[]) => typeof call[0] === 'string' && call[0].includes('git pull'),
    );
    expect(pullCall).toBeDefined();
  });

  it('runs a full sync when the index is missing (never cloned)', () => {
    const deps = makeDeps(null);
    // No index AND no .git → clone path
    deps.existsSync = vi.fn().mockReturnValue(false);

    syncMarketplaceIfStale('test-market', 15 * 60_000, deps);

    const cloneCall = deps.execSync.mock.calls.find(
      (call: any[]) => typeof call[0] === 'string' && call[0].includes('git clone'),
    );
    expect(cloneCall).toBeDefined();
  });

  it('propagates a sync failure so the caller can degrade to the stale listing', () => {
    const staleAt = new Date(Date.now() - 60 * 60_000).toISOString();
    const deps = makeDeps(staleAt);
    deps.execSync = vi.fn().mockImplementation(() => {
      throw new Error('fatal: could not resolve host');
    });

    expect(() => syncMarketplaceIfStale('test-market', 15 * 60_000, deps)).toThrow(
      'could not resolve host',
    );
    // The existing clone was not destroyed — a subsequent list serves stale data
    expect(deps.rmSync).not.toHaveBeenCalledWith(localPath, expect.anything());
  });
});
