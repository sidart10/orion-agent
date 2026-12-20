import { create } from 'zustand';
import {
  listPlugins,
  setPluginEnabled,
  getPluginDetail,
  readPluginFileContent,
} from '@/lib/plugins/plugin-manager';
import { listMarketplacePlugins } from '@/lib/ipc/plugins';
import { curatedListingToMarketplaceItem } from '@/lib/plugins/marketplace-mapper';
import type {
  PluginInfo,
  AgentPackDetail,
  MarketplaceItem,
  BrowseCategory,
  BrowseSortBy,
} from '@/lib/plugins/types';
import { logger } from '@/lib/logger';
import { toast } from 'sonner';

export type MarketplaceTab = 'installed' | 'browse';
export type DetailSection = 'overview' | 'capabilities' | 'changelog';

export interface MarketplaceStore {
  // State
  plugins: PluginInfo[];
  loading: boolean;
  error: string | null;

  // Navigation state
  activeTab: MarketplaceTab;
  searchQuery: string;
  selectedPluginName: string | null;
  selectedDetail: AgentPackDetail | null;
  detailSection: DetailSection;
  detailLoading: boolean;
  detailError: string | null;

  // Content viewer state
  viewerContent: string | null;
  viewerFilePath: string | null;
  viewerLoading: boolean;
  viewerMode: 'rendered' | 'source';
  expandedItem: { kind: 'skill' | 'agent'; name: string } | null;

  // Actions
  loadPlugins: () => Promise<void>;
  togglePlugin: (name: string, enabled: boolean) => Promise<void>;
  setActiveTab: (tab: MarketplaceTab) => void;
  setSearchQuery: (query: string) => void;
  selectPlugin: (name: string | null) => Promise<void>;
  setDetailSection: (section: DetailSection) => void;

  // Content viewer actions
  loadFileContent: (kind: 'skill' | 'agent', name: string) => Promise<void>;
  setViewerMode: (mode: 'rendered' | 'source') => void;
  closeViewer: () => void;

  // Computed (selectors)
  filteredPlugins: () => PluginInfo[];

  // Browse state
  browseItems: MarketplaceItem[];
  browseLoading: boolean;
  browseError: string | null;
  activeCategory: BrowseCategory;
  sortBy: BrowseSortBy;
  featuredItems: MarketplaceItem[];
  selectedBrowseItem: MarketplaceItem | null;

  // Browse actions
  loadBrowseItems: () => Promise<void>;
  setActiveCategory: (category: BrowseCategory) => void;
  setSortBy: (sort: BrowseSortBy) => void;
  selectBrowseItem: (item: MarketplaceItem | null) => void;
  filteredBrowseItems: () => { plugins: MarketplaceItem[]; skills: MarketplaceItem[] };

  /** Reset to initial state (Phase 9: sign-out data isolation) */
  reset: () => void;
}

const initialMarketplaceState = {
  plugins: [] as PluginInfo[],
  loading: false,
  error: null as string | null,
  activeTab: 'installed' as MarketplaceTab,
  searchQuery: '',
  selectedPluginName: null as string | null,
  selectedDetail: null as AgentPackDetail | null,
  detailSection: 'overview' as DetailSection,
  detailLoading: false,
  detailError: null as string | null,
  viewerContent: null as string | null,
  viewerFilePath: null as string | null,
  viewerLoading: false,
  viewerMode: 'rendered' as 'rendered' | 'source',
  expandedItem: null as { kind: 'skill' | 'agent'; name: string } | null,
  browseItems: [] as MarketplaceItem[],
  browseLoading: false,
  browseError: null as string | null,
  activeCategory: 'all' as BrowseCategory,
  sortBy: 'featured' as BrowseSortBy,
  featuredItems: [] as MarketplaceItem[],
  selectedBrowseItem: null as MarketplaceItem | null,
};

export const useMarketplaceStore = create<MarketplaceStore>((set, get) => ({
  ...initialMarketplaceState,

  loadPlugins: async () => {
    set({ loading: true, error: null });
    try {
      const plugins = await listPlugins();
      set({ plugins, loading: false });
    } catch (err) {
      logger.error('Failed to load plugins:', err);
      set({ error: 'Failed to load agent packs', loading: false });
    }
  },

  togglePlugin: async (name, enabled) => {
    // Optimistic update
    const prev = get().plugins;
    const prevDetail = get().selectedDetail;

    set({
      plugins: prev.map((p) => (p.name === name ? { ...p, enabled } : p)),
    });

    // Optimistic update for detail page (C1 fix)
    if (prevDetail && prevDetail.name === name) {
      set({ selectedDetail: { ...prevDetail, enabled } });
    }

    try {
      await setPluginEnabled(name, enabled);
      toast.success(enabled ? 'Agent pack enabled' : 'Agent pack disabled');
    } catch (err) {
      // Revert both
      set({ plugins: prev, selectedDetail: prevDetail });
      toast.error('Failed to update agent pack');
      logger.error('Toggle plugin failed:', err);
    }
  },

  setActiveTab: (tab) => set({ activeTab: tab }),
  setSearchQuery: (query) => set({ searchQuery: query }),

  selectPlugin: async (name) => {
    if (!name) {
      set({
        selectedPluginName: null,
        selectedDetail: null,
        detailSection: 'overview',
        detailError: null,
      });
      return;
    }

    set({
      selectedPluginName: name,
      detailLoading: true,
      detailSection: 'overview',
      detailError: null,
      error: null,
    });
    try {
      const detail = await getPluginDetail(name);
      if (!detail) {
        set({ detailLoading: false, detailError: `Agent pack "${name}" not found` });
        return;
      }
      set({ selectedDetail: detail, detailLoading: false });
    } catch (err) {
      logger.error('Failed to load plugin detail:', err);
      set({ detailLoading: false, detailError: 'Failed to load agent pack details' });
    }
  },

  setDetailSection: (section) =>
    set({
      detailSection: section,
      expandedItem: null,
      viewerContent: null,
      viewerFilePath: null,
      viewerLoading: false,
      viewerMode: 'rendered',
    }),

  loadFileContent: async (kind, name) => {
    const detail = get().selectedDetail;
    if (!detail) return;

    const current = get().expandedItem;
    // Toggle off if same item clicked
    if (current && current.kind === kind && current.name === name) {
      set({ expandedItem: null, viewerContent: null, viewerFilePath: null });
      return;
    }

    set({ expandedItem: { kind, name }, viewerLoading: true, viewerMode: 'rendered' });

    try {
      const result = await readPluginFileContent(detail.installPath, kind, name);
      // Staleness guard: user may have clicked elsewhere during async read
      const cur = get().expandedItem;
      if (!cur || cur.kind !== kind || cur.name !== name) return;
      set({
        viewerContent: result?.content ?? null,
        viewerFilePath: result?.filePath ?? null,
        viewerLoading: false,
      });
    } catch {
      set({ viewerContent: null, viewerFilePath: null, viewerLoading: false });
    }
  },

  setViewerMode: (mode) => set({ viewerMode: mode }),

  closeViewer: () =>
    set({
      expandedItem: null,
      viewerContent: null,
      viewerFilePath: null,
      viewerMode: 'rendered',
    }),

  filteredPlugins: () => {
    const { plugins, searchQuery, activeTab } = get();
    let filtered = plugins;

    // Tab filter
    if (activeTab === 'browse') {
      // Browse tab -- will show remote/available packs in future
      return [];
    }

    // Search filter
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      filtered = filtered.filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.description.toLowerCase().includes(q) ||
          (p.keywords ?? []).some((k) => k.toLowerCase().includes(q)),
      );
    }

    return filtered;
  },

  // Browse actions
  loadBrowseItems: async () => {
    set({ browseLoading: true, browseError: null });
    try {
      // Ensure installed plugins are loaded first for cross-reference
      if (get().plugins.length === 0 && !get().loading) {
        await get().loadPlugins();
      }

      const { BROWSE_CATALOG } = await import('@/lib/plugins/browse-catalog');

      // Curated lane: list the synced orion-official marketplace. Soft-degrade —
      // an IPC failure or sync error leaves the curated lane empty without an
      // error banner (the static catalog + BYO GitHub path still render).
      let curated: MarketplaceItem[] = [];
      try {
        const result = await listMarketplacePlugins();
        if (result.syncError) {
          logger.warn('Marketplace sync degraded:', result.syncError);
        }
        curated = result.plugins.map(curatedListingToMarketplaceItem);
      } catch (err) {
        logger.warn('Marketplace listing unavailable:', err);
      }

      // Cross-reference with installed plugins
      const installed = get().plugins;
      const installedNames = new Set(installed.map((p) => p.name));

      // Merge curated first; a static catalog entry with the same id is superseded.
      const curatedIds = new Set(curated.map((i) => i.id));
      const staticItems = BROWSE_CATALOG.filter(
        (item) => !(item.kind === 'plugin' && curatedIds.has(item.id)),
      );

      const items = [...curated, ...staticItems].map((item) => ({
        ...item,
        isInstalled: item.kind === 'plugin' ? installedNames.has(item.id) : item.isInstalled, // Skills use static value for now
      }));

      const featured = items.filter((i) => i.isFeatured);

      set({
        browseItems: items,
        featuredItems: featured,
        browseLoading: false,
      });
    } catch (err) {
      set({
        browseError: err instanceof Error ? err.message : 'Failed to load browse items',
        browseLoading: false,
      });
    }
  },

  setActiveCategory: (category) => set({ activeCategory: category }),
  setSortBy: (sort) => set({ sortBy: sort }),
  selectBrowseItem: (item) => {
    // Tiger #1: Route installed plugins to existing detail page flow
    if (item?.isInstalled && item.kind === 'plugin') {
      set({ selectedBrowseItem: null });
      get().selectPlugin(item.id);
    } else {
      set({ selectedBrowseItem: item });
    }
  },

  filteredBrowseItems: () => {
    const { browseItems, activeCategory, sortBy, searchQuery } = get();

    let filtered = browseItems;

    // Category filter
    if (activeCategory !== 'all') {
      filtered = filtered.filter((item) => item.categories.includes(activeCategory));
    }

    // Search filter (if search query exists)
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      filtered = filtered.filter(
        (item) =>
          item.name.toLowerCase().includes(q) ||
          item.description.toLowerCase().includes(q) ||
          item.keywords.some((k) => k.toLowerCase().includes(q)) ||
          item.creator.name.toLowerCase().includes(q),
      );
    }

    // Sort
    if (sortBy === 'featured') {
      filtered = [...filtered].sort((a, b) => (b.isFeatured ? 1 : 0) - (a.isFeatured ? 1 : 0));
    } else if (sortBy === 'newest') {
      filtered = [...filtered].sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    } else if (sortBy === 'most-installed') {
      filtered = [...filtered].sort((a, b) => b.installCount - a.installCount);
    }

    // Split by kind
    return {
      plugins: filtered.filter((i) => i.kind === 'plugin'),
      skills: filtered.filter((i) => i.kind === 'skill'),
    };
  },

  // Phase 9: Reset to initial state on sign-out
  reset: () => set(initialMarketplaceState),
}));
