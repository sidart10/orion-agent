/**
 * syncBundledPlugins Tests
 *
 * Tests for the syncBundledPlugins function in plugin-loader.mjs.
 * Verifies that existing users get new/updated bundled plugins on startup.
 *
 * Uses DI pattern — injects mock fs/path/import deps to avoid filesystem.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Will be imported once implemented
import {
  syncBundledPlugins,
} from '../../../../src-tauri/sidecar/plugins/plugin-loader.mjs';

// =============================================================================
// Fixtures
// =============================================================================

const INSTALLED_PLUGINS_FILE = '/fake/plugins/installed_plugins.json';
const PLUGIN_CACHE_DIR = '/fake/plugins/cache';
const ORION_PLUGINS_DIR = '/fake/plugins';
const ORION_DIR = '/fake/orion';

function makeRegistry(plugins: Array<{
  name: string;
  version: string;
  installPath: string;
  enabled?: boolean;
  source?: { type: string; path?: string };
  installedAt?: string;
  updatedAt?: string;
}>) {
  return { version: 1, plugins };
}

function makeValidationResult(valid: boolean, manifest: object | null = null, errors: string[] = []) {
  return { valid, errors, manifest };
}

/**
 * Create a deps object for syncBundledPlugins tests.
 * Allows per-test overrides of specific deps.
 */
function makeDeps(overrides: Record<string, unknown> = {}) {
  const writtenFiles: Record<string, string> = {};

  const deps: Record<string, unknown> = {
    existsSync: vi.fn().mockReturnValue(false),
    readFileSync: vi.fn().mockReturnValue('{}'),
    mkdirSync: vi.fn(),
    writeFileSync: vi.fn((path: string, content: string) => {
      writtenFiles[path] = content;
    }),
    readdirSync: vi.fn().mockReturnValue([]),
    cpSync: vi.fn(),
    join: (...args: string[]) => args.join('/'),
    basename: (p: string) => p.split('/').pop() || p,
    log: vi.fn(),
    importConstants: () =>
      Promise.resolve({
        INSTALLED_PLUGINS_FILE,
        PLUGIN_CACHE_DIR,
        ORION_PLUGINS_DIR,
      }),
    importValidator: () =>
      Promise.resolve({
        validatePlugin: vi.fn().mockResolvedValue(
          makeValidationResult(true, { name: 'test', version: '1.0.0' })
        ),
      }),
    importConnectorResolver: () =>
      Promise.resolve({ parseConnectorsMd: vi.fn() }),
    ...overrides,
  };

  return { deps, writtenFiles };
}

// =============================================================================
// syncBundledPlugins
// =============================================================================

describe('syncBundledPlugins', () => {

  it('should return early when no registry exists (first-run handled by seedBundledPlugins)', async () => {
    const { deps } = makeDeps({
      existsSync: vi.fn().mockReturnValue(false),
    });

    await syncBundledPlugins(ORION_DIR, deps);

    // Should not attempt to write anything
    expect(deps.writeFileSync).not.toHaveBeenCalled();
    expect(deps.cpSync).not.toHaveBeenCalled();
  });

  it('should return early when bundled plugins directory does not exist', async () => {
    const existsSync = vi.fn((path: string) => {
      if (path === INSTALLED_PLUGINS_FILE) return true;
      return false; // bundledDir does not exist
    });
    const registry = makeRegistry([]);

    const { deps } = makeDeps({
      existsSync,
      readFileSync: vi.fn().mockReturnValue(JSON.stringify(registry)),
    });

    await syncBundledPlugins(ORION_DIR, deps);

    // Should not write registry since no changes
    expect(deps.cpSync).not.toHaveBeenCalled();
  });

  it('should add a new bundled plugin to an existing registry', async () => {
    // Existing registry has pluginA; bundled dir also has pluginB (new)
    const existingRegistry = makeRegistry([
      {
        name: 'plugin-a',
        version: '1.0.0',
        installPath: '/fake/plugins/cache/orion-bundled/plugin-a/1.0.0',
        source: { type: 'local', path: `${ORION_DIR}/plugins/plugin-a` },
      },
    ]);

    const existsSync = vi.fn((path: string) => {
      if (path === INSTALLED_PLUGINS_FILE) return true;
      if (path === `${ORION_DIR}/plugins`) return true;
      return false;
    });

    const readdirSync = vi.fn().mockReturnValue([
      { name: 'plugin-a', isDirectory: () => true },
      { name: 'plugin-b', isDirectory: () => true },
    ]);

    const validatePlugin = vi.fn().mockImplementation(async (pluginPath: string) => {
      if (pluginPath.includes('plugin-a')) {
        return makeValidationResult(true, { name: 'plugin-a', version: '1.0.0' });
      }
      if (pluginPath.includes('plugin-b')) {
        return makeValidationResult(true, { name: 'plugin-b', version: '2.0.0' });
      }
      return makeValidationResult(false, null, ['unknown']);
    });

    const { deps, writtenFiles } = makeDeps({
      existsSync,
      readFileSync: vi.fn().mockReturnValue(JSON.stringify(existingRegistry)),
      readdirSync,
      importValidator: () => Promise.resolve({ validatePlugin }),
    });

    await syncBundledPlugins(ORION_DIR, deps);

    // Should have copied the new plugin to cache
    expect(deps.cpSync).toHaveBeenCalledWith(
      `${ORION_DIR}/plugins/plugin-b`,
      `${PLUGIN_CACHE_DIR}/orion-bundled/plugin-b/2.0.0`,
      { recursive: true }
    );

    // Should have written updated registry
    expect(deps.writeFileSync).toHaveBeenCalled();
    const written = JSON.parse(writtenFiles[INSTALLED_PLUGINS_FILE]);
    expect(written.plugins).toHaveLength(2);

    const newPlugin = written.plugins.find((p: { name: string }) => p.name === 'plugin-b');
    expect(newPlugin).toBeDefined();
    expect(newPlugin.version).toBe('2.0.0');
    expect(newPlugin.enabled).toBe(true);
    expect(newPlugin.source.type).toBe('local');
  });

  it('should update a bundled plugin when version is higher', async () => {
    const existingRegistry = makeRegistry([
      {
        name: 'plugin-a',
        version: '1.0.0',
        installPath: '/fake/plugins/cache/orion-bundled/plugin-a/1.0.0',
        enabled: true,
        source: { type: 'local', path: `${ORION_DIR}/plugins/plugin-a` },
        installedAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ]);

    const existsSync = vi.fn((path: string) => {
      if (path === INSTALLED_PLUGINS_FILE) return true;
      if (path === `${ORION_DIR}/plugins`) return true;
      return false;
    });

    const readdirSync = vi.fn().mockReturnValue([
      { name: 'plugin-a', isDirectory: () => true },
    ]);

    const validatePlugin = vi.fn().mockResolvedValue(
      makeValidationResult(true, { name: 'plugin-a', version: '2.0.0' })
    );

    const { deps, writtenFiles } = makeDeps({
      existsSync,
      readFileSync: vi.fn().mockReturnValue(JSON.stringify(existingRegistry)),
      readdirSync,
      importValidator: () => Promise.resolve({ validatePlugin }),
    });

    await syncBundledPlugins(ORION_DIR, deps);

    // Should copy new version to cache
    expect(deps.cpSync).toHaveBeenCalledWith(
      `${ORION_DIR}/plugins/plugin-a`,
      `${PLUGIN_CACHE_DIR}/orion-bundled/plugin-a/2.0.0`,
      { recursive: true }
    );

    // Registry should have updated version
    const written = JSON.parse(writtenFiles[INSTALLED_PLUGINS_FILE]);
    const plugin = written.plugins.find((p: { name: string }) => p.name === 'plugin-a');
    expect(plugin.version).toBe('2.0.0');
    expect(plugin.installPath).toBe(`${PLUGIN_CACHE_DIR}/orion-bundled/plugin-a/2.0.0`);
    // installedAt should be preserved, updatedAt should change
    expect(plugin.installedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(plugin.updatedAt).not.toBe('2026-01-01T00:00:00.000Z');
  });

  it('should skip a bundled plugin when version is the same (no-op)', async () => {
    const existingRegistry = makeRegistry([
      {
        name: 'plugin-a',
        version: '1.0.0',
        installPath: '/fake/plugins/cache/orion-bundled/plugin-a/1.0.0',
        source: { type: 'local', path: `${ORION_DIR}/plugins/plugin-a` },
      },
    ]);

    const existsSync = vi.fn((path: string) => {
      if (path === INSTALLED_PLUGINS_FILE) return true;
      if (path === `${ORION_DIR}/plugins`) return true;
      return false;
    });

    const readdirSync = vi.fn().mockReturnValue([
      { name: 'plugin-a', isDirectory: () => true },
    ]);

    const validatePlugin = vi.fn().mockResolvedValue(
      makeValidationResult(true, { name: 'plugin-a', version: '1.0.0' })
    );

    const { deps } = makeDeps({
      existsSync,
      readFileSync: vi.fn().mockReturnValue(JSON.stringify(existingRegistry)),
      readdirSync,
      importValidator: () => Promise.resolve({ validatePlugin }),
    });

    await syncBundledPlugins(ORION_DIR, deps);

    // Should NOT copy anything — same version
    expect(deps.cpSync).not.toHaveBeenCalled();
    // Should NOT write registry — no changes
    expect(deps.writeFileSync).not.toHaveBeenCalled();
  });

  it('should skip a bundled plugin when version is older', async () => {
    const existingRegistry = makeRegistry([
      {
        name: 'plugin-a',
        version: '3.0.0',
        installPath: '/fake/plugins/cache/orion-bundled/plugin-a/3.0.0',
        source: { type: 'local', path: `${ORION_DIR}/plugins/plugin-a` },
      },
    ]);

    const existsSync = vi.fn((path: string) => {
      if (path === INSTALLED_PLUGINS_FILE) return true;
      if (path === `${ORION_DIR}/plugins`) return true;
      return false;
    });

    const readdirSync = vi.fn().mockReturnValue([
      { name: 'plugin-a', isDirectory: () => true },
    ]);

    const validatePlugin = vi.fn().mockResolvedValue(
      makeValidationResult(true, { name: 'plugin-a', version: '2.0.0' })
    );

    const { deps } = makeDeps({
      existsSync,
      readFileSync: vi.fn().mockReturnValue(JSON.stringify(existingRegistry)),
      readdirSync,
      importValidator: () => Promise.resolve({ validatePlugin }),
    });

    await syncBundledPlugins(ORION_DIR, deps);

    // Should NOT copy anything — older version
    expect(deps.cpSync).not.toHaveBeenCalled();
    expect(deps.writeFileSync).not.toHaveBeenCalled();
  });

  it('should preserve user enabled=false state during version update', async () => {
    // User disabled the plugin — update should preserve their choice
    const existingRegistry = makeRegistry([
      {
        name: 'plugin-a',
        version: '1.0.0',
        installPath: '/fake/plugins/cache/orion-bundled/plugin-a/1.0.0',
        enabled: false,  // User explicitly disabled
        source: { type: 'local', path: `${ORION_DIR}/plugins/plugin-a` },
        installedAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-15T00:00:00.000Z',
      },
    ]);

    const existsSync = vi.fn((path: string) => {
      if (path === INSTALLED_PLUGINS_FILE) return true;
      if (path === `${ORION_DIR}/plugins`) return true;
      return false;
    });

    const readdirSync = vi.fn().mockReturnValue([
      { name: 'plugin-a', isDirectory: () => true },
    ]);

    const validatePlugin = vi.fn().mockResolvedValue(
      makeValidationResult(true, { name: 'plugin-a', version: '2.0.0' })
    );

    const { deps, writtenFiles } = makeDeps({
      existsSync,
      readFileSync: vi.fn().mockReturnValue(JSON.stringify(existingRegistry)),
      readdirSync,
      importValidator: () => Promise.resolve({ validatePlugin }),
    });

    await syncBundledPlugins(ORION_DIR, deps);

    // Should update version
    expect(deps.cpSync).toHaveBeenCalled();

    // enabled should remain false
    const written = JSON.parse(writtenFiles[INSTALLED_PLUGINS_FILE]);
    const plugin = written.plugins.find((p: { name: string }) => p.name === 'plugin-a');
    expect(plugin.enabled).toBe(false);
    expect(plugin.version).toBe('2.0.0');
  });

  it('should skip invalid bundled plugins during sync', async () => {
    const existingRegistry = makeRegistry([]);

    const existsSync = vi.fn((path: string) => {
      if (path === INSTALLED_PLUGINS_FILE) return true;
      if (path === `${ORION_DIR}/plugins`) return true;
      return false;
    });

    const readdirSync = vi.fn().mockReturnValue([
      { name: 'bad-plugin', isDirectory: () => true },
    ]);

    const validatePlugin = vi.fn().mockResolvedValue(
      makeValidationResult(false, null, ['No manifest found'])
    );

    const { deps } = makeDeps({
      existsSync,
      readFileSync: vi.fn().mockReturnValue(JSON.stringify(existingRegistry)),
      readdirSync,
      importValidator: () => Promise.resolve({ validatePlugin }),
    });

    await syncBundledPlugins(ORION_DIR, deps);

    expect(deps.cpSync).not.toHaveBeenCalled();
    expect(deps.writeFileSync).not.toHaveBeenCalled();
    expect(deps.log).toHaveBeenCalledWith(
      expect.stringContaining('Skipping')
    );
  });

  it('should handle multiple new plugins in a single sync', async () => {
    // Empty registry, two new bundled plugins
    const existingRegistry = makeRegistry([]);

    const existsSync = vi.fn((path: string) => {
      if (path === INSTALLED_PLUGINS_FILE) return true;
      if (path === `${ORION_DIR}/plugins`) return true;
      return false;
    });

    const readdirSync = vi.fn().mockReturnValue([
      { name: 'plugin-x', isDirectory: () => true },
      { name: 'plugin-y', isDirectory: () => true },
    ]);

    const validatePlugin = vi.fn().mockImplementation(async (pluginPath: string) => {
      if (pluginPath.includes('plugin-x')) {
        return makeValidationResult(true, { name: 'plugin-x', version: '1.0.0' });
      }
      if (pluginPath.includes('plugin-y')) {
        return makeValidationResult(true, { name: 'plugin-y', version: '1.0.0' });
      }
      return makeValidationResult(false);
    });

    const { deps, writtenFiles } = makeDeps({
      existsSync,
      readFileSync: vi.fn().mockReturnValue(JSON.stringify(existingRegistry)),
      readdirSync,
      importValidator: () => Promise.resolve({ validatePlugin }),
    });

    await syncBundledPlugins(ORION_DIR, deps);

    // Both should be copied
    expect(deps.cpSync).toHaveBeenCalledTimes(2);

    // Registry should have both
    const written = JSON.parse(writtenFiles[INSTALLED_PLUGINS_FILE]);
    expect(written.plugins).toHaveLength(2);
    const names = written.plugins.map((p: { name: string }) => p.name).sort();
    expect(names).toEqual(['plugin-x', 'plugin-y']);
  });

  it('should only scan directories (skip files) in bundled plugins dir', async () => {
    const existingRegistry = makeRegistry([]);

    const existsSync = vi.fn((path: string) => {
      if (path === INSTALLED_PLUGINS_FILE) return true;
      if (path === `${ORION_DIR}/plugins`) return true;
      return false;
    });

    const readdirSync = vi.fn().mockReturnValue([
      { name: 'plugin-a', isDirectory: () => true },
      { name: 'README.md', isDirectory: () => false },
      { name: '.DS_Store', isDirectory: () => false },
    ]);

    const validatePlugin = vi.fn().mockResolvedValue(
      makeValidationResult(true, { name: 'plugin-a', version: '1.0.0' })
    );

    const { deps, writtenFiles } = makeDeps({
      existsSync,
      readFileSync: vi.fn().mockReturnValue(JSON.stringify(existingRegistry)),
      readdirSync,
      importValidator: () => Promise.resolve({ validatePlugin }),
    });

    await syncBundledPlugins(ORION_DIR, deps);

    // Only validate the directory, not files
    expect(validatePlugin).toHaveBeenCalledTimes(1);
    expect(validatePlugin).toHaveBeenCalledWith(`${ORION_DIR}/plugins/plugin-a`);
  });

  it('should handle semver comparison with patch versions correctly', async () => {
    const existingRegistry = makeRegistry([
      {
        name: 'plugin-a',
        version: '1.2.3',
        installPath: '/fake/plugins/cache/orion-bundled/plugin-a/1.2.3',
        source: { type: 'local', path: `${ORION_DIR}/plugins/plugin-a` },
      },
    ]);

    const existsSync = vi.fn((path: string) => {
      if (path === INSTALLED_PLUGINS_FILE) return true;
      if (path === `${ORION_DIR}/plugins`) return true;
      return false;
    });

    const readdirSync = vi.fn().mockReturnValue([
      { name: 'plugin-a', isDirectory: () => true },
    ]);

    const validatePlugin = vi.fn().mockResolvedValue(
      makeValidationResult(true, { name: 'plugin-a', version: '1.2.4' })
    );

    const { deps, writtenFiles } = makeDeps({
      existsSync,
      readFileSync: vi.fn().mockReturnValue(JSON.stringify(existingRegistry)),
      readdirSync,
      importValidator: () => Promise.resolve({ validatePlugin }),
    });

    await syncBundledPlugins(ORION_DIR, deps);

    // Patch bump should trigger update
    expect(deps.cpSync).toHaveBeenCalled();
    const written = JSON.parse(writtenFiles[INSTALLED_PLUGINS_FILE]);
    expect(written.plugins[0].version).toBe('1.2.4');
  });

  it('should log a summary when plugins are synced', async () => {
    const existingRegistry = makeRegistry([]);

    const existsSync = vi.fn((path: string) => {
      if (path === INSTALLED_PLUGINS_FILE) return true;
      if (path === `${ORION_DIR}/plugins`) return true;
      return false;
    });

    const readdirSync = vi.fn().mockReturnValue([
      { name: 'new-plugin', isDirectory: () => true },
    ]);

    const validatePlugin = vi.fn().mockResolvedValue(
      makeValidationResult(true, { name: 'new-plugin', version: '1.0.0' })
    );

    const { deps } = makeDeps({
      existsSync,
      readFileSync: vi.fn().mockReturnValue(JSON.stringify(existingRegistry)),
      readdirSync,
      importValidator: () => Promise.resolve({ validatePlugin }),
    });

    await syncBundledPlugins(ORION_DIR, deps);

    expect(deps.log).toHaveBeenCalledWith(
      expect.stringContaining('Synced bundled plugins')
    );
  });
});
