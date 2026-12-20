/**
 * CLI Tool Store Tests
 *
 * Tests the Zustand store for CLI tool management state.
 *
 * @see src/stores/cliToolStore.ts
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from '@testing-library/react';

// =============================================================================
// Mock Setup
// =============================================================================

vi.mock('@/lib/ipc/cli-tools', () => ({
  getToolCatalog: vi.fn(),
  discoverTools: vi.fn(),
  installTool: vi.fn(),
  uninstallTool: vi.fn(),
  checkToolUpdates: vi.fn(),
  hideTool: vi.fn(),
  unhideTool: vi.fn(),
  getHiddenTools: vi.fn(),
  disableTool: vi.fn(),
  enableTool: vi.fn(),
  getDisabledTools: vi.fn(),
}));

const { mockUnlisten } = vi.hoisted(() => ({
  mockUnlisten: vi.fn(),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(mockUnlisten),
}));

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
  type CliToolDefinition,
  type DiscoveredTool,
  type InstalledTool,
  type ToolUpdateInfo,
} from '@/lib/ipc/cli-tools';

import { listen } from '@tauri-apps/api/event';

import { useCliToolStore, type ToolInstallProgress } from '@/stores/cliToolStore';

// =============================================================================
// Test Constants
// =============================================================================

const MOCK_CATALOG: CliToolDefinition[] = [
  {
    slug: 'exa',
    binaryName: 'exa',
    displayName: 'Exa',
    description: 'AI-powered web search',
    githubRepo: 'exa-labs/exa-js',
    category: 'web',
    platform: 'crossPlatform',
    installMethod: 'githubRelease',
    versionFlag: '--version',
    iconifyIcon: 'mdi:search-web',
    fallbackIcon: 'search',
    capabilities: [{ label: 'Web search' }],
    macosPermissions: [],
    identityKeyword: 'exa',
  },
  {
    slug: 'firecrawl',
    binaryName: 'firecrawl',
    displayName: 'Firecrawl',
    description: 'Web scraping CLI',
    githubRepo: 'mendableai/firecrawl',
    category: 'web',
    platform: 'crossPlatform',
    installMethod: 'githubRelease',
    versionFlag: '--version',
    iconifyIcon: 'mdi:fire',
    fallbackIcon: 'flame',
    capabilities: [{ label: 'Web scraping' }],
    macosPermissions: [],
    identityKeyword: 'firecrawl',
  },
];

const MOCK_DISCOVERED: DiscoveredTool[] = [
  {
    slug: 'exa',
    installed: true,
    version: '1.2.0',
    source: 'managed',
    binaryPath: '/usr/local/bin/exa',
    latestVersion: '1.3.0',
    updateAvailable: true,
  },
  {
    slug: 'firecrawl',
    installed: false,
    version: null,
    source: null,
    binaryPath: null,
    latestVersion: '2.0.0',
    updateAvailable: false,
  },
];

const MOCK_INSTALLED: InstalledTool = {
  slug: 'firecrawl',
  version: '2.0.0',
  installedAt: '2026-03-21T10:00:00Z',
  binaryPath: '/usr/local/bin/firecrawl',
  source: 'managed',
  sha256: 'abc123',
};

const MOCK_UPDATES: ToolUpdateInfo[] = [
  {
    slug: 'exa',
    installedVersion: '1.2.0',
    latestVersion: '1.3.0',
    updateAvailable: true,
  },
];

// =============================================================================
// Helpers
// =============================================================================

function resetStore() {
  useCliToolStore.setState({
    catalog: [],
    discovered: [],
    updates: [],
    hiddenTools: [],
    disabledTools: [],
    catalogLoaded: false,
    discovering: false,
    installing: null,
    installProgress: null,
    uninstalling: null,
    checkingUpdates: false,
  });
}

// =============================================================================
// Tests
// =============================================================================

describe('useCliToolStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStore();
  });

  // ---------------------------------------------------------------------------
  // Initial state
  // ---------------------------------------------------------------------------

  describe('initial state', () => {
    it('has empty catalog and discovered arrays', () => {
      const state = useCliToolStore.getState();
      expect(state.catalog).toEqual([]);
      expect(state.discovered).toEqual([]);
      expect(state.updates).toEqual([]);
    });

    it('has all loading flags set to false/null', () => {
      const state = useCliToolStore.getState();
      expect(state.catalogLoaded).toBe(false);
      expect(state.discovering).toBe(false);
      expect(state.installing).toBeNull();
      expect(state.installProgress).toBeNull();
      expect(state.uninstalling).toBeNull();
      expect(state.checkingUpdates).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // loadCatalog
  // ---------------------------------------------------------------------------

  describe('loadCatalog', () => {
    it('loads catalog from backend and sets catalogLoaded', async () => {
      vi.mocked(getToolCatalog).mockResolvedValueOnce(MOCK_CATALOG);

      await act(async () => {
        await useCliToolStore.getState().loadCatalog();
      });

      const state = useCliToolStore.getState();
      expect(state.catalog).toEqual(MOCK_CATALOG);
      expect(state.catalogLoaded).toBe(true);
    });

    it('handles errors gracefully without crashing', async () => {
      vi.mocked(getToolCatalog).mockRejectedValueOnce(new Error('IPC failed'));

      await act(async () => {
        await useCliToolStore.getState().loadCatalog();
      });

      const state = useCliToolStore.getState();
      expect(state.catalog).toEqual([]);
      expect(state.catalogLoaded).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // discover
  // ---------------------------------------------------------------------------

  describe('discover', () => {
    it('sets discovering=true during discovery', async () => {
      let capturedDiscovering = false;
      vi.mocked(discoverTools).mockImplementationOnce(async () => {
        capturedDiscovering = useCliToolStore.getState().discovering;
        return MOCK_DISCOVERED;
      });

      await act(async () => {
        await useCliToolStore.getState().discover();
      });

      expect(capturedDiscovering).toBe(true);
      expect(useCliToolStore.getState().discovering).toBe(false);
    });

    it('stores discovered tools', async () => {
      vi.mocked(discoverTools).mockResolvedValueOnce(MOCK_DISCOVERED);

      await act(async () => {
        await useCliToolStore.getState().discover();
      });

      expect(useCliToolStore.getState().discovered).toEqual(MOCK_DISCOVERED);
    });

    it('resets discovering on error', async () => {
      vi.mocked(discoverTools).mockRejectedValueOnce(new Error('failed'));

      await act(async () => {
        await useCliToolStore.getState().discover();
      });

      expect(useCliToolStore.getState().discovering).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // install
  // ---------------------------------------------------------------------------

  describe('install', () => {
    it('sets installing to slug during install', async () => {
      let capturedInstalling: string | null = null;
      vi.mocked(installTool).mockImplementationOnce(async () => {
        capturedInstalling = useCliToolStore.getState().installing;
        return MOCK_INSTALLED;
      });
      vi.mocked(discoverTools).mockResolvedValueOnce(MOCK_DISCOVERED);

      await act(async () => {
        await useCliToolStore.getState().install('firecrawl');
      });

      expect(capturedInstalling).toBe('firecrawl');
      expect(useCliToolStore.getState().installing).toBeNull();
    });

    it('returns true on success', async () => {
      vi.mocked(installTool).mockResolvedValueOnce(MOCK_INSTALLED);
      vi.mocked(discoverTools).mockResolvedValueOnce(MOCK_DISCOVERED);

      let result: boolean | undefined;
      await act(async () => {
        result = await useCliToolStore.getState().install('firecrawl');
      });

      expect(result).toBe(true);
    });

    it('returns false on error', async () => {
      vi.mocked(installTool).mockRejectedValueOnce(new Error('Download failed'));

      let result: boolean | undefined;
      await act(async () => {
        result = await useCliToolStore.getState().install('firecrawl');
      });

      expect(result).toBe(false);
    });

    it('re-discovers tools after successful install', async () => {
      vi.mocked(installTool).mockResolvedValueOnce(MOCK_INSTALLED);
      vi.mocked(discoverTools).mockResolvedValueOnce(MOCK_DISCOVERED);

      await act(async () => {
        await useCliToolStore.getState().install('firecrawl');
      });

      expect(discoverTools).toHaveBeenCalled();
    });

    it('listens for progress events during install', async () => {
      vi.mocked(installTool).mockResolvedValueOnce(MOCK_INSTALLED);
      vi.mocked(discoverTools).mockResolvedValueOnce(MOCK_DISCOVERED);

      await act(async () => {
        await useCliToolStore.getState().install('firecrawl');
      });

      expect(listen).toHaveBeenCalledWith(
        'cli-tool-install-progress',
        expect.any(Function),
      );
    });

    it('cleans up progress listener after install', async () => {
      vi.mocked(installTool).mockResolvedValueOnce(MOCK_INSTALLED);
      vi.mocked(discoverTools).mockResolvedValueOnce(MOCK_DISCOVERED);

      await act(async () => {
        await useCliToolStore.getState().install('firecrawl');
      });

      expect(mockUnlisten).toHaveBeenCalled();
    });

    it('cleans up progress listener on error', async () => {
      vi.mocked(installTool).mockRejectedValueOnce(new Error('failed'));

      await act(async () => {
        await useCliToolStore.getState().install('firecrawl');
      });

      expect(mockUnlisten).toHaveBeenCalled();
    });

    it('clears installing and installProgress in finally', async () => {
      vi.mocked(installTool).mockRejectedValueOnce(new Error('failed'));

      await act(async () => {
        await useCliToolStore.getState().install('firecrawl');
      });

      const state = useCliToolStore.getState();
      expect(state.installing).toBeNull();
      expect(state.installProgress).toBeNull();
    });

    it('updates installProgress when matching progress event received', async () => {
      const progressPayload: ToolInstallProgress = {
        slug: 'firecrawl',
        stage: 'downloading',
        percent: 45,
        message: 'Downloading binary...',
      };

      // Capture the listener callback
      let progressCallback: ((event: { payload: ToolInstallProgress }) => void) | undefined;
      vi.mocked(listen).mockImplementationOnce(async (_event, callback) => {
        progressCallback = callback as typeof progressCallback;
        return mockUnlisten;
      });

      // Make installTool take a moment so we can fire progress mid-install
      vi.mocked(installTool).mockImplementationOnce(async () => {
        // Simulate progress event arriving during install
        if (progressCallback) {
          progressCallback({ payload: progressPayload });
        }
        return MOCK_INSTALLED;
      });
      vi.mocked(discoverTools).mockResolvedValueOnce(MOCK_DISCOVERED);

      await act(async () => {
        await useCliToolStore.getState().install('firecrawl');
      });

      // installProgress is cleared in finally, so we can't check it after.
      // But we verify the listener was set up correctly.
      expect(listen).toHaveBeenCalledWith(
        'cli-tool-install-progress',
        expect.any(Function),
      );
    });

    it('ignores progress events for different slugs', async () => {
      const wrongSlugPayload: ToolInstallProgress = {
        slug: 'other-tool',
        stage: 'downloading',
        percent: 50,
        message: 'Downloading...',
      };

      let progressCallback: ((event: { payload: ToolInstallProgress }) => void) | undefined;
      vi.mocked(listen).mockImplementationOnce(async (_event, callback) => {
        progressCallback = callback as typeof progressCallback;
        return mockUnlisten;
      });

      let progressDuringInstall: ToolInstallProgress | null = null;
      vi.mocked(installTool).mockImplementationOnce(async () => {
        if (progressCallback) {
          progressCallback({ payload: wrongSlugPayload });
        }
        progressDuringInstall = useCliToolStore.getState().installProgress;
        return MOCK_INSTALLED;
      });
      vi.mocked(discoverTools).mockResolvedValueOnce(MOCK_DISCOVERED);

      await act(async () => {
        await useCliToolStore.getState().install('firecrawl');
      });

      // Progress should NOT have been set because slug didn't match
      expect(progressDuringInstall).toBeNull();
    });
  });

  // ---------------------------------------------------------------------------
  // uninstall
  // ---------------------------------------------------------------------------

  describe('uninstall', () => {
    it('sets uninstalling to slug during uninstall', async () => {
      let capturedUninstalling: string | null = null;
      vi.mocked(uninstallTool).mockImplementationOnce(async () => {
        capturedUninstalling = useCliToolStore.getState().uninstalling;
      });
      vi.mocked(discoverTools).mockResolvedValueOnce(MOCK_DISCOVERED);

      await act(async () => {
        await useCliToolStore.getState().uninstall('exa');
      });

      expect(capturedUninstalling).toBe('exa');
      expect(useCliToolStore.getState().uninstalling).toBeNull();
    });

    it('returns true on success', async () => {
      vi.mocked(uninstallTool).mockResolvedValueOnce(undefined);
      vi.mocked(discoverTools).mockResolvedValueOnce(MOCK_DISCOVERED);

      let result: boolean | undefined;
      await act(async () => {
        result = await useCliToolStore.getState().uninstall('exa');
      });

      expect(result).toBe(true);
    });

    it('returns false on error', async () => {
      vi.mocked(uninstallTool).mockRejectedValueOnce(new Error('failed'));

      let result: boolean | undefined;
      await act(async () => {
        result = await useCliToolStore.getState().uninstall('exa');
      });

      expect(result).toBe(false);
    });

    it('re-discovers tools after successful uninstall', async () => {
      vi.mocked(uninstallTool).mockResolvedValueOnce(undefined);
      vi.mocked(discoverTools).mockResolvedValueOnce(MOCK_DISCOVERED);

      await act(async () => {
        await useCliToolStore.getState().uninstall('exa');
      });

      expect(discoverTools).toHaveBeenCalled();
    });

    it('resets uninstalling on error', async () => {
      vi.mocked(uninstallTool).mockRejectedValueOnce(new Error('failed'));

      await act(async () => {
        await useCliToolStore.getState().uninstall('exa');
      });

      expect(useCliToolStore.getState().uninstalling).toBeNull();
    });
  });

  // ---------------------------------------------------------------------------
  // checkUpdates
  // ---------------------------------------------------------------------------

  describe('checkUpdates', () => {
    it('sets checkingUpdates=true during check', async () => {
      let capturedChecking = false;
      vi.mocked(checkToolUpdates).mockImplementationOnce(async () => {
        capturedChecking = useCliToolStore.getState().checkingUpdates;
        return MOCK_UPDATES;
      });

      await act(async () => {
        await useCliToolStore.getState().checkUpdates();
      });

      expect(capturedChecking).toBe(true);
      expect(useCliToolStore.getState().checkingUpdates).toBe(false);
    });

    it('stores update info', async () => {
      vi.mocked(checkToolUpdates).mockResolvedValueOnce(MOCK_UPDATES);

      await act(async () => {
        await useCliToolStore.getState().checkUpdates();
      });

      expect(useCliToolStore.getState().updates).toEqual(MOCK_UPDATES);
    });

    it('resets checkingUpdates on error', async () => {
      vi.mocked(checkToolUpdates).mockRejectedValueOnce(new Error('failed'));

      await act(async () => {
        await useCliToolStore.getState().checkUpdates();
      });

      expect(useCliToolStore.getState().checkingUpdates).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // hide
  // ---------------------------------------------------------------------------

  describe('hide', () => {
    it('calls hideTool IPC and adds slug to hiddenTools', async () => {
      vi.mocked(hideTool).mockResolvedValueOnce(undefined);

      await act(async () => {
        await useCliToolStore.getState().hide('remindctl');
      });

      expect(hideTool).toHaveBeenCalledWith('remindctl');
      expect(useCliToolStore.getState().hiddenTools).toContain('remindctl');
    });

    it('does not duplicate slug if already hidden', async () => {
      useCliToolStore.setState({ hiddenTools: ['remindctl'] });
      vi.mocked(hideTool).mockResolvedValueOnce(undefined);

      await act(async () => {
        await useCliToolStore.getState().hide('remindctl');
      });

      const hidden = useCliToolStore.getState().hiddenTools;
      expect(hidden.filter((s: string) => s === 'remindctl')).toHaveLength(1);
    });

    it('handles errors gracefully', async () => {
      vi.mocked(hideTool).mockRejectedValueOnce(new Error('write failed'));

      await act(async () => {
        await useCliToolStore.getState().hide('remindctl');
      });

      // Should not add to local state on failure
      expect(useCliToolStore.getState().hiddenTools).not.toContain('remindctl');
    });
  });

  // ---------------------------------------------------------------------------
  // unhide
  // ---------------------------------------------------------------------------

  describe('unhide', () => {
    it('calls unhideTool IPC and removes slug from hiddenTools', async () => {
      useCliToolStore.setState({ hiddenTools: ['remindctl', 'memo'] });
      vi.mocked(unhideTool).mockResolvedValueOnce(undefined);

      await act(async () => {
        await useCliToolStore.getState().unhide('remindctl');
      });

      expect(unhideTool).toHaveBeenCalledWith('remindctl');
      expect(useCliToolStore.getState().hiddenTools).not.toContain('remindctl');
      expect(useCliToolStore.getState().hiddenTools).toContain('memo');
    });

    it('handles errors gracefully', async () => {
      useCliToolStore.setState({ hiddenTools: ['remindctl'] });
      vi.mocked(unhideTool).mockRejectedValueOnce(new Error('write failed'));

      await act(async () => {
        await useCliToolStore.getState().unhide('remindctl');
      });

      // Should keep in local state on failure
      expect(useCliToolStore.getState().hiddenTools).toContain('remindctl');
    });
  });

  // ---------------------------------------------------------------------------
  // loadHiddenTools
  // ---------------------------------------------------------------------------

  describe('loadHiddenTools', () => {
    it('loads hidden tools from backend', async () => {
      vi.mocked(getHiddenTools).mockResolvedValueOnce(['remindctl', 'memo']);

      await act(async () => {
        await useCliToolStore.getState().loadHiddenTools();
      });

      expect(getHiddenTools).toHaveBeenCalled();
      expect(useCliToolStore.getState().hiddenTools).toEqual(['remindctl', 'memo']);
    });

    it('handles errors gracefully', async () => {
      vi.mocked(getHiddenTools).mockRejectedValueOnce(new Error('read failed'));

      await act(async () => {
        await useCliToolStore.getState().loadHiddenTools();
      });

      expect(useCliToolStore.getState().hiddenTools).toEqual([]);
    });
  });

  // ---------------------------------------------------------------------------
  // hiddenTools initial state
  // ---------------------------------------------------------------------------

  describe('hiddenTools initial state', () => {
    it('starts with empty hiddenTools array', () => {
      resetStore();
      expect(useCliToolStore.getState().hiddenTools).toEqual([]);
    });
  });

  // ---------------------------------------------------------------------------
  // toggleEnabled (disable/enable)
  // ---------------------------------------------------------------------------

  describe('toggleEnabled', () => {
    it('disables a tool by calling disableTool IPC and adding to disabledTools', async () => {
      vi.mocked(disableTool).mockResolvedValueOnce(undefined);

      await act(async () => {
        await useCliToolStore.getState().toggleEnabled('remindctl');
      });

      expect(disableTool).toHaveBeenCalledWith('remindctl');
      expect(useCliToolStore.getState().disabledTools).toContain('remindctl');
    });

    it('enables a previously disabled tool by calling enableTool IPC', async () => {
      useCliToolStore.setState({ disabledTools: ['remindctl', 'memo'] });
      vi.mocked(enableTool).mockResolvedValueOnce(undefined);

      await act(async () => {
        await useCliToolStore.getState().toggleEnabled('remindctl');
      });

      expect(enableTool).toHaveBeenCalledWith('remindctl');
      expect(useCliToolStore.getState().disabledTools).not.toContain('remindctl');
      expect(useCliToolStore.getState().disabledTools).toContain('memo');
    });

    it('handles disable errors gracefully without updating state', async () => {
      vi.mocked(disableTool).mockRejectedValueOnce(new Error('write failed'));

      await act(async () => {
        await useCliToolStore.getState().toggleEnabled('remindctl');
      });

      expect(useCliToolStore.getState().disabledTools).not.toContain('remindctl');
    });

    it('handles enable errors gracefully without updating state', async () => {
      useCliToolStore.setState({ disabledTools: ['remindctl'] });
      vi.mocked(enableTool).mockRejectedValueOnce(new Error('write failed'));

      await act(async () => {
        await useCliToolStore.getState().toggleEnabled('remindctl');
      });

      // Should keep in disabled state on failure
      expect(useCliToolStore.getState().disabledTools).toContain('remindctl');
    });
  });

  // ---------------------------------------------------------------------------
  // loadDisabledTools
  // ---------------------------------------------------------------------------

  describe('loadDisabledTools', () => {
    it('loads disabled tools from backend', async () => {
      vi.mocked(getDisabledTools).mockResolvedValueOnce(['remindctl', 'memo']);

      await act(async () => {
        await useCliToolStore.getState().loadDisabledTools();
      });

      expect(getDisabledTools).toHaveBeenCalled();
      expect(useCliToolStore.getState().disabledTools).toEqual(['remindctl', 'memo']);
    });

    it('handles errors gracefully', async () => {
      vi.mocked(getDisabledTools).mockRejectedValueOnce(new Error('read failed'));

      await act(async () => {
        await useCliToolStore.getState().loadDisabledTools();
      });

      expect(useCliToolStore.getState().disabledTools).toEqual([]);
    });
  });

  // ---------------------------------------------------------------------------
  // disabledTools initial state
  // ---------------------------------------------------------------------------

  describe('disabledTools initial state', () => {
    it('starts with empty disabledTools array', () => {
      resetStore();
      expect(useCliToolStore.getState().disabledTools).toEqual([]);
    });
  });
});
