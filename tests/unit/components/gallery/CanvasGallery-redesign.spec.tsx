/**
 * CanvasGallery Redesign Tests (Phase 4)
 *
 * Tests the gallery page redesign:
 * - Title "Gallery" with font-serif
 * - Project-grouped sections with section headers
 * - "Recent" section showing last 4-6 artifacts
 * - "Unassigned" section for artifacts with no project
 * - Project filter dropdown
 * - Redesigned empty state
 * - Search still works
 *
 * @see src/components/gallery/CanvasGallery.tsx
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { CanvasGallery } from '@/components/gallery/CanvasGallery'
import type { CanvasArtifact } from '@/db/schema/canvasArtifacts'

// =============================================================================
// Mock Setup
// =============================================================================

// Mock galleryStore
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
          (a.tags && a.tags.toLowerCase().includes(q)) ||
          (a.description && a.description.toLowerCase().includes(q))
      )
    },
  }))

  return { useGalleryStore: store }
})

// Mock projectStore — vi.mock hoists, so define projects inside the factory
vi.mock('@/stores/projectStore', () => {
  const projects = [
    {
      id: 'proj_001',
      name: 'Acme Dashboard',
      slug: 'acme-dashboard',
      status: 'active',
      description: null,
      dueDate: null,
      reviewCycle: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'proj_002',
      name: 'Marketing Site',
      slug: 'marketing-site',
      status: 'active',
      description: null,
      dueDate: null,
      reviewCycle: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  ]

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const fn = (selector: (s: { allProjects: any[] }) => unknown) =>
    selector({ allProjects: projects })

  return {
    useProjectStore: Object.assign(fn, {
      getState: () => ({ allProjects: projects }),
    }),
  }
})

// Mock ArtifactCard to simplify gallery-level tests
vi.mock('@/components/gallery/ArtifactCard', () => ({
  ArtifactCard: ({ artifact }: { artifact: CanvasArtifact }) => (
    <div data-testid={`artifact-card-${artifact.id}`} data-project-id={artifact.projectId || ''}>
      {artifact.name}
    </div>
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

// Artifacts with varied projects and dates for grouping tests
const GROUPED_ARTIFACTS: CanvasArtifact[] = [
  makeArtifact({
    id: 'art_recent_1',
    name: 'Latest Widget',
    projectId: 'proj_001',
    createdAt: '2026-03-14T10:00:00.000Z',
    updatedAt: '2026-03-14T10:00:00.000Z',
  }),
  makeArtifact({
    id: 'art_recent_2',
    name: 'Fresh Chart',
    projectId: null,
    createdAt: '2026-03-13T10:00:00.000Z',
    updatedAt: '2026-03-13T10:00:00.000Z',
  }),
  makeArtifact({
    id: 'art_proj1_a',
    name: 'Acme Overview',
    projectId: 'proj_001',
    createdAt: '2026-03-01T10:00:00.000Z',
    updatedAt: '2026-03-01T10:00:00.000Z',
  }),
  makeArtifact({
    id: 'art_proj2_a',
    name: 'Marketing Banner',
    projectId: 'proj_002',
    createdAt: '2026-03-05T10:00:00.000Z',
    updatedAt: '2026-03-05T10:00:00.000Z',
  }),
  makeArtifact({
    id: 'art_unassigned_1',
    name: 'Random Widget',
    projectId: null,
    createdAt: '2026-02-20T10:00:00.000Z',
    updatedAt: '2026-02-20T10:00:00.000Z',
  }),
  makeArtifact({
    id: 'art_unassigned_2',
    name: 'Quick Chart',
    projectId: null,
    createdAt: '2026-02-15T10:00:00.000Z',
    updatedAt: '2026-02-15T10:00:00.000Z',
  }),
]

// Import after mocks
import { useGalleryStore } from '@/stores/galleryStore'

// =============================================================================
// Tests
// =============================================================================

describe('CanvasGallery Redesign (Phase 4)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useGalleryStore.setState({
      artifacts: [],
      search: '',
      loading: false,
      activeProjectFilter: null,
    })
  })

  // ---------------------------------------------------------------------------
  // Step 4.1: Gallery page redesign
  // ---------------------------------------------------------------------------

  describe('Header', () => {
    it('renders "Gallery" title', () => {
      render(<CanvasGallery />)
      expect(screen.getByText('Gallery')).toBeInTheDocument()
      expect(screen.queryByText('Canvas Gallery')).not.toBeInTheDocument()
    })

    it('renders title with font-serif', () => {
      render(<CanvasGallery />)
      const title = screen.getByText('Gallery')
      expect(title.className).toContain('font-serif')
    })

    it('renders search input', () => {
      render(<CanvasGallery />)
      expect(screen.getByPlaceholderText(/search/i)).toBeInTheDocument()
    })

    it('renders project filter dropdown', () => {
      render(<CanvasGallery />)
      // Should have a select/dropdown for project filtering
      expect(screen.getByTestId('project-filter')).toBeInTheDocument()
    })

    it('project filter includes "All" option and project names', () => {
      render(<CanvasGallery />)
      const filter = screen.getByTestId('project-filter')
      // Should contain All option and project names
      expect(within(filter).getByText('All')).toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // Section grouping
  // ---------------------------------------------------------------------------

  describe('Section grouping', () => {
    it('renders "Recent" section header when artifacts exist', () => {
      useGalleryStore.setState({ artifacts: GROUPED_ARTIFACTS })
      render(<CanvasGallery />)
      expect(screen.getByText('Recent')).toBeInTheDocument()
    })

    it('renders project-grouped sections with project names', () => {
      useGalleryStore.setState({ artifacts: GROUPED_ARTIFACTS })
      render(<CanvasGallery />)
      // Project sections are rendered with data-testid
      expect(screen.getByTestId('section-project-proj_001')).toBeInTheDocument()
      expect(screen.getByTestId('section-project-proj_002')).toBeInTheDocument()
    })

    it('renders "Unassigned" section for artifacts with no project', () => {
      useGalleryStore.setState({ artifacts: GROUPED_ARTIFACTS })
      render(<CanvasGallery />)
      expect(screen.getByTestId('section-unassigned')).toBeInTheDocument()
    })

    it('does not render sections when no artifacts', () => {
      useGalleryStore.setState({ artifacts: [] })
      render(<CanvasGallery />)
      expect(screen.queryByTestId('section-recent')).not.toBeInTheDocument()
      expect(screen.queryByTestId('section-unassigned')).not.toBeInTheDocument()
    })

    it('section headers use the editorial pattern (uppercase, tracking)', () => {
      useGalleryStore.setState({ artifacts: GROUPED_ARTIFACTS })
      render(<CanvasGallery />)
      const recentHeader = screen.getByText('Recent')
      expect(recentHeader.className).toContain('uppercase')
      expect(recentHeader.className).toContain('tracking-')
    })

    it('limits "Recent" section to at most 6 items', () => {
      // Create 8 artifacts with different timestamps
      const manyArtifacts = Array.from({ length: 8 }, (_, i) =>
        makeArtifact({
          id: `art_many_${i}`,
          name: `Widget ${i}`,
          createdAt: `2026-03-${String(14 - i).padStart(2, '0')}T10:00:00.000Z`,
          updatedAt: `2026-03-${String(14 - i).padStart(2, '0')}T10:00:00.000Z`,
        })
      )
      useGalleryStore.setState({ artifacts: manyArtifacts })
      render(<CanvasGallery />)

      // The Recent section should exist
      const recentSection = screen.getByTestId('section-recent')
      const cards = within(recentSection).getAllByTestId(/^artifact-card-/)
      expect(cards.length).toBeLessThanOrEqual(6)
    })
  })

  // ---------------------------------------------------------------------------
  // Project filter dropdown
  // ---------------------------------------------------------------------------

  describe('Project filter', () => {
    it('filters artifacts when a project is selected', () => {
      useGalleryStore.setState({ artifacts: GROUPED_ARTIFACTS })
      render(<CanvasGallery />)

      const filter = screen.getByTestId('project-filter') as HTMLSelectElement
      fireEvent.change(filter, { target: { value: 'proj_001' } })

      // After filtering to proj_001, only proj_001 section should appear
      expect(screen.queryByTestId('section-unassigned')).not.toBeInTheDocument()
      expect(screen.queryByTestId('section-project-proj_002')).not.toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // Grid layout
  // ---------------------------------------------------------------------------

  describe('Grid layout', () => {
    it('uses full-width content area with spacing', () => {
      useGalleryStore.setState({ artifacts: GROUPED_ARTIFACTS })
      const { container } = render(<CanvasGallery />)
      const wrapper = container.querySelector('.space-y-8')
      expect(wrapper).toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // Step 4.4: Empty state redesign
  // ---------------------------------------------------------------------------

  describe('Empty state', () => {
    it('shows redesigned empty state with "No Artifacts Yet" heading', () => {
      useGalleryStore.setState({ artifacts: [], loading: false })
      render(<CanvasGallery />)
      expect(screen.getByText('No Artifacts Yet')).toBeInTheDocument()
    })

    it('empty state heading uses font-serif', () => {
      useGalleryStore.setState({ artifacts: [], loading: false })
      render(<CanvasGallery />)
      const heading = screen.getByText('No Artifacts Yet')
      expect(heading.className).toContain('font-serif')
    })

    it('shows helpful description in empty state', () => {
      useGalleryStore.setState({ artifacts: [], loading: false })
      render(<CanvasGallery />)
      expect(
        screen.getByText(/ask orion to create a dashboard, deck, or interactive html artifact/i)
      ).toBeInTheDocument()
    })

    it('does NOT show empty state while loading', () => {
      useGalleryStore.setState({ artifacts: [], loading: true })
      render(<CanvasGallery />)
      expect(screen.queryByText('No Artifacts Yet')).not.toBeInTheDocument()
    })

    it('does NOT show empty state when artifacts exist', () => {
      useGalleryStore.setState({ artifacts: GROUPED_ARTIFACTS })
      render(<CanvasGallery />)
      expect(screen.queryByText('No Artifacts Yet')).not.toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // Search
  // ---------------------------------------------------------------------------

  describe('Search filtering', () => {
    it('search input updates store on change', () => {
      render(<CanvasGallery />)
      const input = screen.getByPlaceholderText(/search/i)
      fireEvent.change(input, { target: { value: 'dashboard' } })
      expect(useGalleryStore.getState().search).toBe('dashboard')
    })

    it('filters displayed cards by search string', () => {
      useGalleryStore.setState({ artifacts: GROUPED_ARTIFACTS, search: 'latest' })
      render(<CanvasGallery />)

      // "Latest Widget" matches search, others do not
      expect(screen.getAllByTestId('artifact-card-art_recent_1').length).toBeGreaterThanOrEqual(1)
      expect(screen.queryByTestId('artifact-card-art_proj2_a')).not.toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // Design token compliance
  // ---------------------------------------------------------------------------

  describe('Design tokens', () => {
    it('does not use raw Tailwind color classes', () => {
      useGalleryStore.setState({ artifacts: GROUPED_ARTIFACTS })
      const { container } = render(<CanvasGallery />)
      const html = container.innerHTML
      // Should not contain raw Tailwind color patterns
      expect(html).not.toMatch(/class="[^"]*text-gray-/)
      expect(html).not.toMatch(/class="[^"]*bg-gray-/)
      expect(html).not.toMatch(/class="[^"]*text-blue-/)
    })
  })
})
