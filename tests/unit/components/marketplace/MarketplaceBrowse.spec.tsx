/**
 * MarketplaceBrowse Component Tests
 *
 * Tests the main marketplace view. The default (`installed`) tab now renders the
 * InstalledTab management view (list-style InstalledRow items enriched by
 * useInstalledTrust), NOT the old AgentPackCard grid. These tests cover loading
 * skeletons, error state, the honest empty state, the search no-results state,
 * the installed rows, and the honest "{N} plugins · {M} enabled" summary line.
 *
 * Uses the real Zustand store with mocked plugin-manager + IPC dependencies.
 *
 * @see src/components/marketplace/MarketplaceBrowse.tsx
 * @see src/components/marketplace/InstalledTab.tsx
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, act } from '@testing-library/react'

// =============================================================================
// Mock Setup
// =============================================================================

// plugin-manager: listPlugins drives the store; getPlugin is read per-row by
// useInstalledTrust to join on-disk trust/provenance (returns null → unverified).
vi.mock('@/lib/plugins/plugin-manager', () => ({
  listPlugins: vi.fn(),
  setPluginEnabled: vi.fn(),
  getPluginDetail: vi.fn(),
  getPlugin: vi.fn(),
}))

// IPC: useInstalledTrust calls updatePlugin (opt-in update probe) and
// verifyPluginIntegrity (lazy integrity check for verified rows). Neither fires
// on mount in these tests (no verified rows, no user-initiated probe).
vi.mock('@/lib/ipc/plugins', () => ({
  updatePlugin: vi.fn(),
  verifyPluginIntegrity: vi.fn(),
  togglePlugin: vi.fn(),
}))

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), debug: vi.fn(), info: vi.fn() },
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

// Mock the header sub-component (tested elsewhere) so the test focuses on the tab.
vi.mock('@/components/marketplace/MarketplaceHeader', () => ({
  MarketplaceHeader: () => <div data-testid="marketplace-header">Header</div>,
}))

import { listPlugins, getPlugin } from '@/lib/plugins/plugin-manager'
import { useMarketplaceStore } from '@/stores/marketplaceStore'
import { MarketplaceBrowse } from '@/components/marketplace/MarketplaceBrowse'
import type { PluginInfo } from '@/lib/plugins/types'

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
    enabled: true,
    author: 'Community',
    keywords: ['twitter'],
    connectorCount: 2,
    skillCount: 2,
    agentCount: 1,
  },
  {
    name: 'finance-tools',
    version: '2.0.1',
    description: 'Portfolio tracking and expense management',
    enabled: false,
    keywords: ['stocks'],
    connectorCount: 3,
    skillCount: 1,
    agentCount: 0,
  },
]

// =============================================================================
// Helpers
// =============================================================================

/**
 * For tests that need to inspect a specific static store state (loading, error, empty),
 * we override loadPlugins in the store to be a no-op. This prevents the useEffect
 * from mutating the store state when the component mounts.
 */
function freezeStoreState() {
  useMarketplaceStore.setState({
    loadPlugins: vi.fn(async () => {}),
  })
}

// =============================================================================
// Tests
// =============================================================================

describe('MarketplaceBrowse', () => {
  const originalLoadPlugins = useMarketplaceStore.getState().loadPlugins
  const originalFilteredPlugins = useMarketplaceStore.getState().filteredPlugins

  beforeEach(() => {
    vi.clearAllMocks()

    // Reset store to initial state — including restoring original loadPlugins and filteredPlugins
    useMarketplaceStore.setState({
      plugins: [],
      loading: false,
      error: null,
      activeTab: 'installed',
      searchQuery: '',
      selectedPluginName: null,
      selectedDetail: null,
      detailLoading: false,
      loadPlugins: originalLoadPlugins,
      filteredPlugins: originalFilteredPlugins,
    })

    // Default: API resolves immediately with plugins; registry join returns null
    // (no on-disk trust record → rows render as local/unverified).
    vi.mocked(listPlugins).mockResolvedValue(MOCK_PLUGINS)
    vi.mocked(getPlugin).mockResolvedValue(null)
  })

  // ---------------------------------------------------------------------------
  // Loading State
  // ---------------------------------------------------------------------------

  describe('Loading state', () => {
    it('shows loading skeletons when loading=true', async () => {
      freezeStoreState()
      useMarketplaceStore.setState({ loading: true })

      await act(async () => {
        render(<MarketplaceBrowse />)
      })

      // Row-shaped skeletons render with animate-pulse
      const skeletons = document.querySelectorAll('.animate-pulse')
      expect(skeletons.length).toBeGreaterThanOrEqual(3)
    }, 15000)

    it('hides installed rows when loading', async () => {
      freezeStoreState()
      useMarketplaceStore.setState({ loading: true })

      await act(async () => {
        render(<MarketplaceBrowse />)
      })

      expect(screen.queryByText('productivity')).not.toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // Error State
  // ---------------------------------------------------------------------------

  describe('Error state', () => {
    it('shows error message when error is set', async () => {
      freezeStoreState()
      useMarketplaceStore.setState({ error: 'Failed to load agent packs' })

      await act(async () => {
        render(<MarketplaceBrowse />)
      })

      expect(screen.getByText('Failed to load agent packs')).toBeInTheDocument()
    })

    it('shows retry button on error', async () => {
      freezeStoreState()
      useMarketplaceStore.setState({ error: 'Something went wrong' })

      await act(async () => {
        render(<MarketplaceBrowse />)
      })

      expect(screen.getByText('Retry')).toBeInTheDocument()
    })

    it('does not show error state when loading', async () => {
      freezeStoreState()
      useMarketplaceStore.setState({ loading: true, error: 'Some error' })

      await act(async () => {
        render(<MarketplaceBrowse />)
      })

      expect(screen.queryByText('Some error')).not.toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // Empty State (no plugins installed — honest)
  // ---------------------------------------------------------------------------

  describe('Empty state', () => {
    it('shows the honest empty state when no plugins and not loading', async () => {
      // Make loadPlugins resolve with empty array
      vi.mocked(listPlugins).mockResolvedValue([])

      await act(async () => {
        render(<MarketplaceBrowse />)
      })

      // After loadPlugins resolves with [], the honest empty state shows.
      await waitFor(() => {
        expect(screen.getByTestId('no-packs-installed')).toBeInTheDocument()
      })
      expect(screen.getByText('No plugins installed yet')).toBeInTheDocument()
    })

    it('does not show empty state when loading', async () => {
      freezeStoreState()
      useMarketplaceStore.setState({ plugins: [], loading: true })

      await act(async () => {
        render(<MarketplaceBrowse />)
      })

      expect(screen.queryByTestId('no-packs-installed')).not.toBeInTheDocument()
    })

    it('does not show empty state when error is present', async () => {
      freezeStoreState()
      useMarketplaceStore.setState({ plugins: [], error: 'Something failed' })

      await act(async () => {
        render(<MarketplaceBrowse />)
      })

      expect(screen.queryByTestId('no-packs-installed')).not.toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // Search No-Results
  // ---------------------------------------------------------------------------

  describe('Search no-results', () => {
    it('shows search no-results state when query matches nothing', async () => {
      freezeStoreState()
      useMarketplaceStore.setState({
        plugins: [],
        loading: false,
        error: null,
        activeTab: 'installed',
        searchQuery: 'nonexistent',
        filteredPlugins: () => [],
      })

      await act(async () => {
        render(<MarketplaceBrowse />)
      })

      expect(screen.getByTestId('search-no-results')).toBeInTheDocument()
      expect(screen.getByText(/No plugins match/)).toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // Browse Tab
  // ---------------------------------------------------------------------------

  describe('Browse tab', () => {
    it('renders the honest empty state with the BYO GitHub install path', async () => {
      useMarketplaceStore.setState({
        plugins: [],
        loading: false,
        error: null,
        activeTab: 'browse',
        searchQuery: '',
        browseLoading: false,
        browseItems: [],
        browseError: null,
        activeCategory: 'all',
        featuredItems: [],
        filteredPlugins: () => [],
      })

      await act(async () => {
        render(<MarketplaceBrowse />)
      })

      // The empty BROWSE_CATALOG loads → honest empty state, never fabricated
      // non-installable lanes (registry candidates / hosted providers were
      // removed 2026-07-12).
      await waitFor(() => {
        expect(screen.getByTestId('browse-empty-state')).toBeInTheDocument()
      })

      expect(screen.getByTestId('github-install-input')).toBeInTheDocument()
      expect(screen.getByText('No curated plugins yet')).toBeInTheDocument()
      expect(screen.queryByText('Registry candidates')).not.toBeInTheDocument()
      expect(screen.queryByText('Hosted providers')).not.toBeInTheDocument()
      expect(screen.queryByText('Needs Probe')).not.toBeInTheDocument()
      expect(screen.queryByText('Hosted Import')).not.toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // Installed rows
  // ---------------------------------------------------------------------------

  describe('Installed rows', () => {
    it('renders one row per installed plugin after they are loaded', async () => {
      await act(async () => {
        render(<MarketplaceBrowse />)
      })

      // useEffect calls loadPlugins() which sets plugins from the API; each
      // plugin renders as an InstalledRow showing its name.
      await waitFor(() => {
        expect(screen.getByText('productivity')).toBeInTheDocument()
      })

      expect(screen.getByText('social-media')).toBeInTheDocument()
      expect(screen.getByText('finance-tools')).toBeInTheDocument()

      // One enable/disable switch per installed plugin.
      expect(screen.getAllByRole('switch')).toHaveLength(MOCK_PLUGINS.length)
    })

    it('renders the honest summary line with real counts (3 plugins, 2 enabled)', async () => {
      await act(async () => {
        render(<MarketplaceBrowse />)
      })

      await waitFor(() => {
        expect(screen.getByText('productivity')).toBeInTheDocument()
      })

      // 3 plugins, 2 enabled (productivity + social-media). No fabricated stats.
      expect(screen.getByText(/3 plugins/)).toBeInTheDocument()
      expect(screen.getByText(/2 enabled/)).toBeInTheDocument()
    })

    it('uses singular "plugin" for a single installed plugin', async () => {
      vi.mocked(listPlugins).mockResolvedValue([MOCK_PLUGINS[0]])

      await act(async () => {
        render(<MarketplaceBrowse />)
      })

      await waitFor(() => {
        expect(screen.getByText('productivity')).toBeInTheDocument()
      })

      expect(screen.getByText(/1 plugin(?!s)/)).toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // useEffect loadPlugins
  // ---------------------------------------------------------------------------

  describe('loadPlugins on mount', () => {
    it('calls loadPlugins on mount via useEffect', async () => {
      await act(async () => {
        render(<MarketplaceBrowse />)
      })

      await waitFor(() => {
        expect(listPlugins).toHaveBeenCalledOnce()
      })
    })
  })

  // ---------------------------------------------------------------------------
  // Header
  // ---------------------------------------------------------------------------

  describe('Header', () => {
    it('renders MarketplaceHeader', async () => {
      freezeStoreState()

      await act(async () => {
        render(<MarketplaceBrowse />)
      })

      expect(screen.getByTestId('marketplace-header')).toBeInTheDocument()
    })
  })
})
