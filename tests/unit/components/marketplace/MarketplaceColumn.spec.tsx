/**
 * MarketplaceColumn Component Tests
 *
 * Tests the wrapper that renders in the main content area,
 * switching between MarketplaceBrowse and AgentDetailPage
 * based on selectedPluginName in the marketplace store.
 *
 * @see src/components/marketplace/MarketplaceColumn.tsx
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'

// Mock child components to isolate the wrapper behavior
vi.mock('@/components/marketplace/MarketplaceBrowse', () => ({
  MarketplaceBrowse: () => <div data-testid="marketplace-browse">Browse</div>,
}))

vi.mock('@/components/marketplace/AgentDetailPage', () => ({
  AgentDetailPage: () => <div data-testid="agent-detail-page">Detail</div>,
}))

import { useMarketplaceStore } from '@/stores/marketplaceStore'
import { MarketplaceColumn } from '@/components/marketplace/MarketplaceColumn'

describe('MarketplaceColumn', () => {
  beforeEach(() => {
    useMarketplaceStore.setState({ selectedPluginName: null })
  })

  it('renders MarketplaceBrowse when no plugin is selected', () => {
    render(<MarketplaceColumn />)

    expect(screen.getByTestId('marketplace-browse')).toBeInTheDocument()
    expect(screen.queryByTestId('agent-detail-page')).not.toBeInTheDocument()
  })

  it('renders AgentDetailPage when a plugin is selected', () => {
    useMarketplaceStore.setState({ selectedPluginName: 'productivity' })

    render(<MarketplaceColumn />)

    expect(screen.getByTestId('agent-detail-page')).toBeInTheDocument()
    expect(screen.queryByTestId('marketplace-browse')).not.toBeInTheDocument()
  })

  it('has overflow-y-auto for scrolling', () => {
    render(<MarketplaceColumn />)

    const main = screen.getByRole('main')
    expect(main).toHaveClass('overflow-y-auto')
  })

  it('has bg-orion-bg-secondary background', () => {
    render(<MarketplaceColumn />)

    const main = screen.getByRole('main')
    expect(main).toHaveClass('bg-orion-bg-secondary')
  })

  it('uses flex-1 h-full wrapper for full-height layout', () => {
    render(<MarketplaceColumn />)

    const main = screen.getByRole('main')
    const wrapper = main.parentElement
    expect(wrapper).toHaveClass('flex')
    expect(wrapper).toHaveClass('flex-1')
    expect(wrapper).toHaveClass('h-full')
  })
})
