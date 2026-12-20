/**
 * CanvasGallery Component Tests
 * Phase 6b: Canvas Gallery UI
 *
 * Tests the main gallery page component.
 * Covers: rendering artifact cards, empty state, search input,
 * project filter prop, header with section title pattern.
 *
 * @see src/components/gallery/CanvasGallery.tsx
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { CanvasGallery } from '@/components/gallery/CanvasGallery'
import { useGalleryStore } from '@/stores/galleryStore'
import type { CanvasArtifact } from '@/db/schema/canvasArtifacts'

// =============================================================================
// Mock Setup
// =============================================================================

// Mock the galleryStore — we control state via useGalleryStore.setState
vi.mock('@/stores/galleryStore', async () => {
  const { create } = await import('zustand')

  const store = create<{
    artifacts: CanvasArtifact[]
    search: string
    loading: boolean
    activeProjectFilter: string | null
    setSearch: (s: string) => void
    setActiveProjectFilter: (p: string | null) => void
    loadArtifacts: () => Promise<void>
    openAsApp: (a: CanvasArtifact) => void
    editArtifact: (a: CanvasArtifact) => Promise<void>
    filteredArtifacts: () => CanvasArtifact[]
  }>((set, get) => ({
    artifacts: [],
    search: '',
    loading: false,
    activeProjectFilter: null,
    setSearch: (s: string) => set({ search: s }),
    setActiveProjectFilter: (p: string | null) => set({ activeProjectFilter: p }),
    loadArtifacts: vi.fn(async () => {}),
    openAsApp: vi.fn(),
    editArtifact: vi.fn(async () => {}),
    filteredArtifacts: () => {
      const { artifacts, search } = get()
      if (!search) return artifacts
      const q = search.toLowerCase()
      return artifacts.filter(
        (a) =>
          a.name.toLowerCase().includes(q) ||
          (a.tags && a.tags.toLowerCase().includes(q))
      )
    },
  }))

  return { useGalleryStore: store }
})

// Mock projectStore
vi.mock('@/stores/projectStore', () => ({
  useProjectStore: vi.fn((selector: (s: { allProjects: unknown[] }) => unknown) =>
    selector({ allProjects: [] })
  ),
}))

// Mock the ArtifactCard to simplify gallery-level tests
vi.mock('@/components/gallery/ArtifactCard', () => ({
  ArtifactCard: ({ artifact }: { artifact: CanvasArtifact }) => (
    <div data-testid={`artifact-card-${artifact.id}`}>{artifact.name}</div>
  ),
}))

// =============================================================================
// Test Data
// =============================================================================

function makeArtifact(overrides: Partial<CanvasArtifact> = {}): CanvasArtifact {
  return {
    id: 'art_test001',
    name: 'Sales Dashboard',
    description: 'Weekly metrics',
    spec: '{"version":1}',
    thumbnail: null,
    tags: 'sales,dashboard',
    projectId: null,
    sourceConversationId: null,
    isArchived: 0,
    createdAt: '2026-02-28T12:00:00.000Z',
    updatedAt: '2026-02-28T12:00:00.000Z',
    ...overrides,
  }
}

const MOCK_ARTIFACTS: CanvasArtifact[] = [
  makeArtifact({ id: 'art_001', name: 'Sales Dashboard', tags: 'sales' }),
  makeArtifact({ id: 'art_002', name: 'Q1 Report', tags: 'report' }),
  makeArtifact({ id: 'art_003', name: 'Team Chart', tags: 'chart' }),
]

// =============================================================================
// Tests
// =============================================================================

describe('CanvasGallery', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // Reset store state
    useGalleryStore.setState({
      artifacts: [],
      search: '',
      loading: false,
      activeProjectFilter: null,
    })
  })

  // ---------------------------------------------------------------------------
  // Header
  // ---------------------------------------------------------------------------

  describe('Header', () => {
    it('renders the "Gallery" title', () => {
      render(<CanvasGallery />)
      expect(screen.getByText('Gallery')).toBeInTheDocument()
    })

    it('renders search input with placeholder', () => {
      render(<CanvasGallery />)
      expect(screen.getByPlaceholderText(/search/i)).toBeInTheDocument()
    })

    it('search input updates store on change', () => {
      render(<CanvasGallery />)
      const input = screen.getByPlaceholderText(/search/i)
      fireEvent.change(input, { target: { value: 'dashboard' } })
      expect(useGalleryStore.getState().search).toBe('dashboard')
    })
  })

  // ---------------------------------------------------------------------------
  // Artifact Grid
  // ---------------------------------------------------------------------------

  describe('Artifact grid', () => {
    it('renders artifact cards from store', () => {
      useGalleryStore.setState({ artifacts: MOCK_ARTIFACTS })
      render(<CanvasGallery />)

      // Cards appear in grouped sections (Recent + Unassigned), so use getAllByTestId
      expect(screen.getAllByTestId('artifact-card-art_001').length).toBeGreaterThanOrEqual(1)
      expect(screen.getAllByTestId('artifact-card-art_002').length).toBeGreaterThanOrEqual(1)
      expect(screen.getAllByTestId('artifact-card-art_003').length).toBeGreaterThanOrEqual(1)
    })

    it('renders cards in at least one section', () => {
      useGalleryStore.setState({ artifacts: MOCK_ARTIFACTS })
      render(<CanvasGallery />)

      // Each artifact appears in Recent + its group section
      const cards = screen.getAllByTestId(/^artifact-card-/)
      expect(cards.length).toBeGreaterThanOrEqual(3)
    })
  })

  // ---------------------------------------------------------------------------
  // Empty State
  // ---------------------------------------------------------------------------

  describe('Empty state', () => {
    it('shows empty state when no artifacts', () => {
      useGalleryStore.setState({ artifacts: [], loading: false })
      render(<CanvasGallery />)

      expect(screen.getByText('No Artifacts Yet')).toBeInTheDocument()
    })

    it('does NOT show empty state while loading', () => {
      useGalleryStore.setState({ artifacts: [], loading: true })
      render(<CanvasGallery />)

      expect(screen.queryByText('No Artifacts Yet')).not.toBeInTheDocument()
    })

    it('does NOT show empty state when artifacts exist', () => {
      useGalleryStore.setState({ artifacts: MOCK_ARTIFACTS })
      render(<CanvasGallery />)

      expect(screen.queryByText('No Artifacts Yet')).not.toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // Search Filtering
  // ---------------------------------------------------------------------------

  describe('Search filtering', () => {
    it('filters displayed cards by search string', () => {
      useGalleryStore.setState({ artifacts: MOCK_ARTIFACTS, search: 'sales' })
      render(<CanvasGallery />)

      // Only art_001 matches 'sales' (name or tags)
      expect(screen.getAllByTestId('artifact-card-art_001').length).toBeGreaterThanOrEqual(1)
      expect(screen.queryByTestId('artifact-card-art_002')).not.toBeInTheDocument()
      expect(screen.queryByTestId('artifact-card-art_003')).not.toBeInTheDocument()
    })

    it('shows all cards when search is cleared', () => {
      useGalleryStore.setState({ artifacts: MOCK_ARTIFACTS, search: '' })
      render(<CanvasGallery />)

      // All 3 artifacts rendered (may appear in multiple sections)
      expect(screen.getAllByTestId('artifact-card-art_001').length).toBeGreaterThanOrEqual(1)
      expect(screen.getAllByTestId('artifact-card-art_002').length).toBeGreaterThanOrEqual(1)
      expect(screen.getAllByTestId('artifact-card-art_003').length).toBeGreaterThanOrEqual(1)
    })
  })

  // ---------------------------------------------------------------------------
  // Project Filter
  // ---------------------------------------------------------------------------

  describe('Project filter', () => {
    it('accepts optional projectId prop', () => {
      // Should render without error with projectId prop
      render(<CanvasGallery projectId="proj_abc" />)
      expect(screen.getByText('Gallery')).toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // loadArtifacts on mount
  // ---------------------------------------------------------------------------

  describe('Load on mount', () => {
    it('calls loadArtifacts on mount', () => {
      const loadFn = useGalleryStore.getState().loadArtifacts as ReturnType<typeof vi.fn>
      render(<CanvasGallery />)
      expect(loadFn).toHaveBeenCalled()
    })
  })

  // ---------------------------------------------------------------------------
  // Design Token Compliance
  // ---------------------------------------------------------------------------

  describe('Design tokens', () => {
    it('title uses font-serif', () => {
      render(<CanvasGallery />)
      const title = screen.getByText('Gallery')
      expect(title.className).toContain('font-serif')
    })
  })
})
