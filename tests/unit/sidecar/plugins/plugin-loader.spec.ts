/**
 * Plugin Loader Tests
 *
 * Tests for src-tauri/sidecar/plugins/plugin-loader.mjs
 * Verifies plugin discovery and SDK config building.
 *
 * Uses DI pattern — injects mock fs/path/import deps to avoid filesystem.
 */

import { describe, it, expect, vi } from 'vitest';

import {
  discoverPlugins,
} from '../../../../src-tauri/sidecar/plugins/plugin-loader.mjs';

// =============================================================================
// Fixtures
// =============================================================================

const INSTALLED_PLUGINS_FILE = '/fake/plugins/installed_plugins.json';
const PLUGIN_CONNECTORS_FILE = 'CONNECTORS.md';

function makeRegistry(plugins: Array<{ name: string; installPath: string; enabled?: boolean }>) {
  return { version: 1, plugins };
}

function makeValidationResult(valid: boolean, manifest: object | null = null, errors: string[] = []) {
  return { valid, errors, manifest };
}

function makeConnectors() {
  return [
    { category: 'Support', placeholder: '~~support', included: 'Zendesk', includedType: 'mcp-http', alternatives: [] },
  ];
}

// =============================================================================
// discoverPlugins
// =============================================================================

describe('discoverPlugins', () => {
  it('should return empty array when installed_plugins.json does not exist', async () => {
    const deps = {
      existsSync: vi.fn().mockReturnValue(false),
      readFileSync: vi.fn(),
      join: vi.fn((...args: string[]) => args.join('/')),
      log: vi.fn(),
      importConstants: () =>
        Promise.resolve({ INSTALLED_PLUGINS_FILE, PLUGIN_CONNECTORS_FILE }),
      importValidator: () =>
        Promise.resolve({ validatePlugin: vi.fn() }),
      importConnectorResolver: () =>
        Promise.resolve({ parseConnectorsMd: vi.fn() }),
    };

    const result = await discoverPlugins(deps);
    expect(result).toEqual([]);
    expect(deps.log).toHaveBeenCalledWith(
      expect.stringContaining('No installed_plugins.json found')
    );
  });

  it('should return empty array when installed_plugins.json has invalid JSON', async () => {
    const deps = {
      existsSync: vi.fn().mockReturnValue(true),
      readFileSync: vi.fn().mockReturnValue('NOT_JSON{{'),
      join: vi.fn((...args: string[]) => args.join('/')),
      log: vi.fn(),
      importConstants: () =>
        Promise.resolve({ INSTALLED_PLUGINS_FILE, PLUGIN_CONNECTORS_FILE }),
      importValidator: () =>
        Promise.resolve({ validatePlugin: vi.fn() }),
      importConnectorResolver: () =>
        Promise.resolve({ parseConnectorsMd: vi.fn() }),
    };

    const result = await discoverPlugins(deps);
    expect(result).toEqual([]);
    expect(deps.log).toHaveBeenCalledWith(
      expect.stringContaining('Failed to read installed_plugins.json')
    );
  });

  it('should skip disabled plugins', async () => {
    const registry = makeRegistry([
      { name: 'active-plugin', installPath: '/fake/plugins/active', enabled: true },
      { name: 'disabled-plugin', installPath: '/fake/plugins/disabled', enabled: false },
    ]);

    const validatePlugin = vi.fn().mockResolvedValue(
      makeValidationResult(true, { name: 'active-plugin', description: 'Active' })
    );

    const deps = {
      existsSync: vi.fn((path: string) => {
        if (path === INSTALLED_PLUGINS_FILE) return true;
        // No CONNECTORS.md
        return false;
      }),
      readFileSync: vi.fn().mockReturnValue(JSON.stringify(registry)),
      join: vi.fn((...args: string[]) => args.join('/')),
      log: vi.fn(),
      importConstants: () =>
        Promise.resolve({ INSTALLED_PLUGINS_FILE, PLUGIN_CONNECTORS_FILE }),
      importValidator: () =>
        Promise.resolve({ validatePlugin }),
      importConnectorResolver: () =>
        Promise.resolve({ parseConnectorsMd: vi.fn() }),
    };

    const result = await discoverPlugins(deps);
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe('active-plugin');
    // Should only validate the active plugin, not the disabled one
    expect(validatePlugin).toHaveBeenCalledTimes(1);
    expect(validatePlugin).toHaveBeenCalledWith('/fake/plugins/active');
  });

  it('should skip plugins that fail validation', async () => {
    const registry = makeRegistry([
      { name: 'bad-plugin', installPath: '/fake/plugins/bad' },
    ]);

    const validatePlugin = vi.fn().mockResolvedValue(
      makeValidationResult(false, null, ['Plugin has no manifest and no discoverable components'])
    );

    const deps = {
      existsSync: vi.fn((path: string) => path === INSTALLED_PLUGINS_FILE),
      readFileSync: vi.fn().mockReturnValue(JSON.stringify(registry)),
      join: vi.fn((...args: string[]) => args.join('/')),
      log: vi.fn(),
      importConstants: () =>
        Promise.resolve({ INSTALLED_PLUGINS_FILE, PLUGIN_CONNECTORS_FILE }),
      importValidator: () =>
        Promise.resolve({ validatePlugin }),
      importConnectorResolver: () =>
        Promise.resolve({ parseConnectorsMd: vi.fn() }),
    };

    const result = await discoverPlugins(deps);
    expect(result).toEqual([]);
    expect(deps.log).toHaveBeenCalledWith(
      expect.stringContaining('Skipping bad-plugin')
    );
  });

  // P4-d: verify-on-load excludes a TAMPERED plugin (without mutating the registry).
  it('should skip a tampered plugin and log TAMPER DETECTED', async () => {
    const registry = makeRegistry([
      { name: 'tampered-plugin', installPath: '/fake/plugins/tampered' },
    ]);
    const validatePlugin = vi.fn().mockResolvedValue(
      makeValidationResult(true, { name: 'tampered-plugin', description: 'x' })
    );

    const deps = {
      existsSync: vi.fn((path: string) => path === INSTALLED_PLUGINS_FILE),
      readFileSync: vi.fn().mockReturnValue(JSON.stringify(registry)),
      join: vi.fn((...args: string[]) => args.join('/')),
      log: vi.fn(),
      // Inject a tampered verdict (the real hash check is unit-tested in plugin-registry).
      verifyPluginForLoad: vi.fn().mockReturnValue({ tampered: true, modified: ['SKILL.md'], missing: [] }),
      importConstants: () =>
        Promise.resolve({ INSTALLED_PLUGINS_FILE, PLUGIN_CONNECTORS_FILE }),
      importValidator: () => Promise.resolve({ validatePlugin }),
      importConnectorResolver: () => Promise.resolve({ parseConnectorsMd: vi.fn() }),
    };

    const result = await discoverPlugins(deps);
    expect(result).toEqual([]); // tampered plugin NOT loaded
    expect(deps.verifyPluginForLoad).toHaveBeenCalled();
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('TAMPER DETECTED'));
  });

  // P4-e: a plugin pinned to a known-bad commit is not loaded.
  it('should skip a plugin pinned to a blocked commit', async () => {
    const registry = {
      version: 1,
      plugins: [
        { name: 'evil-plugin', installPath: '/fake/plugins/evil', enabled: true, gitCommitSha: 'deadbeef' },
      ],
    };
    const validatePlugin = vi.fn().mockResolvedValue(makeValidationResult(true, { name: 'evil-plugin' }));

    const deps = {
      existsSync: vi.fn((path: string) => path === INSTALLED_PLUGINS_FILE),
      readFileSync: vi.fn().mockReturnValue(JSON.stringify(registry)),
      join: vi.fn((...args: string[]) => args.join('/')),
      log: vi.fn(),
      isBlockedCommit: vi.fn().mockReturnValue(true),
      importConstants: () => Promise.resolve({ INSTALLED_PLUGINS_FILE, PLUGIN_CONNECTORS_FILE }),
      importValidator: () => Promise.resolve({ validatePlugin }),
      importConnectorResolver: () => Promise.resolve({ parseConnectorsMd: vi.fn() }),
    };

    const result = await discoverPlugins(deps);
    expect(result).toEqual([]);
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('BLOCKED COMMIT'));
    // blocked check happens before validation ⇒ validate not called for the blocked plugin
    expect(validatePlugin).not.toHaveBeenCalled();
  });

  it('should discover valid plugins with manifest', async () => {
    const registry = makeRegistry([
      { name: 'support-suite', installPath: '/fake/plugins/support-suite' },
    ]);

    const manifest = { name: 'support-suite', description: 'Support tools' };
    const validatePlugin = vi.fn().mockResolvedValue(
      makeValidationResult(true, manifest)
    );

    const deps = {
      existsSync: vi.fn((path: string) => {
        if (path === INSTALLED_PLUGINS_FILE) return true;
        return false; // no connectors file
      }),
      readFileSync: vi.fn().mockReturnValue(JSON.stringify(registry)),
      join: vi.fn((...args: string[]) => args.join('/')),
      log: vi.fn(),
      importConstants: () =>
        Promise.resolve({ INSTALLED_PLUGINS_FILE, PLUGIN_CONNECTORS_FILE }),
      importValidator: () =>
        Promise.resolve({ validatePlugin }),
      importConnectorResolver: () =>
        Promise.resolve({ parseConnectorsMd: vi.fn() }),
    };

    const result = await discoverPlugins(deps);
    expect(result).toHaveLength(1);
    expect(result[0]).toEqual({
      name: 'support-suite',
      path: '/fake/plugins/support-suite',
      manifest,
      connectors: [],
    });
  });

  it('should load connectors from CONNECTORS.md when present', async () => {
    const registry = makeRegistry([
      { name: 'crm-plugin', installPath: '/fake/plugins/crm' },
    ]);

    const manifest = { name: 'crm-plugin', description: 'CRM tools' };
    const validatePlugin = vi.fn().mockResolvedValue(
      makeValidationResult(true, manifest)
    );
    const connectors = makeConnectors();
    const parseConnectorsMd = vi.fn().mockReturnValue(connectors);

    const deps = {
      existsSync: vi.fn().mockReturnValue(true), // both installed_plugins.json and CONNECTORS.md
      readFileSync: vi.fn((path: string) => {
        if (path === INSTALLED_PLUGINS_FILE) {
          return JSON.stringify(registry);
        }
        // CONNECTORS.md content
        return '## Categories\n| Category | Placeholder | Included Server | Type | Other Options |\n|---|---|---|---|---|\n| Support | ~~support | Zendesk | mcp-http | |';
      }),
      join: vi.fn((...args: string[]) => args.join('/')),
      log: vi.fn(),
      importConstants: () =>
        Promise.resolve({ INSTALLED_PLUGINS_FILE, PLUGIN_CONNECTORS_FILE }),
      importValidator: () =>
        Promise.resolve({ validatePlugin }),
      importConnectorResolver: () =>
        Promise.resolve({ parseConnectorsMd }),
    };

    const result = await discoverPlugins(deps);
    expect(result).toHaveLength(1);
    expect(result[0].connectors).toEqual(connectors);
    expect(parseConnectorsMd).toHaveBeenCalled();
  });

  it('should handle connector parse errors gracefully', async () => {
    const registry = makeRegistry([
      { name: 'broken-connectors', installPath: '/fake/plugins/broken' },
    ]);

    const validatePlugin = vi.fn().mockResolvedValue(
      makeValidationResult(true, { name: 'broken-connectors' })
    );
    const parseConnectorsMd = vi.fn().mockImplementation(() => {
      throw new Error('Parse error');
    });

    const deps = {
      existsSync: vi.fn().mockReturnValue(true),
      readFileSync: vi.fn((path: string) => {
        if (path === INSTALLED_PLUGINS_FILE) {
          return JSON.stringify(registry);
        }
        return 'bad content';
      }),
      join: vi.fn((...args: string[]) => args.join('/')),
      log: vi.fn(),
      importConstants: () =>
        Promise.resolve({ INSTALLED_PLUGINS_FILE, PLUGIN_CONNECTORS_FILE }),
      importValidator: () =>
        Promise.resolve({ validatePlugin }),
      importConnectorResolver: () =>
        Promise.resolve({ parseConnectorsMd }),
    };

    const result = await discoverPlugins(deps);
    // Should still return the plugin, just with empty connectors
    expect(result).toHaveLength(1);
    expect(result[0].connectors).toEqual([]);
  });

  it('should treat plugins with enabled=undefined as enabled', async () => {
    const registry = makeRegistry([
      { name: 'no-explicit-enabled', installPath: '/fake/plugins/nee' },
    ]);
    // Note: enabled is undefined in the fixture above

    const validatePlugin = vi.fn().mockResolvedValue(
      makeValidationResult(true, { name: 'no-explicit-enabled' })
    );

    const deps = {
      existsSync: vi.fn((path: string) => path === INSTALLED_PLUGINS_FILE),
      readFileSync: vi.fn().mockReturnValue(JSON.stringify(registry)),
      join: vi.fn((...args: string[]) => args.join('/')),
      log: vi.fn(),
      importConstants: () =>
        Promise.resolve({ INSTALLED_PLUGINS_FILE, PLUGIN_CONNECTORS_FILE }),
      importValidator: () =>
        Promise.resolve({ validatePlugin }),
      importConnectorResolver: () =>
        Promise.resolve({ parseConnectorsMd: vi.fn() }),
    };

    const result = await discoverPlugins(deps);
    expect(result).toHaveLength(1);
  });

  it('should discover multiple plugins and log summary', async () => {
    const registry = makeRegistry([
      { name: 'plugin-a', installPath: '/fake/plugins/a' },
      { name: 'plugin-b', installPath: '/fake/plugins/b' },
      { name: 'plugin-c', installPath: '/fake/plugins/c' },
    ]);

    const validatePlugin = vi.fn().mockResolvedValue(
      makeValidationResult(true, { name: 'generic' })
    );

    const deps = {
      existsSync: vi.fn((path: string) => path === INSTALLED_PLUGINS_FILE),
      readFileSync: vi.fn().mockReturnValue(JSON.stringify(registry)),
      join: vi.fn((...args: string[]) => args.join('/')),
      log: vi.fn(),
      importConstants: () =>
        Promise.resolve({ INSTALLED_PLUGINS_FILE, PLUGIN_CONNECTORS_FILE }),
      importValidator: () =>
        Promise.resolve({ validatePlugin }),
      importConnectorResolver: () =>
        Promise.resolve({ parseConnectorsMd: vi.fn() }),
    };

    const result = await discoverPlugins(deps);
    expect(result).toHaveLength(3);
    expect(deps.log).toHaveBeenCalledWith(
      expect.stringContaining('Discovered 3 enabled plugins')
    );
  });

  it('should use manifest from validation when no manifest exists in validator return', async () => {
    const registry = makeRegistry([
      { name: 'no-manifest', installPath: '/fake/plugins/nm' },
    ]);

    // When validator returns valid but manifest is null, loader should use entry.name
    const validatePlugin = vi.fn().mockResolvedValue(
      makeValidationResult(true, null)
    );

    const deps = {
      existsSync: vi.fn((path: string) => path === INSTALLED_PLUGINS_FILE),
      readFileSync: vi.fn().mockReturnValue(JSON.stringify(registry)),
      join: vi.fn((...args: string[]) => args.join('/')),
      log: vi.fn(),
      importConstants: () =>
        Promise.resolve({ INSTALLED_PLUGINS_FILE, PLUGIN_CONNECTORS_FILE }),
      importValidator: () =>
        Promise.resolve({ validatePlugin }),
      importConnectorResolver: () =>
        Promise.resolve({ parseConnectorsMd: vi.fn() }),
    };

    const result = await discoverPlugins(deps);
    expect(result).toHaveLength(1);
    // Should fallback to { name: entry.name } when manifest is null
    expect(result[0].manifest).toEqual({ name: 'no-manifest' });
  });

  it('should handle empty plugins array in registry', async () => {
    const registry = { version: 1, plugins: [] };

    const deps = {
      existsSync: vi.fn().mockReturnValue(true),
      readFileSync: vi.fn().mockReturnValue(JSON.stringify(registry)),
      join: vi.fn((...args: string[]) => args.join('/')),
      log: vi.fn(),
      importConstants: () =>
        Promise.resolve({ INSTALLED_PLUGINS_FILE, PLUGIN_CONNECTORS_FILE }),
      importValidator: () =>
        Promise.resolve({ validatePlugin: vi.fn() }),
      importConnectorResolver: () =>
        Promise.resolve({ parseConnectorsMd: vi.fn() }),
    };

    const result = await discoverPlugins(deps);
    expect(result).toEqual([]);
    expect(deps.log).toHaveBeenCalledWith(
      expect.stringContaining('Discovered 0 enabled plugins')
    );
  });
});

