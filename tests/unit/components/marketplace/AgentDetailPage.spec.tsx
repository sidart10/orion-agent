/**
 * AgentDetailPage Component Tests
 *
 * Tests the detail page shown when a plugin is selected (trust-first redesign).
 * - AgentDetailSidebar renders back link, pack name, section nav
 * - Section nav is now Overview / Capabilities / Changelog (the per-tab
 *   Commands/Connectors/Skills/Agents sections were folded into Capabilities,
 *   and Commands was purged entirely)
 * - Main content switches between Overview, Capabilities, Changelog
 *
 * @see src/components/marketplace/AgentDetailPage.tsx
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

// =============================================================================
// Mock Setup
// =============================================================================

vi.mock('@/lib/plugins/plugin-manager', () => ({
  listPlugins: vi.fn(),
  setPluginEnabled: vi.fn(),
  getPluginDetail: vi.fn(),
}))

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), debug: vi.fn(), info: vi.fn() },
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

// Mock child section components to isolate AgentDetailPage logic. The detail
// page now renders exactly three sections; each is tested separately.
vi.mock('@/components/marketplace/sections/OverviewSection', () => ({
  OverviewSection: () => <div data-testid="section-overview">Overview Content</div>,
}))

vi.mock('@/components/marketplace/sections/CapabilitiesSection', () => ({
  CapabilitiesSection: () => <div data-testid="section-capabilities">Capabilities Content</div>,
}))

vi.mock('@/components/marketplace/sections/ChangelogSection', () => ({
  ChangelogSection: () => <div data-testid="section-changelog">Changelog Content</div>,
}))

// Do NOT mock AgentDetailSidebar -- we test it inline with AgentDetailPage
// since it's a key part of the layout

import { useMarketplaceStore } from '@/stores/marketplaceStore'
import { AgentDetailPage } from '@/components/marketplace/AgentDetailPage'
import type { AgentPackDetail } from '@/lib/plugins/types'

// =============================================================================
// Test Data
// =============================================================================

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
  ],
  agents: [
    { name: 'inbox-agent' },
  ],
}

const EMPTY_SECTIONS_DETAIL: AgentPackDetail = {
  ...MOCK_DETAIL,
  name: 'minimal-pack',
  connectors: [],
  skills: [],
  agents: [],
  keywords: [],
  author: undefined as unknown as string,
  installPath: undefined as unknown as string,
}

// =============================================================================
// Tests
// =============================================================================

describe('AgentDetailPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()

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
      detailError: null,
    })
  })

  // ---------------------------------------------------------------------------
  // Loading State
  // ---------------------------------------------------------------------------

  describe('Loading state', () => {
    it('shows loading skeleton when detailLoading=true', () => {
      useMarketplaceStore.setState({ detailLoading: true })
      render(<AgentDetailPage />)

      const skeletons = document.querySelectorAll('.animate-pulse')
      expect(skeletons.length).toBeGreaterThanOrEqual(1)
    })

    it('does not render sidebar when loading', () => {
      useMarketplaceStore.setState({ detailLoading: true })
      render(<AgentDetailPage />)

      expect(screen.queryByTestId('back-to-marketplace')).not.toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // Null Guard
  // ---------------------------------------------------------------------------

  describe('Null guard', () => {
    it('shows error state with back button when no selectedDetail and not loading', () => {
      useMarketplaceStore.setState({
        selectedDetail: null,
        detailLoading: false,
        detailError: null,
      })
      render(<AgentDetailPage />)

      expect(screen.getByText('Agent pack not found')).toBeInTheDocument()
      expect(screen.getByTestId('back-to-marketplace-error')).toBeInTheDocument()
    })

    it('shows detailError message when set', () => {
      useMarketplaceStore.setState({
        selectedDetail: null,
        detailLoading: false,
        detailError: 'Agent pack "foo" not found',
      })
      render(<AgentDetailPage />)

      expect(screen.getByText('Agent pack "foo" not found')).toBeInTheDocument()
    })

    it('calls selectPlugin(null) when error back button clicked', () => {
      const selectPlugin = vi.fn()
      useMarketplaceStore.setState({
        selectedDetail: null,
        detailLoading: false,
        detailError: null,
        selectPlugin,
      })
      render(<AgentDetailPage />)

      fireEvent.click(screen.getByTestId('back-to-marketplace-error'))
      expect(selectPlugin).toHaveBeenCalledWith(null)
    })
  })

  // ---------------------------------------------------------------------------
  // Sidebar + Content Layout
  // ---------------------------------------------------------------------------

  describe('Layout', () => {
    it('renders sidebar and content area side by side (flex)', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      const { container } = render(<AgentDetailPage />)

      // Outer wrapper should be flex
      const wrapper = container.firstElementChild as HTMLElement
      expect(wrapper.className).toContain('flex')
    })

    it('renders back-to-marketplace breadcrumb', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<AgentDetailPage />)

      expect(screen.getByTestId('back-to-marketplace')).toBeInTheDocument()
    })

    it('calls selectPlugin(null) on back breadcrumb click', () => {
      const selectPlugin = vi.fn()
      useMarketplaceStore.setState({
        selectedDetail: MOCK_DETAIL,
        selectPlugin,
      })
      render(<AgentDetailPage />)

      fireEvent.click(screen.getByTestId('back-to-marketplace'))
      expect(selectPlugin).toHaveBeenCalledWith(null)
    })

    it('renders sidebar with pack name', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<AgentDetailPage />)

      // Sidebar shows the title-cased pack name
      expect(screen.getByText('Productivity')).toBeInTheDocument()
    })

    it('renders the Overview / Capabilities / Changelog section nav buttons', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<AgentDetailPage />)

      expect(screen.getByTestId('detail-nav-overview')).toBeInTheDocument()
      expect(screen.getByTestId('detail-nav-capabilities')).toBeInTheDocument()
      expect(screen.getByTestId('detail-nav-changelog')).toBeInTheDocument()
    })

    it('does NOT render the removed per-tab Commands/Connectors/Skills/Agents nav', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<AgentDetailPage />)

      expect(screen.queryByTestId('detail-nav-commands')).not.toBeInTheDocument()
      expect(screen.queryByTestId('detail-nav-connectors')).not.toBeInTheDocument()
      expect(screen.queryByTestId('detail-nav-skills')).not.toBeInTheDocument()
      expect(screen.queryByTestId('detail-nav-agents')).not.toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // Section Navigation
  // ---------------------------------------------------------------------------

  describe('Section navigation', () => {
    it('shows OverviewSection by default', () => {
      useMarketplaceStore.setState({
        selectedDetail: MOCK_DETAIL,
        detailSection: 'overview',
      })
      render(<AgentDetailPage />)

      expect(screen.getByTestId('section-overview')).toBeInTheDocument()
      expect(screen.queryByTestId('section-capabilities')).not.toBeInTheDocument()
      expect(screen.queryByTestId('section-changelog')).not.toBeInTheDocument()
    })

    it('shows CapabilitiesSection when detailSection=capabilities', () => {
      useMarketplaceStore.setState({
        selectedDetail: MOCK_DETAIL,
        detailSection: 'capabilities',
      })
      render(<AgentDetailPage />)

      expect(screen.getByTestId('section-capabilities')).toBeInTheDocument()
      expect(screen.queryByTestId('section-overview')).not.toBeInTheDocument()
    })

    it('shows ChangelogSection when detailSection=changelog', () => {
      useMarketplaceStore.setState({
        selectedDetail: MOCK_DETAIL,
        detailSection: 'changelog',
      })
      render(<AgentDetailPage />)

      expect(screen.getByTestId('section-changelog')).toBeInTheDocument()
      expect(screen.queryByTestId('section-overview')).not.toBeInTheDocument()
    })

    it('clicking a nav button calls setDetailSection with the new section', () => {
      const setDetailSection = vi.fn()
      useMarketplaceStore.setState({
        selectedDetail: MOCK_DETAIL,
        detailSection: 'overview',
        setDetailSection,
      })
      render(<AgentDetailPage />)

      fireEvent.click(screen.getByTestId('detail-nav-capabilities'))
      expect(setDetailSection).toHaveBeenCalledWith('capabilities')

      fireEvent.click(screen.getByTestId('detail-nav-changelog'))
      expect(setDetailSection).toHaveBeenCalledWith('changelog')
    })
  })

})
