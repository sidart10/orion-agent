/**
 * OverviewSection Component Tests
 *
 * Tests the trust-first detail hero rebuilt in the marketplace redesign:
 * - Hero: monogram + Cardo name + provenance meta (author · source chip ·
 *   verified chip · version · pinned SHA) + ContributionSummary
 * - ONE gold action: the enable/disable toggle (AI-WITH-YOU seam)
 * - "Needs access to" disclosure block (connectors it wires, CLI tools it installs)
 * - "What you get" contribution manifest (agents + skills; NO commands)
 * - Trust rail: "At a glance" facts + "Integrity" notes
 *
 * The OLD two-column "CAPABILITIES / DETAILS" layout, the "AGENT PACK" label,
 * the command list, and the "Manage via sidebar" footer were all removed —
 * these tests assert the NEW structure and the ABSENCE of the old/fabricated bits.
 *
 * @see src/components/marketplace/sections/OverviewSection.tsx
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

import { useMarketplaceStore } from '@/stores/marketplaceStore'
import { OverviewSection } from '@/components/marketplace/sections/OverviewSection'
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

/** A verified, commit-pinned marketplace pack (trust chips + SHA present). */
const VERIFIED_DETAIL: AgentPackDetail = {
  ...MOCK_DETAIL,
  name: 'curated-pack',
  source: { type: 'marketplace', pluginId: 'orion-official/curated-pack' },
  verified: true,
  gitCommitSha: 'a0d4eb3f5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f',
  cliDependencies: [{ source: 'npm', ref: 'some-cli' }],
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
  gitCommitSha: undefined,
  verified: false,
}

// =============================================================================
// Tests
// =============================================================================

describe('OverviewSection', () => {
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
  // Null Guard
  // ---------------------------------------------------------------------------

  it('returns null when no detail selected', () => {
    const { container } = render(<OverviewSection />)
    expect(container.innerHTML).toBe('')
  })

  // ---------------------------------------------------------------------------
  // Hero
  // ---------------------------------------------------------------------------

  describe('Hero', () => {
    it('renders display name as a title-cased Cardo heading', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<OverviewSection />)

      const heading = screen.getByRole('heading', { name: 'Productivity' })
      expect(heading.className).toContain('font-serif')
    })

    it('renders the monogram (first letter of the display name)', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<OverviewSection />)

      // First glyph of "Productivity"
      expect(screen.getByText('P')).toBeInTheDocument()
    })

    it('renders the author in the provenance meta line', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<OverviewSection />)

      expect(screen.getByText('Orion Team')).toBeInTheDocument()
    })

    it('renders the source-type chip', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<OverviewSection />)

      // SourceTypeChip exposes an aria-label "Source: <type>"
      expect(screen.getByLabelText('Source: local')).toBeInTheDocument()
    })

    it('renders the version tag', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<OverviewSection />)

      expect(screen.getByText('v1.0.0')).toBeInTheDocument()
    })

    it('renders the description', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<OverviewSection />)

      expect(screen.getByText('Email triage and calendar management')).toBeInTheDocument()
    })

    it('does NOT render the removed "AGENT PACK" label', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<OverviewSection />)

      expect(screen.queryByText('AGENT PACK')).not.toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // Trust chips & provenance (verified vs unverified)
  // ---------------------------------------------------------------------------

  describe('Trust chips', () => {
    it('renders the unverified-source chip for a non-marketplace pack', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<OverviewSection />)

      expect(screen.getByLabelText('Unverified source')).toBeInTheDocument()
      expect(screen.queryByLabelText('Verified')).not.toBeInTheDocument()
    })

    it('renders the gold Verified chip for a curated/marketplace pack', () => {
      useMarketplaceStore.setState({ selectedDetail: VERIFIED_DETAIL })
      render(<OverviewSection />)

      expect(screen.getByLabelText('Verified')).toBeInTheDocument()
      expect(screen.queryByLabelText('Unverified source')).not.toBeInTheDocument()
    })

    it('renders the short pinned SHA when gitCommitSha is present', () => {
      useMarketplaceStore.setState({ selectedDetail: VERIFIED_DETAIL })
      render(<OverviewSection />)

      // Short 7-char form of the SHA, surfaced in the pinned pill + trust rail.
      expect(screen.getAllByText('a0d4eb3').length).toBeGreaterThanOrEqual(1)
    })

    it('does not render a pinned SHA when gitCommitSha is absent', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<OverviewSection />)

      expect(screen.queryByText(/Pinned at/)).not.toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // "Needs access to" disclosure
  // ---------------------------------------------------------------------------

  describe('Needs access to', () => {
    it('renders the disclosure heading', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<OverviewSection />)

      expect(screen.getByText('Needs access to')).toBeInTheDocument()
    })

    it('lists each connector it wires by name + category', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<OverviewSection />)

      expect(screen.getByText('gmail')).toBeInTheDocument()
      expect(screen.getByText('Email')).toBeInTheDocument()
    })

    it('lists CLI tools it installs when present', () => {
      useMarketplaceStore.setState({ selectedDetail: VERIFIED_DETAIL })
      render(<OverviewSection />)

      expect(screen.getByText('CLI tools it installs')).toBeInTheDocument()
      expect(screen.getByText('some-cli')).toBeInTheDocument()
    })

    it('shows the honest "no external accounts" note when there are no connectors', () => {
      useMarketplaceStore.setState({ selectedDetail: EMPTY_SECTIONS_DETAIL })
      render(<OverviewSection />)

      // ConnectorLogoCluster empty state — never fabricates connectors.
      expect(screen.getByText(/no external accounts/i)).toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // "What you get" contribution manifest
  // ---------------------------------------------------------------------------

  describe('What you get', () => {
    it('renders the manifest heading', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<OverviewSection />)

      expect(screen.getByText('What you get')).toBeInTheDocument()
    })

    it('lists agents as title-cased manifest rows with an Agent kind badge', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<OverviewSection />)

      expect(screen.getByText('Inbox Agent')).toBeInTheDocument()
      expect(screen.getByText('Agent')).toBeInTheDocument()
    })

    it('lists skills as title-cased manifest rows with a Skill kind badge', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<OverviewSection />)

      expect(screen.getByText('Inbox Process')).toBeInTheDocument()
      expect(screen.getByText('Skill')).toBeInTheDocument()
    })

    it('does NOT render commands anywhere (commands purged)', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<OverviewSection />)

      // The pack has a "triage" command but commands are no longer surfaced.
      expect(screen.queryByText('/triage')).not.toBeInTheDocument()
      expect(screen.queryByText(/Commands/)).not.toBeInTheDocument()
    })

    it('shows the empty manifest note when there are no agents or skills', () => {
      useMarketplaceStore.setState({ selectedDetail: EMPTY_SECTIONS_DETAIL })
      render(<OverviewSection />)

      expect(screen.getByText('No agents or skills in this pack.')).toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // Trust rail — "At a glance" facts (replaces fabricated stats)
  // ---------------------------------------------------------------------------

  describe('At a glance', () => {
    it('renders the rail heading', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<OverviewSection />)

      expect(screen.getByText('At a glance')).toBeInTheDocument()
    })

    it('renders the Source / Verified / Installed facts', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<OverviewSection />)

      expect(screen.getByText('Source')).toBeInTheDocument()
      expect(screen.getByText('Verified')).toBeInTheDocument()
      expect(screen.getByText('Installed')).toBeInTheDocument()
    })

    it('renders the installed date in the rail', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<OverviewSection />)

      const expected = new Date('2026-01-15T00:00:00Z').toLocaleDateString('en-US', {
        month: 'short', day: 'numeric', year: 'numeric',
      })
      expect(screen.getAllByText(expected).length).toBeGreaterThanOrEqual(1)
    })

    it('renders "Unknown" for an invalid installedAt date', () => {
      useMarketplaceStore.setState({
        selectedDetail: { ...MOCK_DETAIL, installedAt: 'not-a-date' },
      })
      render(<OverviewSection />)

      expect(screen.getAllByText('Unknown').length).toBeGreaterThanOrEqual(1)
    })

    it('does NOT render fabricated metrics (ratings / reviews / install counts / uses-this-month)', () => {
      useMarketplaceStore.setState({ selectedDetail: VERIFIED_DETAIL })
      render(<OverviewSection />)

      // No star ratings, review counts, install/download counts, or usage-per-month —
      // those fabricated stats were removed in the trust-first redesign. (Bare
      // "installs"/"installed" copy still legitimately appears, e.g. "CLI tools it
      // installs" / "Installed <date>", so match the fabricated COUNT phrasings.)
      expect(screen.queryByText('⭐')).not.toBeInTheDocument()
      expect(screen.queryByText(/\d+(\.\d+)?\s*★/)).not.toBeInTheDocument()
      expect(screen.queryByText(/reviews/i)).not.toBeInTheDocument()
      expect(screen.queryByText(/\d[\d,]*\s+installs/i)).not.toBeInTheDocument()
      expect(screen.queryByText(/\d[\d,]*\s+downloads/i)).not.toBeInTheDocument()
      expect(screen.queryByText(/this month/i)).not.toBeInTheDocument()
      expect(screen.queryByText(/uses this/i)).not.toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // Integrity rail
  // ---------------------------------------------------------------------------

  describe('Integrity', () => {
    it('renders the Integrity heading', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<OverviewSection />)

      expect(screen.getByText('Integrity')).toBeInTheDocument()
    })

    it('explains that updates are checked, never auto-applied', () => {
      useMarketplaceStore.setState({ selectedDetail: VERIFIED_DETAIL })
      render(<OverviewSection />)

      expect(screen.getByText(/never auto-applied/i)).toBeInTheDocument()
    })

    it('explains the verify-on-load tamper guard', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<OverviewSection />)

      expect(screen.getByText('Verified on load')).toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // The ONE gold action — enable/disable toggle (AI-WITH-YOU seam)
  // ---------------------------------------------------------------------------

  describe('Enable/disable action', () => {
    it('renders the toggle as a switch with correct aria state when enabled', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<OverviewSection />)

      const toggle = screen.getByTestId('detail-toggle')
      expect(toggle).toHaveAttribute('role', 'switch')
      expect(toggle).toHaveAttribute('aria-checked', 'true')
    })

    it('shows "Enabled" when the pack is enabled', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<OverviewSection />)

      expect(screen.getByText('Enabled')).toBeInTheDocument()
    })

    it('shows "Enable" (the install affordance) when the pack is disabled', () => {
      useMarketplaceStore.setState({
        selectedDetail: { ...MOCK_DETAIL, enabled: false },
      })
      render(<OverviewSection />)

      const toggle = screen.getByTestId('detail-toggle')
      expect(toggle).toHaveAttribute('aria-checked', 'false')
      expect(screen.getByText('Enable')).toBeInTheDocument()
    })

    it('calls togglePlugin(name, false) when disabling an enabled pack', () => {
      const togglePlugin = vi.fn()
      useMarketplaceStore.setState({
        selectedDetail: MOCK_DETAIL,
        togglePlugin,
      })
      render(<OverviewSection />)

      fireEvent.click(screen.getByTestId('detail-toggle'))
      expect(togglePlugin).toHaveBeenCalledWith('productivity', false)
    })

    it('calls togglePlugin(name, true) when enabling a disabled pack', () => {
      const togglePlugin = vi.fn()
      useMarketplaceStore.setState({
        selectedDetail: { ...MOCK_DETAIL, enabled: false },
        togglePlugin,
      })
      render(<OverviewSection />)

      fireEvent.click(screen.getByTestId('detail-toggle'))
      expect(togglePlugin).toHaveBeenCalledWith('productivity', true)
    })

    it('does NOT render the removed "Manage via sidebar" / Reinstall / Uninstall footer', () => {
      useMarketplaceStore.setState({ selectedDetail: MOCK_DETAIL })
      render(<OverviewSection />)

      expect(screen.queryByText('Manage via sidebar')).not.toBeInTheDocument()
      expect(screen.queryByText('Reinstall')).not.toBeInTheDocument()
      expect(screen.queryByText('Uninstall')).not.toBeInTheDocument()
    })
  })
})
