/**
 * ResourcesBrowse — the R6 faceted browse + the R5 needs-review accept seam.
 *
 * Locks the AI-WITH-YOU accept path: in needs-review mode the one gold action
 * is "Triage in chat", and every review card routes to the inbox-triage skill
 * scoped to that item (startSkillInChat). Data is mocked (the live hook does
 * DB + filesystem work) so the populated state is testable without a vault.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import type { ResourceFacetItem } from '@/lib/para/queries/resources'

const mockStartSkillInChat = vi.fn()
vi.mock('@/lib/studio/studioActions', () => ({
  startSkillInChat: (...a: unknown[]) => mockStartSkillInChat(...a),
}))

const mockBrowse = vi.fn()
vi.mock('@/components/library/useResourceBrowse', () => ({
  useResourceBrowse: () => mockBrowse(),
}))

import { ResourcesBrowse } from '@/components/library/ResourcesBrowse'
import { useLibraryStore } from '@/stores/libraryStore'

const reviewItem: ResourceFacetItem = {
  id: 'inbox_123',
  title: 'Some captured note',
  resourceType: null,
  tags: [],
  sourceUrl: null,
  sourceHost: 'conversation',
  date: '2026-06-20T00:00:00Z',
  rel: null,
  path: '/v/Inbox/items/inbox_123.yaml',
  origin: 'review',
}

const emptyFacets = { types: [], sources: [], tags: [] }

function setBrowse(over: Partial<ReturnType<typeof mockBrowse>> = {}) {
  mockBrowse.mockReturnValue({
    items: [],
    reviewItems: [],
    facets: emptyFacets,
    isLoading: false,
    refresh: vi.fn(),
    ...over,
  })
}

describe('ResourcesBrowse — needs-review accept seam', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useLibraryStore.setState({ search: '' })
  })

  it('hides the "Triage in chat" action when the review queue is empty', () => {
    setBrowse({ reviewItems: [] })
    render(<ResourcesBrowse onSelect={vi.fn()} />)
    fireEvent.click(screen.getByTestId('resource-facet-needs-review'))
    expect(screen.queryByTestId('resource-triage-all')).toBeNull()
  })

  it('shows the gold "Triage in chat" action and routes it to /inbox-triage', () => {
    setBrowse({ reviewItems: [reviewItem] })
    render(<ResourcesBrowse onSelect={vi.fn()} />)
    fireEvent.click(screen.getByTestId('resource-facet-needs-review'))

    const triage = screen.getByTestId('resource-triage-all')
    expect(triage.textContent).toContain('Triage in chat')
    fireEvent.click(triage)
    expect(mockStartSkillInChat).toHaveBeenCalledWith('/inbox-triage', 'Inbox triage')
  })

  it('routes a review card to the inbox-triage skill scoped to that item', () => {
    setBrowse({ reviewItems: [reviewItem] })
    render(<ResourcesBrowse onSelect={vi.fn()} />)
    fireEvent.click(screen.getByTestId('resource-facet-needs-review'))

    const card = screen.getByTestId('resource-card')
    fireEvent.click(card)
    expect(mockStartSkillInChat).toHaveBeenCalledWith(
      '/inbox-triage inbox_123',
      'Inbox triage',
    )
  })

  it('does not file silently — accept always routes through chat (no onSelect)', () => {
    const onSelect = vi.fn()
    setBrowse({ reviewItems: [reviewItem] })
    render(<ResourcesBrowse onSelect={onSelect} />)
    fireEvent.click(screen.getByTestId('resource-facet-needs-review'))
    fireEvent.click(screen.getByTestId('resource-card'))
    expect(onSelect).not.toHaveBeenCalled()
  })
})

const taggedItem: ResourceFacetItem = {
  id: 'res_ai_1',
  title: 'An AI resource',
  resourceType: 'bookmark',
  tags: ['ai-agents'],
  sourceUrl: 'https://example.com/x',
  sourceHost: 'example.com',
  date: '2026-06-20T00:00:00Z',
  rel: 'Resources/bookmark/an-ai-resource.md',
  path: '/v/Resources/bookmark/an-ai-resource.md',
  origin: 'capture',
}

describe('ResourcesBrowse — R7 promote-to-collection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useLibraryStore.setState({ search: '' })
  })

  it('shows "Promote to collection" only when a tag facet is selected, and routes it', () => {
    setBrowse({
      items: [taggedItem],
      facets: { types: [], sources: [], tags: [{ value: 'ai-agents', count: 1 }] },
    })
    render(<ResourcesBrowse onSelect={vi.fn()} />)

    // Hidden until a tag is selected.
    expect(screen.queryByTestId('resource-promote-collection')).toBeNull()

    fireEvent.click(screen.getByTestId('resource-facet-tag-ai-agents'))
    const promote = screen.getByTestId('resource-promote-collection')
    expect(promote.textContent).toContain('Promote to collection')

    fireEvent.click(promote)
    expect(mockStartSkillInChat).toHaveBeenCalledWith(
      '/promote-collection ai-agents',
      'Promote collection',
    )
  })
})
