/**
 * SkillsSection Component Tests
 *
 * Tests the Skills tab in the agent pack detail page.
 * - Renders skill list with Title Case names
 * - Empty state shows "No skills in this pack"
 * - Clicking a skill calls loadFileContent('skill', name)
 * - Expanded item shows ContentViewer
 * - Missing SKILL.md shows warning badge
 * - Active skill has highlighted border style
 *
 * @see src/components/marketplace/sections/SkillsSection.tsx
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
import { SkillsSection } from '@/components/marketplace/sections/SkillsSection'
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
  skills: [
    { name: 'inbox-process', hasSkillMd: true },
    { name: 'calendar-sync', hasSkillMd: true },
    { name: 'draft-email', hasSkillMd: false },
  ],
  agents: [],
}

const EMPTY_SKILLS_DETAIL: AgentPackDetail = {
  ...MOCK_DETAIL,
  skills: [],
}

// =============================================================================
// Tests
// =============================================================================

describe('SkillsSection', () => {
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
    const { container } = render(<SkillsSection />)
    expect(container.innerHTML).toBe('')
  })

  // ---------------------------------------------------------------------------
  // Empty State
  // ---------------------------------------------------------------------------

  describe('Empty state', () => {
    it('shows "No skills in this pack" when skills array is empty', () => {
      useMarketplaceStore.setState({ selectedDetail: EMPTY_SKILLS_DETAIL })
      render(<SkillsSection />)

      expect(screen.getByText('No skills in this pack')).toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // Skill List
  // ---------------------------------------------------------------------------

  describe('Skill list', () => {
    it('renders skills with Title Case names', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<SkillsSection />)

      expect(screen.getByText('Inbox Process')).toBeInTheDocument()
      expect(screen.getByText('Calendar Sync')).toBeInTheDocument()
      expect(screen.getByText('Draft Email')).toBeInTheDocument()
    })

    it('renders correct number of skill items', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<SkillsSection />)

      expect(screen.getByTestId('skill-inbox-process')).toBeInTheDocument()
      expect(screen.getByTestId('skill-calendar-sync')).toBeInTheDocument()
      expect(screen.getByTestId('skill-draft-email')).toBeInTheDocument()
    })

    it('renders "Skills" heading', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<SkillsSection />)

      expect(screen.getByText('Skills')).toBeInTheDocument()
    })

    it('shows "Missing SKILL.md" warning for skills without SKILL.md', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<SkillsSection />)

      expect(screen.getByText('Missing SKILL.md')).toBeInTheDocument()
    })

    it('does not show warning for skills with SKILL.md', () => {
      useMarketplaceStore.setState({
        selectedDetail: {
          ...MOCK_DETAIL,
          skills: [{ name: 'inbox-process', hasSkillMd: true }],
        },
      })
      render(<SkillsSection />)

      expect(screen.queryByText('Missing SKILL.md')).not.toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // Click Behavior
  // ---------------------------------------------------------------------------

  describe('Click behavior', () => {
    it('calls loadFileContent("skill", name) when skill clicked', () => {
      const loadFileContent = vi.fn()
      useMarketplaceStore.setState({
        selectedDetail: MOCK_DETAIL,
        loadFileContent,
      })
      render(<SkillsSection />)

      fireEvent.click(screen.getByText('Inbox Process'))
      expect(loadFileContent).toHaveBeenCalledWith('skill', 'inbox-process')
    })

    it('calls loadFileContent for different skills', () => {
      const loadFileContent = vi.fn()
      useMarketplaceStore.setState({
        selectedDetail: MOCK_DETAIL,
        loadFileContent,
      })
      render(<SkillsSection />)

      fireEvent.click(screen.getByText('Calendar Sync'))
      expect(loadFileContent).toHaveBeenCalledWith('skill', 'calendar-sync')
    })
  })

  // ---------------------------------------------------------------------------
  // Expanded Item (ContentViewer)
  // ---------------------------------------------------------------------------

  describe('Expanded item', () => {
    it('shows ContentViewer when skill is expanded', () => {
      useMarketplaceStore.setState({
        selectedDetail: MOCK_DETAIL,
        expandedItem: { kind: 'skill', name: 'inbox-process' },
      })
      render(<SkillsSection />)

      expect(screen.getByTestId('content-viewer')).toBeInTheDocument()
    })

    it('does not show ContentViewer when no item is expanded', () => {
      useMarketplaceStore.setState({
        selectedDetail: MOCK_DETAIL,
        expandedItem: null,
      })
      render(<SkillsSection />)

      expect(screen.queryByTestId('content-viewer')).not.toBeInTheDocument()
    })

    it('does not show ContentViewer when a different kind is expanded', () => {
      useMarketplaceStore.setState({
        selectedDetail: MOCK_DETAIL,
        expandedItem: { kind: 'agent', name: 'inbox-process' },
      })
      render(<SkillsSection />)

      expect(screen.queryByTestId('content-viewer')).not.toBeInTheDocument()
    })

    it('only shows one ContentViewer for the expanded skill', () => {
      useMarketplaceStore.setState({
        selectedDetail: MOCK_DETAIL,
        expandedItem: { kind: 'skill', name: 'inbox-process' },
      })
      render(<SkillsSection />)

      const viewers = screen.getAllByTestId('content-viewer')
      expect(viewers).toHaveLength(1)
    })
  })

  // ---------------------------------------------------------------------------
  // Active/Highlighted Border
  // ---------------------------------------------------------------------------

  describe('Active border style', () => {
    it('applies highlighted border to expanded skill', () => {
      useMarketplaceStore.setState({
        selectedDetail: MOCK_DETAIL,
        expandedItem: { kind: 'skill', name: 'inbox-process' },
      })
      render(<SkillsSection />)

      const skillItem = screen.getByTestId('skill-inbox-process')
      const button = skillItem.querySelector('button')
      expect(button?.className).toContain('border-orion-gold')
    })

    it('does not apply highlighted border to non-expanded skills', () => {
      useMarketplaceStore.setState({
        selectedDetail: MOCK_DETAIL,
        expandedItem: { kind: 'skill', name: 'inbox-process' },
      })
      render(<SkillsSection />)

      const otherItem = screen.getByTestId('skill-calendar-sync')
      const button = otherItem.querySelector('button')
      expect(button?.className).not.toContain('border-orion-gold/40')
    })
  })
})
