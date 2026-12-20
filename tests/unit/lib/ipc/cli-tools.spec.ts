/**
 * CLI Tools IPC Wrapper Tests
 *
 * Tests for src/lib/ipc/cli-tools.ts
 * Verifies Tauri invoke wrappers for CLI tool management.
 *
 * @see src/lib/ipc/cli-tools.ts
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Mock Setup
// =============================================================================

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

import { invoke } from '@tauri-apps/api/core';

// =============================================================================
// Import Target Functions
// =============================================================================

import {
  getToolCatalog,
  discoverTools,
  installTool,
  uninstallTool,
  checkToolUpdates,
  hideTool,
  unhideTool,
  getHiddenTools,
  disableTool,
  enableTool,
  getDisabledTools,
  isExternalInstallMethod,
  toolKindOf,
  docsUrlOf,
  type CliToolDefinition,
  type DiscoveredTool,
  type InstalledTool,
  type ToolUpdateInfo,
  type MacosPermission,
  type ToolCategory,
  type ToolPlatform,
  type InstalledSource,
} from '@/lib/ipc/cli-tools';

// =============================================================================
// Test Constants
// =============================================================================

const MOCK_TOOL_DEF: CliToolDefinition = {
  slug: 'exa',
  binaryName: 'exa',
  displayName: 'Exa',
  description: 'AI-powered web search',
  githubRepo: 'exa-labs/exa-js',
  category: 'web' as ToolCategory,
  platform: 'crossPlatform' as ToolPlatform,
  installMethod: 'githubRelease',
  versionFlag: '--version',
  iconifyIcon: 'mdi:search-web',
  fallbackIcon: 'search',
  capabilities: [{ label: 'Web search' }],
  macosPermissions: [],
  identityKeyword: 'exa',
};

const MOCK_DISCOVERED: DiscoveredTool = {
  slug: 'exa',
  installed: true,
  version: '1.2.0',
  source: 'managed' as InstalledSource,
  binaryPath: '/usr/local/bin/exa',
  latestVersion: '1.3.0',
  updateAvailable: true,
};

const MOCK_INSTALLED: InstalledTool = {
  slug: 'exa',
  version: '1.3.0',
  installedAt: '2026-03-21T10:00:00Z',
  binaryPath: '/usr/local/bin/exa',
  source: 'managed' as InstalledSource,
  sha256: 'abc123def456',
};

const MOCK_UPDATE: ToolUpdateInfo = {
  slug: 'exa',
  installedVersion: '1.2.0',
  latestVersion: '1.3.0',
  updateAvailable: true,
};

// =============================================================================
// Tests
// =============================================================================

describe('CLI Tools IPC Wrappers', () => {
  const mockedInvoke = vi.mocked(invoke);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ---------------------------------------------------------------------------
  // getToolCatalog
  // ---------------------------------------------------------------------------

  describe('getToolCatalog', () => {
    it('invokes get_tool_catalog and returns catalog array', async () => {
      mockedInvoke.mockResolvedValueOnce([MOCK_TOOL_DEF]);

      const result = await getToolCatalog();

      expect(mockedInvoke).toHaveBeenCalledWith('get_tool_catalog');
      expect(result).toEqual([MOCK_TOOL_DEF]);
    });

    it('returns empty array when no tools defined', async () => {
      mockedInvoke.mockResolvedValueOnce([]);

      const result = await getToolCatalog();

      expect(result).toEqual([]);
    });

    it('propagates errors from invoke', async () => {
      mockedInvoke.mockRejectedValueOnce(new Error('Backend unavailable'));

      await expect(getToolCatalog()).rejects.toThrow('Backend unavailable');
    });
  });

  // ---------------------------------------------------------------------------
  // discoverTools
  // ---------------------------------------------------------------------------

  describe('discoverTools', () => {
    it('invokes discover_tools and returns discovered array', async () => {
      mockedInvoke.mockResolvedValueOnce([MOCK_DISCOVERED]);

      const result = await discoverTools();

      expect(mockedInvoke).toHaveBeenCalledWith('discover_tools');
      expect(result).toEqual([MOCK_DISCOVERED]);
    });

    it('handles tool not installed', async () => {
      const notInstalled: DiscoveredTool = {
        slug: 'firecrawl',
        installed: false,
        version: null,
        source: null,
        binaryPath: null,
        latestVersion: '2.0.0',
        updateAvailable: false,
      };
      mockedInvoke.mockResolvedValueOnce([notInstalled]);

      const result = await discoverTools();

      expect(result[0].installed).toBe(false);
      expect(result[0].version).toBeNull();
      expect(result[0].source).toBeNull();
    });

    it('propagates errors from invoke', async () => {
      mockedInvoke.mockRejectedValueOnce(new Error('Discovery failed'));

      await expect(discoverTools()).rejects.toThrow('Discovery failed');
    });
  });

  // ---------------------------------------------------------------------------
  // installTool
  // ---------------------------------------------------------------------------

  describe('installTool', () => {
    it('invokes install_tool with slug and returns installed info', async () => {
      mockedInvoke.mockResolvedValueOnce(MOCK_INSTALLED);

      const result = await installTool('exa');

      expect(mockedInvoke).toHaveBeenCalledWith('install_tool', { slug: 'exa' });
      expect(result).toEqual(MOCK_INSTALLED);
    });

    it('propagates errors from invoke', async () => {
      mockedInvoke.mockRejectedValueOnce(new Error('Download failed'));

      await expect(installTool('exa')).rejects.toThrow('Download failed');
    });
  });

  // ---------------------------------------------------------------------------
  // uninstallTool
  // ---------------------------------------------------------------------------

  describe('uninstallTool', () => {
    it('invokes uninstall_tool with slug', async () => {
      mockedInvoke.mockResolvedValueOnce(undefined);

      await uninstallTool('exa');

      expect(mockedInvoke).toHaveBeenCalledWith('uninstall_tool', { slug: 'exa' });
    });

    it('propagates errors from invoke', async () => {
      mockedInvoke.mockRejectedValueOnce(new Error('Uninstall failed'));

      await expect(uninstallTool('exa')).rejects.toThrow('Uninstall failed');
    });
  });

  // ---------------------------------------------------------------------------
  // checkToolUpdates
  // ---------------------------------------------------------------------------

  describe('checkToolUpdates', () => {
    it('invokes check_tool_updates and returns update info', async () => {
      mockedInvoke.mockResolvedValueOnce([MOCK_UPDATE]);

      const result = await checkToolUpdates();

      expect(mockedInvoke).toHaveBeenCalledWith('check_tool_updates');
      expect(result).toEqual([MOCK_UPDATE]);
    });

    it('returns empty when all tools up to date', async () => {
      mockedInvoke.mockResolvedValueOnce([]);

      const result = await checkToolUpdates();

      expect(result).toEqual([]);
    });

    it('propagates errors from invoke', async () => {
      mockedInvoke.mockRejectedValueOnce(new Error('Network error'));

      await expect(checkToolUpdates()).rejects.toThrow('Network error');
    });
  });

  // ---------------------------------------------------------------------------
  // hideTool
  // ---------------------------------------------------------------------------

  describe('hideTool', () => {
    it('invokes hide_tool with slug', async () => {
      mockedInvoke.mockResolvedValueOnce(undefined);

      await hideTool('remindctl');

      expect(mockedInvoke).toHaveBeenCalledWith('hide_tool', { slug: 'remindctl' });
    });

    it('propagates errors from invoke', async () => {
      mockedInvoke.mockRejectedValueOnce(new Error('Registry write failed'));

      await expect(hideTool('remindctl')).rejects.toThrow('Registry write failed');
    });
  });

  // ---------------------------------------------------------------------------
  // unhideTool
  // ---------------------------------------------------------------------------

  describe('unhideTool', () => {
    it('invokes unhide_tool with slug', async () => {
      mockedInvoke.mockResolvedValueOnce(undefined);

      await unhideTool('remindctl');

      expect(mockedInvoke).toHaveBeenCalledWith('unhide_tool', { slug: 'remindctl' });
    });

    it('propagates errors from invoke', async () => {
      mockedInvoke.mockRejectedValueOnce(new Error('Registry write failed'));

      await expect(unhideTool('remindctl')).rejects.toThrow('Registry write failed');
    });
  });

  // ---------------------------------------------------------------------------
  // getHiddenTools
  // ---------------------------------------------------------------------------

  describe('getHiddenTools', () => {
    it('invokes get_hidden_tools and returns slug array', async () => {
      mockedInvoke.mockResolvedValueOnce(['remindctl', 'memo']);

      const result = await getHiddenTools();

      expect(mockedInvoke).toHaveBeenCalledWith('get_hidden_tools');
      expect(result).toEqual(['remindctl', 'memo']);
    });

    it('returns empty array when nothing hidden', async () => {
      mockedInvoke.mockResolvedValueOnce([]);

      const result = await getHiddenTools();

      expect(result).toEqual([]);
    });

    it('propagates errors from invoke', async () => {
      mockedInvoke.mockRejectedValueOnce(new Error('Registry read failed'));

      await expect(getHiddenTools()).rejects.toThrow('Registry read failed');
    });
  });

  // ---------------------------------------------------------------------------
  // disableTool
  // ---------------------------------------------------------------------------

  describe('disableTool', () => {
    it('invokes disable_tool with slug', async () => {
      mockedInvoke.mockResolvedValueOnce(undefined);

      await disableTool('remindctl');

      expect(mockedInvoke).toHaveBeenCalledWith('disable_tool', { slug: 'remindctl' });
    });

    it('propagates errors from invoke', async () => {
      mockedInvoke.mockRejectedValueOnce(new Error('Registry write failed'));

      await expect(disableTool('remindctl')).rejects.toThrow('Registry write failed');
    });
  });

  // ---------------------------------------------------------------------------
  // enableTool
  // ---------------------------------------------------------------------------

  describe('enableTool', () => {
    it('invokes enable_tool with slug', async () => {
      mockedInvoke.mockResolvedValueOnce(undefined);

      await enableTool('remindctl');

      expect(mockedInvoke).toHaveBeenCalledWith('enable_tool', { slug: 'remindctl' });
    });

    it('propagates errors from invoke', async () => {
      mockedInvoke.mockRejectedValueOnce(new Error('Registry write failed'));

      await expect(enableTool('remindctl')).rejects.toThrow('Registry write failed');
    });
  });

  // ---------------------------------------------------------------------------
  // getDisabledTools
  // ---------------------------------------------------------------------------

  describe('getDisabledTools', () => {
    it('invokes get_disabled_tools and returns slug array', async () => {
      mockedInvoke.mockResolvedValueOnce(['remindctl', 'memo']);

      const result = await getDisabledTools();

      expect(mockedInvoke).toHaveBeenCalledWith('get_disabled_tools');
      expect(result).toEqual(['remindctl', 'memo']);
    });

    it('returns empty array when nothing disabled', async () => {
      mockedInvoke.mockResolvedValueOnce([]);

      const result = await getDisabledTools();

      expect(result).toEqual([]);
    });

    it('propagates errors from invoke', async () => {
      mockedInvoke.mockRejectedValueOnce(new Error('Registry read failed'));

      await expect(getDisabledTools()).rejects.toThrow('Registry read failed');
    });
  });

  // ---------------------------------------------------------------------------
  // Type exports
  // ---------------------------------------------------------------------------

  describe('type exports', () => {
    it('exports CliToolDefinition type with correct shape', () => {
      const def: CliToolDefinition = MOCK_TOOL_DEF;
      expect(def.slug).toBe('exa');
      expect(def.category).toBe('web');
      expect(def.platform).toBe('crossPlatform');
      expect(def.capabilities).toHaveLength(1);
      expect(def.macosPermissions).toHaveLength(0);
    });

    it('exports DiscoveredTool type with nullable fields', () => {
      const discovered: DiscoveredTool = {
        slug: 'test',
        installed: false,
        version: null,
        source: null,
        binaryPath: null,
        latestVersion: null,
        updateAvailable: false,
      };
      expect(discovered.version).toBeNull();
      expect(discovered.source).toBeNull();
      expect(discovered.binaryPath).toBeNull();
      expect(discovered.latestVersion).toBeNull();
    });

    it('exports InstalledTool type with correct shape', () => {
      const installed: InstalledTool = MOCK_INSTALLED;
      expect(installed.source).toBe('managed');
      expect(installed.sha256).toBe('abc123def456');
    });

    it('exports MacosPermission type', () => {
      const perm: MacosPermission = {
        name: 'Accessibility',
        instruction: 'Go to System Preferences > Security & Privacy',
      };
      expect(perm.name).toBe('Accessibility');
    });
  });

  // ===========================================================================
  // Install-method helpers (delegation CLIs)
  // ===========================================================================

  describe('install-method helpers', () => {
    it('classifies External install method as delegation with docs url', () => {
      const external = { external: { docsUrl: 'https://github.com/openai/codex' } } as const;
      expect(isExternalInstallMethod(external)).toBe(true);
      expect(toolKindOf(external)).toBe('delegation');
      expect(docsUrlOf(external)).toBe('https://github.com/openai/codex');
    });

    it('classifies all native install methods as native with null docs url', () => {
      const natives = [
        'githubRelease',
        'userBinary',
        { pythonPackage: { packageName: null } },
      ] as const;
      for (const m of natives) {
        expect(isExternalInstallMethod(m)).toBe(false);
        expect(toolKindOf(m)).toBe('native');
        expect(docsUrlOf(m)).toBeNull();
      }
    });
  });
});
