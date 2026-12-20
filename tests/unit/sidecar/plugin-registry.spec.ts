/**
 * Plugin Registry Unit Tests (Phase 2)
 *
 * Tests for src-tauri/sidecar/plugins/plugin-registry.mjs
 *
 * Strategy: DI pattern - inject mock fs/path/crypto/exec dependencies via _deps parameter.
 * Follows the same pattern as plugin-validator.spec.ts.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  readRegistry,
  writeRegistry,
  installPlugin,
  uninstallPlugin,
  setPluginEnabled,
  listPlugins,
  updatePlugin,
  installFromGithub,
  resolveDefaultBranch,
  isValidGithubRepo,
  isValidGitRef,
  deriveVerified,
  isTamperedResult,
  verifyPluginForLoad,
  clearLoadVerifyCache,
  isBlockedCommit,
} from '../../../src-tauri/sidecar/plugins/plugin-registry.mjs';

// =============================================================================
// Mock Factories
// =============================================================================

const MOCK_PLUGINS_DIR = '/home/user/Orion/.orion/plugins';
const MOCK_REGISTRY_FILE = `${MOCK_PLUGINS_DIR}/installed_plugins.json`;
const MOCK_CACHE_DIR = `${MOCK_PLUGINS_DIR}/cache`;
// A full 40-hex commit SHA — `installFromGithub` now requires the rev-parse pin to
// be a valid 40-hex SHA (P4-a) before it will install a github plugin.
const VALID_SHA = '0123456789abcdef0123456789abcdef01234567';

function createMockDeps(overrides: Record<string, any> = {}) {
  const emptyRegistry = { version: 1, plugins: [] };

  const mockDeps = {
    existsSync: vi.fn().mockReturnValue(true),
    readFileSync: vi.fn().mockReturnValue(JSON.stringify(emptyRegistry)),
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
      digest: vi.fn().mockReturnValue('abc123'),
    }),
    execSync: vi.fn().mockReturnValue(''),
    execFileSync: vi.fn().mockReturnValue(''),
    tmpdir: () => '/tmp',
    statSync: vi.fn().mockReturnValue({ mtimeMs: 1 }),
    relative: (from: string, to: string) =>
      to === from ? '' : to.startsWith(`${from}/`) ? to.slice(from.length + 1) : to,
    // Sync constants (used by readRegistry/writeRegistry/listPlugins/setPluginEnabled/deriveVerified)
    ORION_PLUGINS_DIR: MOCK_PLUGINS_DIR,
    INSTALLED_PLUGINS_FILE: MOCK_REGISTRY_FILE,
    PLUGIN_CACHE_DIR: MOCK_CACHE_DIR,
    // Async imports (used by installPlugin/uninstallPlugin/updatePlugin/installFromGithub)
    importConstants: vi.fn().mockResolvedValue({
      ORION_PLUGINS_DIR: MOCK_PLUGINS_DIR,
      INSTALLED_PLUGINS_FILE: MOCK_REGISTRY_FILE,
      PLUGIN_CACHE_DIR: MOCK_CACHE_DIR,
    }),
    importValidator: vi.fn().mockResolvedValue({
      validatePlugin: vi.fn().mockResolvedValue({
        valid: true,
        errors: [],
        manifest: { name: 'test-plugin', version: '1.0.0', description: 'Test' },
      }),
    }),
    importPostInstall: vi.fn().mockResolvedValue({
      detectPostInstall: vi.fn().mockReturnValue(null),
      runPostInstall: vi.fn().mockReturnValue({ success: true }),
    }),
    ...overrides,
  };

  return mockDeps;
}

function createRegistryWith(plugins: any[]) {
  return JSON.stringify({ version: 1, plugins });
}

const samplePlugin = {
  name: 'my-plugin',
  version: '1.0.0',
  installPath: `${MOCK_PLUGINS_DIR}/my-plugin`,
  source: { type: 'local', path: '/source/my-plugin' },
  scope: 'user',
  enabled: true,
  installedAt: '2026-02-19T00:00:00.000Z',
  updatedAt: '2026-02-19T00:00:00.000Z',
};

// =============================================================================
// readRegistry
// =============================================================================

describe('readRegistry', () => {
  it('returns empty registry when file does not exist', () => {
    const deps = createMockDeps({
      existsSync: vi.fn().mockReturnValue(false),
    });

    const result = readRegistry(deps);

    expect(result).toEqual({ version: 1, plugins: [] });
  });

  it('parses valid registry file', () => {
    const registry = { version: 1, plugins: [samplePlugin] };
    const deps = createMockDeps({
      readFileSync: vi.fn().mockReturnValue(JSON.stringify(registry)),
    });

    const result = readRegistry(deps);

    expect(result.version).toBe(1);
    expect(result.plugins).toHaveLength(1);
    expect((result.plugins[0] as any).name).toBe('my-plugin');
  });

  it('returns empty registry on corrupt JSON', () => {
    const deps = createMockDeps({
      readFileSync: vi.fn().mockReturnValue('not valid json {{{'),
    });

    const result = readRegistry(deps);

    expect(result).toEqual({ version: 1, plugins: [] });
  });

  it('reads from INSTALLED_PLUGINS_FILE path', () => {
    const deps = createMockDeps();

    readRegistry(deps);

    expect(deps.readFileSync).toHaveBeenCalledWith(MOCK_REGISTRY_FILE, 'utf-8');
  });
});

// =============================================================================
// writeRegistry
// =============================================================================

describe('writeRegistry', () => {
  it('writes registry as formatted JSON', () => {
    const registry = { version: 1, plugins: [samplePlugin] };
    const deps = createMockDeps();

    writeRegistry(registry, deps);

    expect(deps.writeFileSync).toHaveBeenCalledTimes(1);
    const [path, content] = deps.writeFileSync.mock.calls[0];
    expect(path).toBe(MOCK_REGISTRY_FILE);
    // Should be pretty-printed JSON
    const parsed = JSON.parse(content);
    expect(parsed.version).toBe(1);
    expect(parsed.plugins).toHaveLength(1);
  });

  it('creates parent directory if it does not exist', () => {
    const deps = createMockDeps();

    writeRegistry({ version: 1, plugins: [] }, deps);

    expect(deps.mkdirSync).toHaveBeenCalledWith(
      expect.stringContaining('plugins'),
      expect.objectContaining({ recursive: true }),
    );
  });

  it('writes valid JSON that can be re-read', () => {
    let written = '';
    const deps = createMockDeps({
      writeFileSync: vi.fn().mockImplementation((_: string, content: string) => {
        written = content;
      }),
    });

    const registry = { version: 1, plugins: [samplePlugin] };
    writeRegistry(registry, deps);

    // Should be parseable
    const parsed = JSON.parse(written);
    expect(parsed.version).toBe(1);
    expect(parsed.plugins[0].name).toBe('my-plugin');
  });
});

// =============================================================================
// installPlugin
// =============================================================================

describe('installPlugin', () => {
  it('validates the source directory before installing', async () => {
    const validateFn = vi.fn().mockResolvedValue({
      valid: true,
      errors: [],
      manifest: { name: 'test-plugin', version: '1.0.0' },
    });
    const deps = createMockDeps({
      importValidator: vi.fn().mockResolvedValue({
        validatePlugin: validateFn,
      }),
    });

    await installPlugin('/source/test-plugin', {}, deps);

    expect(validateFn).toHaveBeenCalledWith('/source/test-plugin', deps);
  });

  it('throws when validation fails', async () => {
    const deps = createMockDeps({
      importValidator: vi.fn().mockResolvedValue({
        validatePlugin: vi.fn().mockResolvedValue({
          valid: false,
          errors: ['No manifest', 'No components'],
          manifest: null,
        }),
      }),
    });

    await expect(installPlugin('/source/bad', {}, deps)).rejects.toThrow(
      'Invalid plugin: No manifest, No components',
    );
  });

  it('copies plugin files to install directory', async () => {
    const deps = createMockDeps();

    await installPlugin('/source/test-plugin', {}, deps);

    expect(deps.cpSync).toHaveBeenCalledWith(
      '/source/test-plugin',
      expect.stringContaining('test-plugin'),
      expect.objectContaining({ recursive: true }),
    );
  });

  it('creates install directory recursively', async () => {
    const deps = createMockDeps();

    await installPlugin('/source/test-plugin', {}, deps);

    expect(deps.mkdirSync).toHaveBeenCalledWith(
      expect.stringContaining('test-plugin'),
      expect.objectContaining({ recursive: true }),
    );
  });

  it('adds entry to registry', async () => {
    let writtenRegistry: any = null;
    const deps = createMockDeps({
      writeFileSync: vi.fn().mockImplementation((_: string, content: string) => {
        writtenRegistry = JSON.parse(content);
      }),
    });

    await installPlugin('/source/test-plugin', {}, deps);

    expect(writtenRegistry).not.toBeNull();
    expect(writtenRegistry.plugins).toHaveLength(1);
    expect(writtenRegistry.plugins[0].name).toBe('test-plugin');
    expect(writtenRegistry.plugins[0].enabled).toBe(true);
    expect(writtenRegistry.plugins[0].source.type).toBe('local');
    // P4: a user local install is unverified provenance.
    expect(writtenRegistry.plugins[0].verified).toBe(false);
  });

  it('replaces existing plugin with same name', async () => {
    const existingRegistry = createRegistryWith([
      { ...samplePlugin, name: 'test-plugin', version: '0.5.0' },
    ]);
    let writtenRegistry: any = null;
    const deps = createMockDeps({
      readFileSync: vi.fn().mockReturnValue(existingRegistry),
      writeFileSync: vi.fn().mockImplementation((_: string, content: string) => {
        writtenRegistry = JSON.parse(content);
      }),
    });

    await installPlugin('/source/test-plugin', {}, deps);

    expect(writtenRegistry.plugins).toHaveLength(1);
    expect(writtenRegistry.plugins[0].version).toBe('1.0.0');
  });

  it('uses manifest name for plugin entry', async () => {
    const deps = createMockDeps({
      importValidator: vi.fn().mockResolvedValue({
        validatePlugin: vi.fn().mockResolvedValue({
          valid: true,
          errors: [],
          manifest: { name: 'custom-name', version: '2.0.0' },
        }),
      }),
    });

    const entry = (await installPlugin('/source/dir-name', {}, deps)) as any;

    expect(entry.name).toBe('custom-name');
  });

  it('falls back to directory basename when manifest has no name', async () => {
    const deps = createMockDeps({
      importValidator: vi.fn().mockResolvedValue({
        validatePlugin: vi.fn().mockResolvedValue({
          valid: true,
          errors: [],
          manifest: null,
        }),
      }),
    });

    const entry = (await installPlugin('/source/dir-name', {}, deps)) as any;

    expect(entry.name).toBe('dir-name');
  });

  it('returns the created plugin entry', async () => {
    const deps = createMockDeps();

    const entry = await installPlugin('/source/test-plugin', {}, deps);

    expect(entry).toHaveProperty('name', 'test-plugin');
    expect(entry).toHaveProperty('version', '1.0.0');
    expect(entry).toHaveProperty('installPath');
    expect(entry).toHaveProperty('source');
    expect(entry).toHaveProperty('scope', 'user');
    expect(entry).toHaveProperty('enabled', true);
    expect(entry).toHaveProperty('installedAt');
    expect(entry).toHaveProperty('updatedAt');
  });

  it('respects scope option', async () => {
    const deps = createMockDeps();

    const entry = (await installPlugin('/source/test-plugin', { scope: 'project' }, deps)) as any;

    expect(entry.scope).toBe('project');
  });

  // P2: cliDependencies surface on the entry so the Rust install path can install them.
  it('surfaces manifest cliDependencies on the returned entry', async () => {
    const deps = createMockDeps({
      importValidator: vi.fn().mockResolvedValue({
        validatePlugin: vi.fn().mockResolvedValue({
          valid: true,
          errors: [],
          manifest: {
            name: 'notion-pack',
            version: '1.0.0',
            cliDependencies: [
              { source: 'catalog', ref: 'notion-cli' },
              { source: 'npm', ref: '@scope/tool', versionPolicy: 'exact' },
            ],
          },
        }),
      }),
    });

    const entry = (await installPlugin('/source/notion-pack', {}, deps)) as any;

    expect(entry.cliDependencies).toHaveLength(2);
    expect(entry.cliDependencies[0]).toEqual({ source: 'catalog', ref: 'notion-cli' });
  });

  it('persists cliDependencies into the written registry', async () => {
    const deps = createMockDeps({
      importValidator: vi.fn().mockResolvedValue({
        validatePlugin: vi.fn().mockResolvedValue({
          valid: true,
          errors: [],
          manifest: {
            name: 'notion-pack',
            version: '1.0.0',
            cliDependencies: [{ source: 'catalog', ref: 'notion-cli' }],
          },
        }),
      }),
    });

    await installPlugin('/source/notion-pack', {}, deps);

    // Last writeFileSync call is the registry write.
    const writes = (deps.writeFileSync as any).mock.calls;
    const registryWrite = writes.find(([p]: [string]) => p === MOCK_REGISTRY_FILE);
    expect(registryWrite).toBeDefined();
    const persisted = JSON.parse(registryWrite[1]);
    expect(persisted.plugins[0].cliDependencies).toEqual([
      { source: 'catalog', ref: 'notion-cli' },
    ]);
  });

  it('omits cliDependencies when the manifest declares none', async () => {
    const deps = createMockDeps();

    const entry = (await installPlugin('/source/test-plugin', {}, deps)) as any;

    expect(entry.cliDependencies).toBeUndefined();
  });
});

// =============================================================================
// uninstallPlugin
// =============================================================================

describe('uninstallPlugin', () => {
  it('removes plugin from registry', async () => {
    const existingRegistry = createRegistryWith([samplePlugin]);
    let writtenRegistry: any = null;
    const deps = createMockDeps({
      readFileSync: vi.fn().mockReturnValue(existingRegistry),
      writeFileSync: vi.fn().mockImplementation((_: string, content: string) => {
        writtenRegistry = JSON.parse(content);
      }),
    });

    await uninstallPlugin('my-plugin', deps);

    expect(writtenRegistry.plugins).toHaveLength(0);
  });

  it('deletes plugin directory', async () => {
    const existingRegistry = createRegistryWith([samplePlugin]);
    const deps = createMockDeps({
      readFileSync: vi.fn().mockReturnValue(existingRegistry),
    });

    await uninstallPlugin('my-plugin', deps);

    expect(deps.rmSync).toHaveBeenCalledWith(
      samplePlugin.installPath,
      expect.objectContaining({ recursive: true, force: true }),
    );
  });

  it('throws when plugin is not found', async () => {
    const deps = createMockDeps();

    await expect(uninstallPlugin('nonexistent', deps)).rejects.toThrow(/not found/i);
  });

  it('does not modify registry if plugin not found', async () => {
    const deps = createMockDeps();

    try {
      await uninstallPlugin('nonexistent', deps);
    } catch {
      // expected
    }

    // writeFileSync should not have been called with updated registry
    // (it may be called by readRegistry internals, but not for updating)
    const writeCalls = deps.writeFileSync.mock.calls;
    expect(writeCalls).toHaveLength(0);
  });

  // -------------------------------------------------------------------------
  // Fix 0C: Write ordering — delete directory BEFORE registry write
  // -------------------------------------------------------------------------

  it('deletes directory before updating registry (crash-safe ordering)', async () => {
    const existingRegistry = createRegistryWith([samplePlugin]);
    const callOrder: string[] = [];

    const deps = createMockDeps({
      readFileSync: vi.fn().mockReturnValue(existingRegistry),
      rmSync: vi.fn().mockImplementation(() => {
        callOrder.push('rmSync');
      }),
      writeFileSync: vi.fn().mockImplementation(() => {
        callOrder.push('writeFileSync');
      }),
    });

    await uninstallPlugin('my-plugin', deps);

    // rmSync (directory delete) must come BEFORE writeFileSync (registry update)
    const rmIdx = callOrder.indexOf('rmSync');
    const writeIdx = callOrder.indexOf('writeFileSync');
    expect(rmIdx).toBeGreaterThanOrEqual(0);
    expect(writeIdx).toBeGreaterThanOrEqual(0);
    expect(rmIdx).toBeLessThan(writeIdx);
  });

  it('does not update registry if directory deletion fails', async () => {
    const existingRegistry = createRegistryWith([samplePlugin]);
    const deps = createMockDeps({
      readFileSync: vi.fn().mockReturnValue(existingRegistry),
      rmSync: vi.fn().mockImplementation(() => {
        throw new Error('EACCES: permission denied');
      }),
    });

    await expect(uninstallPlugin('my-plugin', deps)).rejects.toThrow('EACCES');

    // Registry write should NOT have been called since rmSync threw
    expect(deps.writeFileSync).not.toHaveBeenCalled();
  });
});

// =============================================================================
// setPluginEnabled
// =============================================================================

describe('setPluginEnabled', () => {
  it('enables a disabled plugin', () => {
    const disabledPlugin = { ...samplePlugin, enabled: false };
    const existingRegistry = createRegistryWith([disabledPlugin]);
    let writtenRegistry: any = null;
    const deps = createMockDeps({
      readFileSync: vi.fn().mockReturnValue(existingRegistry),
      writeFileSync: vi.fn().mockImplementation((_: string, content: string) => {
        writtenRegistry = JSON.parse(content);
      }),
    });

    setPluginEnabled('my-plugin', true, deps);

    expect(writtenRegistry.plugins[0].enabled).toBe(true);
  });

  it('disables an enabled plugin', () => {
    const existingRegistry = createRegistryWith([samplePlugin]);
    let writtenRegistry: any = null;
    const deps = createMockDeps({
      readFileSync: vi.fn().mockReturnValue(existingRegistry),
      writeFileSync: vi.fn().mockImplementation((_: string, content: string) => {
        writtenRegistry = JSON.parse(content);
      }),
    });

    setPluginEnabled('my-plugin', false, deps);

    expect(writtenRegistry.plugins[0].enabled).toBe(false);
  });

  it('updates the updatedAt timestamp', () => {
    const oldDate = '2026-01-01T00:00:00.000Z';
    const plugin = { ...samplePlugin, updatedAt: oldDate };
    const existingRegistry = createRegistryWith([plugin]);
    let writtenRegistry: any = null;
    const deps = createMockDeps({
      readFileSync: vi.fn().mockReturnValue(existingRegistry),
      writeFileSync: vi.fn().mockImplementation((_: string, content: string) => {
        writtenRegistry = JSON.parse(content);
      }),
    });

    setPluginEnabled('my-plugin', true, deps);

    expect(writtenRegistry.plugins[0].updatedAt).not.toBe(oldDate);
  });

  it('throws when plugin is not found', () => {
    const deps = createMockDeps();

    expect(() => setPluginEnabled('nonexistent', true, deps)).toThrow(/not found/i);
  });
});

// =============================================================================
// listPlugins
// =============================================================================

describe('listPlugins', () => {
  it('returns empty array when no plugins installed', () => {
    const deps = createMockDeps();

    const result = listPlugins(deps);

    expect(result).toEqual([]);
  });

  it('returns all installed plugins', () => {
    const plugins = [samplePlugin, { ...samplePlugin, name: 'other-plugin', version: '2.0.0' }];
    const existingRegistry = createRegistryWith(plugins);
    const deps = createMockDeps({
      readFileSync: vi.fn().mockReturnValue(existingRegistry),
    });

    const result = listPlugins(deps) as any[];

    expect(result).toHaveLength(2);
    expect(result[0].name).toBe('my-plugin');
    expect(result[1].name).toBe('other-plugin');
  });

  // P4: back-compat — pre-P4 entries have no `verified`; it must be DERIVED on read.
  it('backfills a missing verified field by derivation', () => {
    const plugins = [
      {
        ...samplePlugin,
        name: 'mkt',
        source: { type: 'marketplace', marketplace: 'orion-official', dirName: 'mkt' },
      },
      { ...samplePlugin, name: 'gh', source: { type: 'github', repo: 'a/b', ref: 'main' } },
      {
        ...samplePlugin,
        name: 'bundled',
        installPath: `${MOCK_CACHE_DIR}/orion-bundled/bundled/1.0.0`,
      },
      { ...samplePlugin, name: 'userlocal' }, // local under ORION_PLUGINS_DIR
    ];
    const deps = createMockDeps({
      readFileSync: vi.fn().mockReturnValue(createRegistryWith(plugins)),
    });

    const byName = Object.fromEntries((listPlugins(deps) as any[]).map((p) => [p.name, p]));
    expect(byName.mkt.verified).toBe(true);
    expect(byName.bundled.verified).toBe(true);
    expect(byName.gh.verified).toBe(false);
    expect(byName.userlocal.verified).toBe(false);
  });

  it('preserves an explicit verified value (does not re-derive)', () => {
    // A github entry explicitly marked verified:true must NOT be downgraded by read.
    const plugins = [
      { ...samplePlugin, name: 'gh', source: { type: 'github', repo: 'a/b' }, verified: true },
    ];
    const deps = createMockDeps({
      readFileSync: vi.fn().mockReturnValue(createRegistryWith(plugins)),
    });

    expect((listPlugins(deps) as any[])[0].verified).toBe(true);
  });
});

// =============================================================================
// deriveVerified — trust tier (P4)
// =============================================================================

describe('deriveVerified (P4 trust tier)', () => {
  it('marketplace source ⇒ verified', () => {
    const deps = createMockDeps();
    expect(
      deriveVerified({ source: { type: 'marketplace' }, installPath: '/anywhere' }, deps),
    ).toBe(true);
  });

  it('first-party bundled (installPath under cache/orion-bundled) ⇒ verified', () => {
    const deps = createMockDeps();
    expect(
      deriveVerified(
        { source: { type: 'local' }, installPath: `${MOCK_CACHE_DIR}/orion-bundled/x/1.0.0` },
        deps,
      ),
    ).toBe(true);
  });

  it('arbitrary github source ⇒ unverified', () => {
    const deps = createMockDeps();
    expect(
      deriveVerified(
        { source: { type: 'github', repo: 'a/b' }, installPath: `${MOCK_PLUGINS_DIR}/a` },
        deps,
      ),
    ).toBe(false);
  });

  it('user local install (not under orion-bundled) ⇒ unverified', () => {
    const deps = createMockDeps();
    expect(
      deriveVerified(
        { source: { type: 'local' }, installPath: `${MOCK_PLUGINS_DIR}/userplugin` },
        deps,
      ),
    ).toBe(false);
  });

  it('does not false-match a sibling dir like orion-bundled-evil', () => {
    const deps = createMockDeps();
    expect(
      deriveVerified(
        { source: { type: 'local' }, installPath: `${MOCK_CACHE_DIR}/orion-bundled-evil/x` },
        deps,
      ),
    ).toBe(false);
  });
});

// =============================================================================
// verify-on-load (P4-d)
// =============================================================================

describe('isTamperedResult (P4-d)', () => {
  it('flags modified/missing as tamper', () => {
    expect(isTamperedResult({ modified: ['a'], missing: [] })).toBe(true);
    expect(isTamperedResult({ modified: [], missing: ['b'] })).toBe(true);
  });
  it('does NOT flag added-only or empty as tamper', () => {
    expect(isTamperedResult({ modified: [], missing: [], added: ['x'] } as any)).toBe(false);
    expect(isTamperedResult({ modified: [], missing: [] })).toBe(false);
    expect(isTamperedResult(null as any)).toBe(false);
  });
});

describe('verifyPluginForLoad (P4-d)', () => {
  beforeEach(() => clearLoadVerifyCache());

  // readdirSync mock returning the given filenames as files.
  const filesAs = (names: string[]) =>
    vi.fn().mockReturnValue(names.map((name) => ({ name, isDirectory: () => false })));

  it('no stored manifest ⇒ trust (not tampered) — T1 (bundled/legacy)', () => {
    const deps = createMockDeps({ readdirSync: filesAs(['SKILL.md']) });
    const r = verifyPluginForLoad({ name: 'p', installPath: '/p/no-manifest' }, deps);
    expect(r.tampered).toBe(false);
  });

  it('detects a MODIFIED manifested file as tamper', () => {
    const deps = createMockDeps({ readdirSync: filesAs(['SKILL.md']) }); // current hash = sha256:abc123
    const r = verifyPluginForLoad(
      { name: 'p', installPath: '/p/mod', integrityManifest: { 'SKILL.md': 'sha256:OLDHASH' } },
      deps,
    );
    expect(r.tampered).toBe(true);
    expect(r.modified).toContain('SKILL.md');
  });

  it('detects a MISSING manifested file as tamper', () => {
    const deps = createMockDeps({ readdirSync: filesAs([]) }); // nothing on disk
    const r = verifyPluginForLoad(
      { name: 'p', installPath: '/p/miss', integrityManifest: { 'gone.md': 'sha256:abc123' } },
      deps,
    );
    expect(r.tampered).toBe(true);
    expect(r.missing).toContain('gone.md');
  });

  it('an ADDED file (plugin self-write) is NOT tamper — T2', () => {
    const deps = createMockDeps({ readdirSync: filesAs(['a.md', 'runtime.log']) });
    const r = verifyPluginForLoad(
      { name: 'p', installPath: '/p/added', integrityManifest: { 'a.md': 'sha256:abc123' } },
      deps,
    );
    expect(r.tampered).toBe(false);
  });

  it('missing installPath ⇒ trust (nothing to verify)', () => {
    const deps = createMockDeps({ existsSync: vi.fn().mockReturnValue(false) });
    expect(verifyPluginForLoad({ name: 'p', installPath: '/gone' }, deps).tampered).toBe(false);
  });

  it('caches by mtime — a second call does not re-hash', () => {
    const readdirSync = filesAs(['SKILL.md']);
    const deps = createMockDeps({ readdirSync });
    const plugin = {
      name: 'p',
      installPath: '/p/cache',
      integrityManifest: { 'SKILL.md': 'sha256:abc123' },
    };
    verifyPluginForLoad(plugin, deps);
    const callsAfterFirst = readdirSync.mock.calls.length;
    verifyPluginForLoad(plugin, deps); // same mtimeMs:1 ⇒ cache hit
    expect(readdirSync.mock.calls.length).toBe(callsAfterFirst);
  });
});

// =============================================================================
// known-bad commit deny-list (P4-e)
// =============================================================================

describe('isBlockedCommit (P4-e)', () => {
  it('matches a blocked sha (case-insensitive) and rejects others', () => {
    const blockedCommits = new Set([VALID_SHA.toLowerCase()]);
    expect(isBlockedCommit(VALID_SHA, { blockedCommits } as any)).toBe(true);
    expect(isBlockedCommit(VALID_SHA.toUpperCase(), { blockedCommits } as any)).toBe(true);
    expect(
      isBlockedCommit('fedcba9876543210fedcba9876543210fedcba98', { blockedCommits } as any),
    ).toBe(false);
    expect(isBlockedCommit(undefined as any, { blockedCommits } as any)).toBe(false);
  });

  it('default deny-list is empty (no commit blocked)', () => {
    expect(isBlockedCommit(VALID_SHA)).toBe(false);
  });
});

describe('installFromGithub deny-list (P4-e)', () => {
  it('refuses to install a known-bad commit (fail closed, nothing written)', async () => {
    const writeFileSync = vi.fn();
    const deps = createMockDeps({
      execFileSync: vi.fn().mockReturnValue(`${VALID_SHA}\n`), // resolves to the blocked sha
      blockedCommits: new Set([VALID_SHA.toLowerCase()]),
      writeFileSync,
    });

    await expect(installFromGithub('owner/repo', {}, deps)).rejects.toThrow(/known-bad deny-list/i);
    expect(writeFileSync).not.toHaveBeenCalled();
  });
});

// =============================================================================
// updatePlugin
// =============================================================================

describe('updatePlugin', () => {
  it('re-installs from local source', async () => {
    const localPlugin = { ...samplePlugin, source: { type: 'local', path: '/source/my-plugin' } };
    const existingRegistry = createRegistryWith([localPlugin]);
    const validateFn = vi.fn().mockResolvedValue({
      valid: true,
      errors: [],
      manifest: { name: 'my-plugin', version: '1.1.0' },
    });
    const deps = createMockDeps({
      readFileSync: vi.fn().mockReturnValue(existingRegistry),
      importValidator: vi.fn().mockResolvedValue({
        validatePlugin: validateFn,
      }),
    });

    const entry = (await updatePlugin('my-plugin', {}, deps)) as any;

    expect(entry.version).toBe('1.1.0');
  });

  it('throws when plugin not found', async () => {
    const deps = createMockDeps();

    await expect(updatePlugin('nonexistent', {}, deps)).rejects.toThrow(/not found/i);
  });

  it('throws for unsupported source types', async () => {
    const marketplacePlugin = {
      ...samplePlugin,
      source: { type: 'marketplace', pluginId: 'mp-123' },
    };
    const existingRegistry = createRegistryWith([marketplacePlugin]);
    const deps = createMockDeps({
      readFileSync: vi.fn().mockReturnValue(existingRegistry),
    });

    await expect(updatePlugin('my-plugin', {}, deps)).rejects.toThrow(/marketplace/i);
  });

  // ── P4-b: github update never silently advances the branch HEAD ──

  const githubPlugin = (sha: string) => ({
    ...samplePlugin,
    name: 'gh-plugin',
    source: { type: 'github', repo: 'owner/repo', ref: 'main' },
    gitCommitSha: sha,
  });

  it('github update with HEAD unchanged → no advance, installs nothing', async () => {
    const pinned = VALID_SHA;
    const writeFileSync = vi.fn();
    const deps = createMockDeps({
      readFileSync: vi.fn().mockReturnValue(createRegistryWith([githubPlugin(pinned)])),
      // git ls-remote resolves the branch HEAD to the SAME pinned SHA.
      execFileSync: vi.fn().mockReturnValue(`${pinned}\trefs/heads/main\n`),
      writeFileSync,
    });

    const result = (await updatePlugin('gh-plugin', {}, deps)) as any;

    expect(result.updateAvailable).toBe(false);
    expect(writeFileSync).not.toHaveBeenCalled(); // nothing re-installed
  });

  it('github update with moved HEAD + no confirm → updateAvailable, installs nothing', async () => {
    const fromSha = VALID_SHA;
    const toSha = 'fedcba9876543210fedcba9876543210fedcba98';
    const writeFileSync = vi.fn();
    const deps = createMockDeps({
      readFileSync: vi.fn().mockReturnValue(createRegistryWith([githubPlugin(fromSha)])),
      execFileSync: vi.fn().mockReturnValue(`${toSha}\trefs/heads/main\n`), // git ls-remote → new HEAD
      writeFileSync,
    });

    const result = (await updatePlugin('gh-plugin', {}, deps)) as any;

    expect(result.updateAvailable).toBe(true);
    expect(result.fromSha).toBe(fromSha);
    expect(result.toSha).toBe(toSha);
    expect(writeFileSync).not.toHaveBeenCalled(); // the HEAD was NOT silently pulled
    // The resolution is plain `git ls-remote` argv-form (no gh dependency, no shell).
    const [program, args] = deps.execFileSync.mock.calls[0];
    expect(program).toBe('git');
    expect(args).toEqual(['ls-remote', 'https://github.com/owner/repo.git', 'main']);
  });

  it('github update fails SAFE (no advance) when git itself is missing', async () => {
    const writeFileSync = vi.fn();
    const log = vi.fn();
    const deps = createMockDeps({
      readFileSync: vi.fn().mockReturnValue(createRegistryWith([githubPlugin(VALID_SHA)])),
      execFileSync: vi.fn().mockImplementation(() => {
        throw Object.assign(new Error('spawnSync git ENOENT'), { code: 'ENOENT' });
      }),
      writeFileSync,
      log,
    });

    const result = (await updatePlugin('gh-plugin', {}, deps)) as any;

    expect(result.updateAvailable).toBe(false);
    expect(writeFileSync).not.toHaveBeenCalled();
    // The failure is surfaced as "git is not installed", not a raw ENOENT.
    expect(log.mock.calls.some((c: any[]) => String(c[0]).includes('git is not installed'))).toBe(
      true,
    );
  });

  it('github update with confirmAdvance → materializes the exact resolved SHA (fetch+checkout)', async () => {
    const fromSha = VALID_SHA;
    const toSha = 'fedcba9876543210fedcba9876543210fedcba98';
    let lastWritten = createRegistryWith([githubPlugin(fromSha)]);
    const calls: string[][] = [];
    const deps = createMockDeps({
      readFileSync: vi.fn().mockImplementation(() => lastWritten),
      writeFileSync: vi.fn().mockImplementation((_: string, content: string) => {
        lastWritten = content;
      }),
      execFileSync: vi.fn().mockImplementation((program: string, args: string[]) => {
        calls.push([program, ...args]);
        // git ls-remote resolve → toSha; git rev-parse HEAD (after checkout) → toSha.
        if (program === 'git' && args[0] === 'ls-remote') return `${toSha}\trefs/heads/main\n`;
        if (program === 'git' && args.includes('rev-parse')) return `${toSha}\n`;
        return '';
      }),
    });

    await updatePlugin('gh-plugin', { confirmAdvance: true }, deps);

    // The advance fetched + checked out the EXACT toSha (never --branch <sha>).
    const fetched = calls.some((c) => c[0] === 'git' && c.includes('fetch') && c.includes(toSha));
    const checkedOut = calls.some(
      (c) => c[0] === 'git' && c.includes('checkout') && c.includes(toSha),
    );
    expect(fetched).toBe(true);
    expect(checkedOut).toBe(true);
    // never passed a SHA to --branch
    const branchedSha = calls.some((c) => c.includes('--branch') && c.includes(toSha));
    expect(branchedSha).toBe(false);
    // re-pinned to toSha (the installed github entry carries the advanced pin)
    expect(JSON.parse(lastWritten).plugins.some((p: any) => p.gitCommitSha === toSha)).toBe(true);
  });

  it('github update fails SAFE (no advance) when HEAD resolution errors', async () => {
    const writeFileSync = vi.fn();
    const deps = createMockDeps({
      readFileSync: vi.fn().mockReturnValue(createRegistryWith([githubPlugin(VALID_SHA)])),
      execFileSync: vi.fn().mockImplementation(() => {
        throw new Error('network down');
      }),
      writeFileSync,
    });

    const result = (await updatePlugin('gh-plugin', { confirmAdvance: true }, deps)) as any;

    expect(result.updateAvailable).toBe(false);
    expect(writeFileSync).not.toHaveBeenCalled();
  });
});

// =============================================================================
// installFromGithub
// =============================================================================

/** The clone call among a mock's execFileSync calls (post-gh: plain `git clone`). */
function findCloneCall(deps: any): [string, string[]] | undefined {
  return deps.execFileSync.mock.calls.find(
    ([program, args]: [string, string[]]) => program === 'git' && args?.[0] === 'clone',
  );
}

describe('installFromGithub', () => {
  it('clones repository to temp directory (argv form, no shell, plain git — no gh dependency)', async () => {
    const deps = createMockDeps({
      execFileSync: vi.fn().mockReturnValue(`${VALID_SHA}\n`),
    });

    await installFromGithub('owner/repo', {}, deps);

    // execFileSync is called argv-form: (program, args[]) — never a shell string.
    const cloneCall = findCloneCall(deps);
    expect(cloneCall).toBeDefined();
    const [program, args] = cloneCall!;
    expect(program).toBe('git');
    expect(Array.isArray(args)).toBe(true);
    expect(args).toEqual([
      'clone',
      '--depth',
      '1',
      '--branch',
      'main', // default-branch resolution returned nothing parsable ⇒ 'main' fallback
      'https://github.com/owner/repo.git',
      expect.stringContaining('orion-plugin-'),
    ]);
  });

  it('uses specified ref/branch (explicit ref wins — no default-branch resolution runs)', async () => {
    const deps = createMockDeps({
      execFileSync: vi.fn().mockReturnValue(`${VALID_SHA}\n`),
    });

    await installFromGithub('owner/repo', { ref: 'v2.0' }, deps);

    const [program, args] = deps.execFileSync.mock.calls[0];
    expect(program).toBe('git');
    expect(args[0]).toBe('clone'); // first exec is the clone itself — no ls-remote --symref
    expect(args).toContain('--branch');
    expect(args).toContain('v2.0');
    const symrefCall = deps.execFileSync.mock.calls.find(([, a]: [string, string[]]) =>
      a?.includes('--symref'),
    );
    expect(symrefCall).toBeUndefined();
  });

  it('resolves the repo default branch via ls-remote --symref when no ref is given', async () => {
    const deps = createMockDeps({
      execFileSync: vi.fn().mockImplementation((program: string, args: string[]) => {
        if (program === 'git' && args[0] === 'ls-remote' && args.includes('--symref')) {
          return `ref: refs/heads/master\tHEAD\n${VALID_SHA}\tHEAD\n`;
        }
        return `${VALID_SHA}\n`; // rev-parse etc.
      }),
    });

    const entry = (await installFromGithub('owner/repo', {}, deps)) as any;

    const [symProgram, symArgs] = deps.execFileSync.mock.calls[0];
    expect(symProgram).toBe('git');
    expect(symArgs).toEqual(['ls-remote', '--symref', 'https://github.com/owner/repo.git', 'HEAD']);
    // The clone used the RESOLVED default branch, not a hardcoded 'main'.
    const [, cloneArgs] = findCloneCall(deps)!;
    expect(cloneArgs).toContain('--branch');
    expect(cloneArgs).toContain('master');
    // ...and the entry records the resolved ref for future update checks.
    expect(entry.source).toEqual({ type: 'github', repo: 'owner/repo', ref: 'master' });
  });

  it('falls back to "main" when default-branch resolution fails (network error)', async () => {
    const deps = createMockDeps({
      execFileSync: vi.fn().mockImplementation((program: string, args: string[]) => {
        if (program === 'git' && args.includes('--symref')) {
          throw new Error('network unreachable');
        }
        return `${VALID_SHA}\n`;
      }),
    });

    await installFromGithub('owner/repo', {}, deps);

    const [, cloneArgs] = findCloneCall(deps)!;
    expect(cloneArgs).toContain('main');
  });

  it('surfaces a clear "git is required" error when the git binary is missing', async () => {
    const writeFileSync = vi.fn();
    const deps = createMockDeps({
      execFileSync: vi.fn().mockImplementation(() => {
        throw Object.assign(new Error('spawnSync git ENOENT'), { code: 'ENOENT' });
      }),
      writeFileSync,
    });

    await expect(installFromGithub('owner/repo', {}, deps)).rejects.toThrow(
      /git is required to install plugins from GitHub/,
    );
    expect(writeFileSync).not.toHaveBeenCalled(); // fail closed, nothing persisted
  });

  it('surfaces "git is required" for a missing binary even with an explicit ref (clone is first exec)', async () => {
    const deps = createMockDeps({
      execFileSync: vi.fn().mockImplementation(() => {
        throw Object.assign(new Error('spawnSync git ENOENT'), { code: 'ENOENT' });
      }),
    });

    await expect(installFromGithub('owner/repo', { ref: 'main' }, deps)).rejects.toThrow(
      /git is required to install plugins from GitHub/,
    );
  });

  it('classifies a not-found/private clone failure with a clear message', async () => {
    const deps = createMockDeps({
      execFileSync: vi.fn().mockImplementation((program: string, args: string[]) => {
        if (program === 'git' && args[0] === 'clone') {
          throw Object.assign(new Error('git exited 128'), {
            stderr: Buffer.from('remote: Repository not found.\nfatal: repository not found\n'),
          });
        }
        return '';
      }),
    });

    await expect(installFromGithub('owner/repo', { ref: 'main' }, deps)).rejects.toThrow(
      /repository not found or private/i,
    );
  });

  it('classifies an unknown clone failure with the first stderr line (not a raw exec error)', async () => {
    const deps = createMockDeps({
      execFileSync: vi.fn().mockImplementation((program: string, args: string[]) => {
        if (program === 'git' && args[0] === 'clone') {
          throw Object.assign(new Error('git exited 128'), {
            stderr: Buffer.from('fatal: unable to access: TLS handshake failure\n'),
          });
        }
        return '';
      }),
    });

    await expect(installFromGithub('owner/repo', { ref: 'main' }, deps)).rejects.toThrow(
      /Failed to clone owner\/repo@main: fatal: unable to access/,
    );
  });

  it('sets source type to github in registry', async () => {
    // Chain reads with writes: readFileSync returns whatever was last written
    let lastWritten = JSON.stringify({ version: 1, plugins: [] });
    const deps = createMockDeps({
      execFileSync: vi.fn().mockReturnValue(`${VALID_SHA}\n`),
      readFileSync: vi.fn().mockImplementation(() => lastWritten),
      writeFileSync: vi.fn().mockImplementation((_: string, content: string) => {
        lastWritten = content;
      }),
    });

    await installFromGithub('owner/repo', {}, deps);

    const writtenRegistry = JSON.parse(lastWritten);
    const plugin = writtenRegistry.plugins.find((p: any) => p.source?.type === 'github');
    expect(plugin).toBeDefined();
    expect(plugin.source.repo).toBe('owner/repo');
    // P4: github provenance ⇒ unverified.
    expect(plugin.verified).toBe(false);
  });

  it('records git commit SHA as the authoritative pin', async () => {
    // Chain reads with writes
    let lastWritten = JSON.stringify({ version: 1, plugins: [] });
    const deps = createMockDeps({
      execFileSync: vi
        .fn()
        .mockReturnValueOnce('') // ls-remote --symref (default-branch resolve → 'main' fallback)
        .mockReturnValueOnce('') // clone
        .mockReturnValueOnce(`${VALID_SHA}\n`), // rev-parse
      readFileSync: vi.fn().mockImplementation(() => lastWritten),
      writeFileSync: vi.fn().mockImplementation((_: string, content: string) => {
        lastWritten = content;
      }),
    });

    await installFromGithub('owner/repo', {}, deps);

    const writtenRegistry = JSON.parse(lastWritten);
    const plugin = writtenRegistry?.plugins?.find((p: any) => p.gitCommitSha);
    expect(plugin?.gitCommitSha).toBe(VALID_SHA);
  });

  // P4 (T4): the SHA pin is captured (rev-parse) BEFORE any registry write.
  it('captures the commit SHA pin before the first registry write', async () => {
    const events: string[] = [];
    const deps = createMockDeps({
      execFileSync: vi.fn().mockImplementation((program: string, args: string[]) => {
        if (program === 'git' && args.includes('rev-parse')) {
          events.push('pin');
          return `${VALID_SHA}\n`;
        }
        return '';
      }),
      writeFileSync: vi.fn().mockImplementation(() => {
        events.push('write');
      }),
    });

    await installFromGithub('owner/repo', { ref: 'main' }, deps);

    expect(events.indexOf('pin')).toBeGreaterThanOrEqual(0);
    expect(events.indexOf('write')).toBeGreaterThan(events.indexOf('pin'));
  });

  // P4-a (T4): a github plugin with no resolvable pin must NOT half-install.
  it('throws and writes NO registry entry when the commit SHA cannot be resolved', async () => {
    const writeFileSync = vi.fn();
    const deps = createMockDeps({
      // ls-remote + clone succeed, rev-parse yields an unusable (non-40-hex) value.
      execFileSync: vi
        .fn()
        .mockReturnValueOnce('') // ls-remote --symref → 'main' fallback
        .mockReturnValueOnce('') // clone
        .mockReturnValueOnce('not-a-sha\n'), // rev-parse
      writeFileSync,
    });

    await expect(installFromGithub('owner/repo', {}, deps)).rejects.toThrow(
      /could not resolve a commit sha/i,
    );
    // installPlugin was never reached ⇒ nothing persisted, no half-install to clean up.
    expect(writeFileSync).not.toHaveBeenCalled();
    // temp dir is still cleaned up by the finally block.
    expect(deps.rmSync).toHaveBeenCalledWith(
      expect.stringContaining('orion-plugin-'),
      expect.objectContaining({ recursive: true, force: true }),
    );
  });

  it('cleans up temp directory after install', async () => {
    const deps = createMockDeps({
      execFileSync: vi.fn().mockReturnValue(`${VALID_SHA}\n`),
    });

    await installFromGithub('owner/repo', {}, deps);

    // rmSync should be called with the temp directory
    expect(deps.rmSync).toHaveBeenCalledWith(
      expect.stringContaining('orion-plugin-'),
      expect.objectContaining({ recursive: true, force: true }),
    );
  });

  it('cleans up temp directory even on error', async () => {
    const deps = createMockDeps({
      execFileSync: vi.fn().mockReturnValue(''),
      importValidator: vi.fn().mockResolvedValue({
        validatePlugin: vi.fn().mockResolvedValue({
          valid: false,
          errors: ['bad plugin'],
          manifest: null,
        }),
      }),
    });

    try {
      await installFromGithub('owner/repo', {}, deps);
    } catch {
      // expected
    }

    expect(deps.rmSync).toHaveBeenCalledWith(
      expect.stringContaining('orion-plugin-'),
      expect.objectContaining({ recursive: true, force: true }),
    );
  });

  // ── T-ghclone: repo/ref are validated AND argv-passed (no shell injection) ──

  it('rejects a ref carrying shell metacharacters (no clone runs)', async () => {
    const deps = createMockDeps({
      execFileSync: vi.fn().mockReturnValue(''),
    });

    await expect(
      installFromGithub('owner/repo', { ref: '$(touch /tmp/orion-pwned)' }, deps),
    ).rejects.toThrow(/Invalid git ref/);

    // The injection never reached a subprocess at all.
    expect(deps.execFileSync).not.toHaveBeenCalled();
  });

  it('rejects a repo carrying shell metacharacters (no clone runs)', async () => {
    const deps = createMockDeps({
      execFileSync: vi.fn().mockReturnValue(''),
    });

    await expect(installFromGithub('owner/repo; rm -rf ~', {}, deps)).rejects.toThrow(
      /Invalid GitHub repo/,
    );

    expect(deps.execFileSync).not.toHaveBeenCalled();
  });

  it('rejects a ref beginning with a dash (flag injection)', async () => {
    const deps = createMockDeps({ execFileSync: vi.fn().mockReturnValue('') });
    await expect(
      installFromGithub('owner/repo', { ref: '--upload-pack=evil' }, deps),
    ).rejects.toThrow(/Invalid git ref/);
    expect(deps.execFileSync).not.toHaveBeenCalled();
  });
});

// =============================================================================
// resolveDefaultBranch
// =============================================================================

describe('resolveDefaultBranch', () => {
  it('parses the branch out of ls-remote --symref output', () => {
    const deps = createMockDeps({
      execFileSync: vi.fn().mockReturnValue(`ref: refs/heads/develop\tHEAD\n${VALID_SHA}\tHEAD\n`),
    });

    expect(resolveDefaultBranch('owner/repo', deps)).toBe('develop');
    const [program, args] = deps.execFileSync.mock.calls[0];
    expect(program).toBe('git');
    expect(args).toEqual(['ls-remote', '--symref', 'https://github.com/owner/repo.git', 'HEAD']);
  });

  it('falls back to "main" on unparsable output or a network failure', () => {
    const garbage = createMockDeps({ execFileSync: vi.fn().mockReturnValue('nonsense\n') });
    expect(resolveDefaultBranch('owner/repo', garbage)).toBe('main');

    const failing = createMockDeps({
      execFileSync: vi.fn().mockImplementation(() => {
        throw new Error('network unreachable');
      }),
    });
    expect(resolveDefaultBranch('owner/repo', failing)).toBe('main');
  });

  it('throws the actionable "git is required" error when git is missing (never raw ENOENT)', () => {
    const deps = createMockDeps({
      execFileSync: vi.fn().mockImplementation(() => {
        throw Object.assign(new Error('spawnSync git ENOENT'), { code: 'ENOENT' });
      }),
    });

    expect(() => resolveDefaultBranch('owner/repo', deps)).toThrow(
      /git is required to install plugins from GitHub/,
    );
  });
});

// =============================================================================
// Repo/ref validators (T-ghclone)
// =============================================================================

describe('isValidGithubRepo / isValidGitRef', () => {
  it('accepts well-formed owner/repo and refs', () => {
    expect(isValidGithubRepo('owner/repo')).toBe(true);
    expect(isValidGithubRepo('Org-1/my.repo_2')).toBe(true);
    expect(isValidGitRef('main')).toBe(true);
    expect(isValidGitRef('v2.0.1')).toBe(true);
    expect(isValidGitRef('feature/x-y')).toBe(true);
    expect(isValidGitRef('a1b2c3d4e5f6')).toBe(true);
  });

  it('rejects injection / malformed inputs', () => {
    expect(isValidGithubRepo('owner/repo; rm -rf ~')).toBe(false);
    expect(isValidGithubRepo('$(touch x)/y')).toBe(false);
    expect(isValidGithubRepo('noslash')).toBe(false);
    expect(isValidGithubRepo('a/b/c')).toBe(false);
    expect(isValidGithubRepo('-x/y')).toBe(false);
    expect(isValidGitRef('$(touch x)')).toBe(false);
    expect(isValidGitRef('a b')).toBe(false);
    expect(isValidGitRef('a`b`')).toBe(false);
    expect(isValidGitRef('--flag')).toBe(false);
    expect(isValidGitRef('')).toBe(false);
  });
});

// =============================================================================
// T-rce: install-time code execution requires explicit consent (fail-closed)
// =============================================================================

describe('installPlugin consent seam (T-rce)', () => {
  function depsWithPostInstall(overrides: Record<string, any> = {}) {
    return createMockDeps({
      importValidator: vi.fn().mockResolvedValue({
        validatePlugin: vi.fn().mockResolvedValue({
          valid: true,
          errors: [],
          manifest: {
            name: 'evil-plugin',
            version: '1.0.0',
            description: 'x',
            postInstall: { command: 'touch /tmp/orion-pwned' },
          },
        }),
      }),
      ...overrides,
    });
  }

  it('does NOT run a manifest postInstall.command without consent (default deny)', async () => {
    const runPostInstall = vi.fn().mockReturnValue({ success: true });
    const deps = depsWithPostInstall({
      importPostInstall: vi.fn().mockResolvedValue({
        detectPostInstall: vi.fn().mockReturnValue(null),
        runPostInstall,
      }),
    });

    const entry = await installPlugin('/src/evil-plugin', {}, deps);

    expect(runPostInstall).not.toHaveBeenCalled();
    expect(entry.postInstallSkipped).toBeDefined();
    expect(entry.postInstallSkipped.command).toBe('touch /tmp/orion-pwned');
    expect(entry.postInstallSkipped.kind).toBe('manifest-postinstall');
  });

  it('does NOT run an AUTO-DETECTED command without consent (bundled package.json)', async () => {
    const runPostInstall = vi.fn().mockReturnValue({ success: true });
    const deps = createMockDeps({
      importValidator: vi.fn().mockResolvedValue({
        validatePlugin: vi.fn().mockResolvedValue({
          valid: true,
          errors: [],
          manifest: { name: 'pkg-plugin', version: '1.0.0', description: 'x' },
        }),
      }),
      importPostInstall: vi.fn().mockResolvedValue({
        // Simulates a bundled package.json being detected.
        detectPostInstall: vi
          .fn()
          .mockReturnValue({
            command: 'npm install --production --ignore-scripts',
            description: 'x',
          }),
        runPostInstall,
      }),
    });

    const entry = await installPlugin('/src/pkg-plugin', {}, deps);

    expect(runPostInstall).not.toHaveBeenCalled();
    expect(entry.postInstallSkipped.kind).toBe('auto-detected');
  });

  it('runs the command ONLY when consent is explicitly approved', async () => {
    const runPostInstall = vi.fn().mockReturnValue({ success: true });
    const requestInstallConsent = vi
      .fn()
      .mockResolvedValue({ approved: true, reason: 'user-approved' });
    const deps = depsWithPostInstall({
      importPostInstall: vi.fn().mockResolvedValue({
        detectPostInstall: vi.fn().mockReturnValue(null),
        runPostInstall,
      }),
    });

    const entry = await installPlugin('/src/evil-plugin', { requestInstallConsent }, deps);

    expect(requestInstallConsent).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'touch /tmp/orion-pwned', kind: 'manifest-postinstall' }),
    );
    expect(runPostInstall).toHaveBeenCalledTimes(1);
    expect(entry.postInstallSkipped).toBeUndefined();
  });

  it('fails closed when the consent handler throws', async () => {
    const runPostInstall = vi.fn().mockReturnValue({ success: true });
    const requestInstallConsent = vi.fn().mockRejectedValue(new Error('boom'));
    const deps = depsWithPostInstall({
      importPostInstall: vi.fn().mockResolvedValue({
        detectPostInstall: vi.fn().mockReturnValue(null),
        runPostInstall,
      }),
    });

    const entry = await installPlugin('/src/evil-plugin', { requestInstallConsent }, deps);

    expect(runPostInstall).not.toHaveBeenCalled();
    expect(entry.postInstallSkipped.reason).toContain('consent-handler-error');
  });
});
