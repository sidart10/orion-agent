/**
 * Marketplace Store Tests
 *
 * Tests the Zustand store for agent marketplace state management.
 * Covers: loadPlugins, togglePlugin (optimistic + revert), selectPlugin,
 * tab/search state, and the filteredPlugins computed selector.
 *
 * @see src/stores/marketplaceStore.ts
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Mock Setup (MUST be before imports that use them)
// =============================================================================

vi.mock('@/lib/plugins/plugin-manager', () => ({
  listPlugins: vi.fn(),
  setPluginEnabled: vi.fn(),
  getPluginDetail: vi.fn(),
}));

vi.mock('@/lib/ipc/plugins', () => ({
  listMarketplacePlugins: vi.fn(),
}));

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), debug: vi.fn(), info: vi.fn() },
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { listPlugins, setPluginEnabled, getPluginDetail } from '@/lib/plugins/plugin-manager';
import { listMarketplacePlugins, type MarketplacePluginListing } from '@/lib/ipc/plugins';
import { toast } from 'sonner';
import { useMarketplaceStore } from '@/stores/marketplaceStore';
import type { PluginInfo, AgentPackDetail } from '@/lib/plugins/types';

// =============================================================================
// Test Data
// =============================================================================

const MOCK_PLUGINS: PluginInfo[] = [
  {
    name: 'productivity',
    version: '1.0.0',
    description: 'Email triage and calendar management',
    enabled: true,
    author: 'Orion Team',
    keywords: ['email', 'calendar'],
    connectorCount: 4,
    skillCount: 3,
    agentCount: 2,
  },
  {
    name: 'social-media',
    version: '0.9.0',
    description: 'Social media scheduling and analytics',
    enabled: false,
    author: 'Community',
    keywords: ['twitter', 'linkedin', 'scheduling'],
    connectorCount: 2,
    skillCount: 2,
    agentCount: 1,
  },
  {
    name: 'finance-tools',
    version: '2.0.1',
    description: 'Portfolio tracking and expense management',
    enabled: true,
    keywords: ['stocks', 'budget'],
    connectorCount: 3,
    skillCount: 1,
    agentCount: 0,
  },
];

const MOCK_DETAIL: AgentPackDetail = {
  name: 'productivity',
  version: '1.0.0',
  description: 'Email triage and calendar management',
  author: 'Orion Team',
  keywords: ['email', 'calendar'],
  homepage: 'https://orion.dev/packs/productivity',
  installPath: '/Users/test/Orion/.orion/plugins/productivity',
  source: { type: 'local', path: '/Users/test/plugins/productivity' },
  scope: 'user',
  enabled: true,
  installedAt: '2026-01-15T00:00:00Z',
  updatedAt: '2026-02-19T00:00:00Z',
  connectors: [
    {
      category: 'Email',
      placeholder: '~~email',
      included: 'gmail',
      includedType: 'mcp-http',
    },
  ],
  skills: [
    { name: 'inbox-process', hasSkillMd: true },
    { name: 'calendar-sync', hasSkillMd: true },
  ],
  agents: [{ name: 'inbox-agent' }, { name: 'calendar-agent' }],
};

// =============================================================================
// Tests
// =============================================================================

describe('useMarketplaceStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    // Reset store to initial state
    useMarketplaceStore.setState({
      plugins: [],
      loading: false,
      error: null,
      activeTab: 'installed',
      searchQuery: '',
      selectedPluginName: null,
      selectedDetail: null,
      detailSection: 'overview',
      detailLoading: false,
      browseItems: [],
      browseLoading: false,
      browseError: null,
      featuredItems: [],
    });

    // Default mock implementations
    vi.mocked(listPlugins).mockResolvedValue(MOCK_PLUGINS);
    vi.mocked(setPluginEnabled).mockResolvedValue(undefined);
    vi.mocked(getPluginDetail).mockResolvedValue(MOCK_DETAIL);
    vi.mocked(listMarketplacePlugins).mockResolvedValue({ plugins: [] });
  });

  // ---------------------------------------------------------------------------
  // loadPlugins
  // ---------------------------------------------------------------------------

  describe('loadPlugins', () => {
    it('sets loading=true while fetching and loading=false after', async () => {
      const { loadPlugins } = useMarketplaceStore.getState();

      // Intercept to check intermediate state
      let loadingDuringFetch = false;
      vi.mocked(listPlugins).mockImplementation(async () => {
        loadingDuringFetch = useMarketplaceStore.getState().loading;
        return MOCK_PLUGINS;
      });

      await loadPlugins();

      expect(loadingDuringFetch).toBe(true);
      expect(useMarketplaceStore.getState().loading).toBe(false);
    });

    it('sets plugins array on success', async () => {
      await useMarketplaceStore.getState().loadPlugins();

      const { plugins } = useMarketplaceStore.getState();
      expect(plugins).toHaveLength(3);
      expect(plugins[0].name).toBe('productivity');
      expect(plugins[2].name).toBe('finance-tools');
    });

    it('clears previous error on new load', async () => {
      useMarketplaceStore.setState({ error: 'old error' });

      await useMarketplaceStore.getState().loadPlugins();

      expect(useMarketplaceStore.getState().error).toBeNull();
    });

    it('handles error gracefully', async () => {
      vi.mocked(listPlugins).mockRejectedValue(new Error('Network failure'));

      await useMarketplaceStore.getState().loadPlugins();

      const state = useMarketplaceStore.getState();
      expect(state.error).toBe('Failed to load agent packs');
      expect(state.loading).toBe(false);
      expect(state.plugins).toEqual([]);
    });
  });

  // ---------------------------------------------------------------------------
  // togglePlugin
  // ---------------------------------------------------------------------------

  describe('togglePlugin', () => {
    beforeEach(() => {
      // Seed plugins into store
      useMarketplaceStore.setState({ plugins: [...MOCK_PLUGINS] });
    });

    it('does optimistic update immediately', async () => {
      // Use a deferred promise so we can check state before API resolves
      let resolveApi!: () => void;
      vi.mocked(setPluginEnabled).mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            resolveApi = resolve;
          }),
      );

      const promise = useMarketplaceStore.getState().togglePlugin('productivity', false);

      // Check optimistic state BEFORE API resolves
      const plugin = useMarketplaceStore.getState().plugins.find((p) => p.name === 'productivity');
      expect(plugin?.enabled).toBe(false);

      resolveApi();
      await promise;
    });

    it('shows success toast after API call succeeds', async () => {
      await useMarketplaceStore.getState().togglePlugin('productivity', false);
      expect(toast.success).toHaveBeenCalledWith('Agent pack disabled');

      await useMarketplaceStore.getState().togglePlugin('social-media', true);
      expect(toast.success).toHaveBeenCalledWith('Agent pack enabled');
    });

    it('reverts on error and shows error toast', async () => {
      vi.mocked(setPluginEnabled).mockRejectedValue(new Error('API error'));

      await useMarketplaceStore.getState().togglePlugin('productivity', false);

      // Should revert to original enabled=true
      const plugin = useMarketplaceStore.getState().plugins.find((p) => p.name === 'productivity');
      expect(plugin?.enabled).toBe(true);
      expect(toast.error).toHaveBeenCalledWith('Failed to update agent pack');
    });

    it('patches selectedDetail optimistically when it matches the toggled plugin (C1)', async () => {
      useMarketplaceStore.setState({ selectedDetail: { ...MOCK_DETAIL, enabled: true } });

      let resolveApi!: () => void;
      vi.mocked(setPluginEnabled).mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            resolveApi = resolve;
          }),
      );

      const promise = useMarketplaceStore.getState().togglePlugin('productivity', false);

      // selectedDetail must be patched before API resolves
      expect(useMarketplaceStore.getState().selectedDetail?.enabled).toBe(false);

      resolveApi();
      await promise;
    });

    it('reverts selectedDetail when toggle API call fails (C1)', async () => {
      useMarketplaceStore.setState({ selectedDetail: { ...MOCK_DETAIL, enabled: true } });
      vi.mocked(setPluginEnabled).mockRejectedValue(new Error('API error'));

      await useMarketplaceStore.getState().togglePlugin('productivity', false);

      expect(useMarketplaceStore.getState().selectedDetail?.enabled).toBe(true);
    });

    it('does not patch selectedDetail when it does not match', async () => {
      useMarketplaceStore.setState({
        selectedDetail: { ...MOCK_DETAIL, name: 'other-pack', enabled: true },
      });

      await useMarketplaceStore.getState().togglePlugin('productivity', false);

      // selectedDetail should be unchanged (different pack)
      expect(useMarketplaceStore.getState().selectedDetail?.enabled).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------
  // selectPlugin
  // ---------------------------------------------------------------------------

  describe('selectPlugin', () => {
    it('loads detail via getPluginDetail and sets state', async () => {
      await useMarketplaceStore.getState().selectPlugin('productivity');

      const state = useMarketplaceStore.getState();
      expect(state.selectedPluginName).toBe('productivity');
      expect(state.selectedDetail).toEqual(MOCK_DETAIL);
      expect(state.detailLoading).toBe(false);
      expect(getPluginDetail).toHaveBeenCalledWith('productivity');
    });

    it('sets detailLoading=true during fetch', async () => {
      let loadingDuringFetch = false;
      vi.mocked(getPluginDetail).mockImplementation(async () => {
        loadingDuringFetch = useMarketplaceStore.getState().detailLoading;
        return MOCK_DETAIL;
      });

      await useMarketplaceStore.getState().selectPlugin('productivity');

      expect(loadingDuringFetch).toBe(true);
    });

    it('resets detailSection to overview when selecting new plugin', async () => {
      useMarketplaceStore.setState({ detailSection: 'capabilities' });

      await useMarketplaceStore.getState().selectPlugin('productivity');

      expect(useMarketplaceStore.getState().detailSection).toBe('overview');
    });

    it('clears selection when name is null', async () => {
      // First select a plugin
      useMarketplaceStore.setState({
        selectedPluginName: 'productivity',
        selectedDetail: MOCK_DETAIL,
        detailSection: 'capabilities',
      });

      await useMarketplaceStore.getState().selectPlugin(null);

      const state = useMarketplaceStore.getState();
      expect(state.selectedPluginName).toBeNull();
      expect(state.selectedDetail).toBeNull();
      expect(state.detailSection).toBe('overview');
      // Should NOT call getPluginDetail for null
      expect(getPluginDetail).not.toHaveBeenCalled();
    });

    it('handles detail load error', async () => {
      vi.mocked(getPluginDetail).mockRejectedValue(new Error('Not found'));

      await useMarketplaceStore.getState().selectPlugin('missing-pack');

      const state = useMarketplaceStore.getState();
      expect(state.detailLoading).toBe(false);
      expect(state.detailError).toBe('Failed to load agent pack details');
    });
  });

  // ---------------------------------------------------------------------------
  // Tab & Search
  // ---------------------------------------------------------------------------

  describe('setActiveTab', () => {
    it('updates the active tab', () => {
      useMarketplaceStore.getState().setActiveTab('browse');
      expect(useMarketplaceStore.getState().activeTab).toBe('browse');

      useMarketplaceStore.getState().setActiveTab('installed');
      expect(useMarketplaceStore.getState().activeTab).toBe('installed');
    });
  });

  describe('setSearchQuery', () => {
    it('updates the search query', () => {
      useMarketplaceStore.getState().setSearchQuery('email');
      expect(useMarketplaceStore.getState().searchQuery).toBe('email');
    });
  });

  describe('setDetailSection', () => {
    it('updates the detail section', () => {
      // DetailSection union is now 'overview' | 'capabilities' | 'changelog'.
      useMarketplaceStore.getState().setDetailSection('capabilities');
      expect(useMarketplaceStore.getState().detailSection).toBe('capabilities');
    });

    it('clears viewer state when navigating to a different section', () => {
      useMarketplaceStore.setState({
        expandedItem: { kind: 'skill', name: 'inbox-process' },
        viewerContent: '# Inbox process',
        viewerFilePath: '/path/to/inbox-process.md',
        viewerLoading: true,
        viewerMode: 'source',
      });

      useMarketplaceStore.getState().setDetailSection('changelog');

      const state = useMarketplaceStore.getState();
      expect(state.detailSection).toBe('changelog');
      expect(state.expandedItem).toBeNull();
      expect(state.viewerContent).toBeNull();
      expect(state.viewerFilePath).toBeNull();
      expect(state.viewerLoading).toBe(false);
      expect(state.viewerMode).toBe('rendered');
    });
  });

  // ---------------------------------------------------------------------------
  // filteredPlugins (computed selector)
  // ---------------------------------------------------------------------------

  describe('filteredPlugins', () => {
    beforeEach(() => {
      useMarketplaceStore.setState({ plugins: [...MOCK_PLUGINS] });
    });

    it('returns all plugins when search query is empty', () => {
      const result = useMarketplaceStore.getState().filteredPlugins();
      expect(result).toHaveLength(3);
    });

    it('returns all plugins when search query is only whitespace', () => {
      useMarketplaceStore.setState({ searchQuery: '   ' });
      const result = useMarketplaceStore.getState().filteredPlugins();
      expect(result).toHaveLength(3);
    });

    it('filters by plugin name (case-insensitive)', () => {
      useMarketplaceStore.setState({ searchQuery: 'PRODUCTIVITY' });
      const result = useMarketplaceStore.getState().filteredPlugins();
      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('productivity');
    });

    it('filters by description text', () => {
      useMarketplaceStore.setState({ searchQuery: 'portfolio' });
      const result = useMarketplaceStore.getState().filteredPlugins();
      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('finance-tools');
    });

    it('filters by keywords', () => {
      useMarketplaceStore.setState({ searchQuery: 'twitter' });
      const result = useMarketplaceStore.getState().filteredPlugins();
      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('social-media');
    });

    it('returns empty array when no plugins match', () => {
      useMarketplaceStore.setState({ searchQuery: 'nonexistent-pack' });
      const result = useMarketplaceStore.getState().filteredPlugins();
      expect(result).toHaveLength(0);
    });

    it('matches partial name substring', () => {
      useMarketplaceStore.setState({ searchQuery: 'social' });
      const result = useMarketplaceStore.getState().filteredPlugins();
      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('social-media');
    });
  });

  // ---------------------------------------------------------------------------
  // loadBrowseItems (curated marketplace lane)
  // ---------------------------------------------------------------------------

  describe('loadBrowseItems', () => {
    const CURATED_LISTINGS: MarketplacePluginListing[] = [
      {
        name: 'productivity',
        dirName: 'productivity-pack',
        description: 'Email triage and calendar management',
        version: '1.0.0',
        author: 'Orion Team',
        keywords: ['email'],
        agentCount: 2,
        skillCount: 3,
        commandCount: 0,
      },
      {
        name: 'brand-new-pack',
        dirName: 'brand-new-pack',
        description: 'Not installed yet',
        version: '0.1.0',
      },
    ];

    it('merges curated marketplace listings into browse items', async () => {
      vi.mocked(listMarketplacePlugins).mockResolvedValue({ plugins: CURATED_LISTINGS });

      await useMarketplaceStore.getState().loadBrowseItems();

      const state = useMarketplaceStore.getState();
      expect(state.browseLoading).toBe(false);
      expect(state.browseError).toBeNull();
      expect(state.browseItems).toHaveLength(2);

      const item = state.browseItems.find((i) => i.id === 'brand-new-pack');
      expect(item).toBeDefined();
      expect(item!.marketplace).toBe('orion-official');
      expect(item!.dirName).toBe('brand-new-pack');
      expect(item!.sourceKind).toBe('curated-marketplace');
      expect(item!.installState).toBe('installable');
      expect(item!.pricing.variant).toBe('free');
      // Curated items are featured
      expect(state.featuredItems.map((i) => i.id)).toContain('brand-new-pack');
    });

    it('cross-references isInstalled by manifest name (id), not dirName', async () => {
      vi.mocked(listMarketplacePlugins).mockResolvedValue({ plugins: CURATED_LISTINGS });

      await useMarketplaceStore.getState().loadBrowseItems();

      const items = useMarketplaceStore.getState().browseItems;
      // 'productivity' is in MOCK_PLUGINS (installed) — matched by name despite dirName differing
      expect(items.find((i) => i.id === 'productivity')?.isInstalled).toBe(true);
      expect(items.find((i) => i.id === 'brand-new-pack')?.isInstalled).toBe(false);
    });

    it('soft-degrades to an empty curated lane on syncError with zero listings', async () => {
      vi.mocked(listMarketplacePlugins).mockResolvedValue({ plugins: [], syncError: 'offline' });

      await useMarketplaceStore.getState().loadBrowseItems();

      const state = useMarketplaceStore.getState();
      expect(state.browseError).toBeNull();
      expect(state.browseItems).toEqual([]);
      expect(state.browseLoading).toBe(false);
    });

    it('soft-degrades when the marketplace IPC call rejects', async () => {
      vi.mocked(listMarketplacePlugins).mockRejectedValue(new Error('sidecar down'));

      await useMarketplaceStore.getState().loadBrowseItems();

      const state = useMarketplaceStore.getState();
      expect(state.browseError).toBeNull();
      expect(state.browseItems).toEqual([]);
      expect(state.browseLoading).toBe(false);
    });

    it('serves a stale listing alongside a syncError (degraded but populated)', async () => {
      vi.mocked(listMarketplacePlugins).mockResolvedValue({
        plugins: CURATED_LISTINGS,
        syncError: 'fatal: could not resolve host',
      });

      await useMarketplaceStore.getState().loadBrowseItems();

      const state = useMarketplaceStore.getState();
      expect(state.browseError).toBeNull();
      expect(state.browseItems).toHaveLength(2);
    });
  });
});
