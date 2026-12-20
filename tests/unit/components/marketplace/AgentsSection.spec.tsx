/**
 * AgentsSection Component Tests
 *
 * Tests the Agents tab in the agent pack detail page.
 * - Renders agent list with Title Case names
 * - Empty state shows "No agents in this pack"
 * - Clicking an agent calls loadFileContent('agent', name)
 * - Expanded item shows ContentViewer
 * - Active agent has highlighted border style
 *
 * @see src/components/marketplace/sections/AgentsSection.tsx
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
  readPluginFileContent: vi.fn(),
}))

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), debug: vi.fn(), info: vi.fn() },
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

// Mock ContentViewer to isolate section tests
vi.mock('@/components/marketplace/ContentViewer', () => ({
  ContentViewer: () => <div data-testid="content-viewer">Viewer Content</div>,
}))

import { useMarketplaceStore } from '@/stores/marketplaceStore'
import { AgentsSection } from '@/components/marketplace/sections/AgentsSection'
import type { AgentPackDetail } from '@/lib/plugins/types'

// =============================================================================
// Test Data
// =============================================================================

const MOCK_DETAIL: AgentPackDetail = {
  name: 'productivity',
  version: '1.0.0',
  description: 'Email triage and calendar management',
  author: 'Orion Team',
  keywords: ['email'],
  homepage: 'https://orion.dev/packs/productivity',
  installPath: '/Users/test/Orion/.orion/plugins/productivity',
  source: { type: 'local', path: '/Users/test/plugins/productivity' },
  scope: 'user',
  enabled: true,
  installedAt: '2026-01-15T00:00:00Z',
  updatedAt: '2026-02-19T00:00:00Z',
  connectors: [],
  skills: [],
  agents: [
    { name: 'inbox-agent' },
    { name: 'calendar-assistant' },
    { name: 'email-drafter' },
  ],
}

const EMPTY_AGENTS_DETAIL: AgentPackDetail = {
  ...MOCK_DETAIL,
  agents: [],
}

// =============================================================================
// Tests
// =============================================================================

describe('AgentsSection', () => {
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
      detailSection: 'capabilities',
      detailLoading: false,
      detailError: null,
      expandedItem: null,
      viewerContent: null,
      viewerFilePath: null,
      viewerLoading: false,
      viewerMode: 'rendered',
    })
  })

  // ---------------------------------------------------------------------------
  // Null Guard
  // ---------------------------------------------------------------------------

  it('returns null when no detail selected', () => {
    const { container } = render(<AgentsSection />)
    expect(container.innerHTML).toBe('')
  })

  // ---------------------------------------------------------------------------
  // Empty State
  // ---------------------------------------------------------------------------

  describe('Empty state', () => {
    it('shows "No agents in this pack" when agents array is empty', () => {
      useMarketplaceStore.setState({ selectedDetail: EMPTY_AGENTS_DETAIL })
      render(<AgentsSection />)

      expect(screen.getByText('No agents in this pack')).toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // Agent List
  // ---------------------------------------------------------------------------

  describe('Agent list', () => {
    it('renders agents with Title Case names', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<AgentsSection />)

      expect(screen.getByText('Inbox Agent')).toBeInTheDocument()
      expect(screen.getByText('Calendar Assistant')).toBeInTheDocument()
      expect(screen.getByText('Email Drafter')).toBeInTheDocument()
    })

    it('renders correct number of agent items', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<AgentsSection />)

      expect(screen.getByTestId('agent-inbox-agent')).toBeInTheDocument()
      expect(screen.getByTestId('agent-calendar-assistant')).toBeInTheDocument()
      expect(screen.getByTestId('agent-email-drafter')).toBeInTheDocument()
    })

    it('renders "Agents" heading', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<AgentsSection />)

      expect(screen.getByText('Agents')).toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // Click Behavior
  // ---------------------------------------------------------------------------

  describe('Click behavior', () => {
    it('calls loadFileContent("agent", name) when agent clicked', () => {
      const loadFileContent = vi.fn()
      useMarketplaceStore.setState({
        selectedDetail: MOCK_DETAIL,
        loadFileContent,
      })
      render(<AgentsSection />)

      fireEvent.click(screen.getByText('Inbox Agent'))
      expect(loadFileContent).toHaveBeenCalledWith('agent', 'inbox-agent')
    })

    it('calls loadFileContent for different agents', () => {
      const loadFileContent = vi.fn()
      useMarketplaceStore.setState({
        selectedDetail: MOCK_DETAIL,
        loadFileContent,
      })
      render(<AgentsSection />)

      fireEvent.click(screen.getByText('Calendar Assistant'))
      expect(loadFileContent).toHaveBeenCalledWith('agent', 'calendar-assistant')
    })
  })

  // ---------------------------------------------------------------------------
  // Expanded Item (ContentViewer)
  // ---------------------------------------------------------------------------

  describe('Expanded item', () => {
    it('shows ContentViewer when agent is expanded', () => {
      useMarketplaceStore.setState({
        selectedDetail: MOCK_DETAIL,
        expandedItem: { kind: 'agent', name: 'inbox-agent' },
      })
      render(<AgentsSection />)

      expect(screen.getByTestId('content-viewer')).toBeInTheDocument()
    })

    it('does not show ContentViewer when no item is expanded', () => {
      useMarketplaceStore.setState({
        selectedDetail: MOCK_DETAIL,
        expandedItem: null,
      })
      render(<AgentsSection />)

      expect(screen.queryByTestId('content-viewer')).not.toBeInTheDocument()
    })

    it('does not show ContentViewer when a different kind is expanded', () => {
      useMarketplaceStore.setState({
        selectedDetail: MOCK_DETAIL,
        expandedItem: { kind: 'skill', name: 'inbox-agent' },
      })
      render(<AgentsSection />)

      expect(screen.queryByTestId('content-viewer')).not.toBeInTheDocument()
    })

    it('only shows one ContentViewer for the expanded agent', () => {
      useMarketplaceStore.setState({
        selectedDetail: MOCK_DETAIL,
        expandedItem: { kind: 'agent', name: 'inbox-agent' },
      })
      render(<AgentsSection />)

      const viewers = screen.getAllByTestId('content-viewer')
      expect(viewers).toHaveLength(1)
    })
  })

  // ---------------------------------------------------------------------------
  // Active/Highlighted Border
  // ---------------------------------------------------------------------------

  describe('Active border style', () => {
    it('applies highlighted border to expanded agent', () => {
      useMarketplaceStore.setState({
        selectedDetail: MOCK_DETAIL,
        expandedItem: { kind: 'agent', name: 'inbox-agent' },
      })
      render(<AgentsSection />)

      const agentItem = screen.getByTestId('agent-inbox-agent')
      const button = agentItem.querySelector('button')
      expect(button?.className).toContain('border-orion-gold')
    })

    it('does not apply highlighted border to non-expanded agents', () => {
      useMarketplaceStore.setState({
        selectedDetail: MOCK_DETAIL,
        expandedItem: { kind: 'agent', name: 'inbox-agent' },
      })
      render(<AgentsSection />)

      const otherItem = screen.getByTestId('agent-calendar-assistant')
      const button = otherItem.querySelector('button')
      expect(button?.className).not.toContain('border-orion-gold/40')
    })
  })
})
