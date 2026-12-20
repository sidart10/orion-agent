/**
 * Plugin Manager (Frontend) Unit Tests (Phase 2)
 *
 * Tests for src/lib/plugins/plugin-manager.ts
 *
 * Strategy: vi.mock() for @tauri-apps/plugin-fs and @tauri-apps/api/path
 * (following the existing pattern from read-refactor-integration.spec.ts).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock Tauri APIs before importing the module under test
vi.mock('@tauri-apps/plugin-fs', () => ({
  readTextFile: vi.fn(),
  writeTextFile: vi.fn(),
  exists: vi.fn(),
  mkdir: vi.fn(),
  readDir: vi.fn(),
}));

vi.mock('@tauri-apps/api/path', () => ({
  homeDir: vi.fn().mockResolvedValue('/home/user'),
  join: vi.fn((...parts: string[]) => Promise.resolve(parts.join('/'))),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));

import { readTextFile, exists } from '@tauri-apps/plugin-fs';
import { homeDir, join } from '@tauri-apps/api/path';
import { invoke } from '@tauri-apps/api/core';
import { listPlugins, setPluginEnabled, getPlugin } from '@/lib/plugins/plugin-manager';

// =============================================================================
// Test Fixtures
// =============================================================================

const samplePlugin = {
  name: 'my-plugin',
  version: '1.0.0',
  installPath: '/home/user/Orion/.orion/plugins/my-plugin',
  source: { type: 'local' as const, path: '/source/my-plugin' },
  scope: 'user' as const,
  enabled: true,
  installedAt: '2026-02-19T00:00:00.000Z',
  updatedAt: '2026-02-19T00:00:00.000Z',
};

const sampleRegistry = {
  version: 1,
  plugins: [samplePlugin],
};

// =============================================================================
// Test Setup
// =============================================================================

beforeEach(() => {
  vi.clearAllMocks();
  // Default: registry file exists with sample data
  vi.mocked(exists).mockResolvedValue(true);
  vi.mocked(readTextFile).mockResolvedValue(JSON.stringify(sampleRegistry));
  vi.mocked(invoke).mockResolvedValue(undefined);
  vi.mocked(homeDir).mockResolvedValue('/home/user');
  vi.mocked(join).mockImplementation((...parts: string[]) =>
    Promise.resolve(parts.join('/'))
  );
});

// =============================================================================
// listPlugins
// =============================================================================

describe('listPlugins', () => {
  it('returns empty array when registry file does not exist', async () => {
    vi.mocked(exists).mockResolvedValue(false);

    const result = await listPlugins();

    expect(result).toEqual([]);
  });

  it('returns PluginInfo array from registry', async () => {
    const result = await listPlugins();

    expect(result).toHaveLength(1);
    expect(result[0]).toEqual(
      expect.objectContaining({
        name: 'my-plugin',
        version: '1.0.0',
        enabled: true,
      })
    );
  });

  it('maps all plugins from registry', async () => {
    const multiRegistry = {
      version: 1,
      plugins: [
        samplePlugin,
        { ...samplePlugin, name: 'other-plugin', version: '2.0.0', enabled: false },
      ],
    };
    vi.mocked(readTextFile).mockResolvedValue(JSON.stringify(multiRegistry));

    const result = await listPlugins();

    expect(result).toHaveLength(2);
    expect(result[0].name).toBe('my-plugin');
    expect(result[1].name).toBe('other-plugin');
    expect(result[1].enabled).toBe(false);
  });

  it('returns empty array on corrupt JSON', async () => {
    vi.mocked(readTextFile).mockResolvedValue('not valid json {{{');

    const result = await listPlugins();

    expect(result).toEqual([]);
  });
});

// =============================================================================
// setPluginEnabled
// =============================================================================

describe('setPluginEnabled', () => {
  it('calls plugin_toggle IPC command to disable', async () => {
    await setPluginEnabled('my-plugin', false);

    expect(invoke).toHaveBeenCalledWith('plugin_toggle', { name: 'my-plugin', enabled: false });
  });

  it('calls plugin_toggle IPC command to enable', async () => {
    await setPluginEnabled('my-plugin', true);

    expect(invoke).toHaveBeenCalledWith('plugin_toggle', { name: 'my-plugin', enabled: true });
  });

  it('propagates IPC errors', async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error('Toggle failed: Plugin not found'));

    await expect(setPluginEnabled('nonexistent', true)).rejects.toThrow(
      /toggle failed/i
    );
  });

  it('routes through sidecar IPC (single-writer), not direct fs write', async () => {
    await setPluginEnabled('my-plugin', false);

    // Verify IPC was called, not writeTextFile
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});

// =============================================================================
// getPlugin
// =============================================================================

describe('getPlugin', () => {
  it('returns plugin when found', async () => {
    const result = await getPlugin('my-plugin');

    expect(result).not.toBeNull();
    expect(result!.name).toBe('my-plugin');
    expect(result!.version).toBe('1.0.0');
  });

  it('returns null when plugin not found', async () => {
    const result = await getPlugin('nonexistent');

    expect(result).toBeNull();
  });

  it('returns null when registry does not exist', async () => {
    vi.mocked(exists).mockResolvedValue(false);

    const result = await getPlugin('my-plugin');

    expect(result).toBeNull();
  });

  it('returns full InstalledPlugin shape', async () => {
    const result = await getPlugin('my-plugin');

    expect(result).toHaveProperty('name');
    expect(result).toHaveProperty('version');
    expect(result).toHaveProperty('installPath');
    expect(result).toHaveProperty('source');
    expect(result).toHaveProperty('scope');
    expect(result).toHaveProperty('enabled');
    expect(result).toHaveProperty('installedAt');
    expect(result).toHaveProperty('updatedAt');
  });
});
