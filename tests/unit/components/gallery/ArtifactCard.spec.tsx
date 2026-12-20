/**
 * ArtifactCard Component Tests
 * Phase 6b: Canvas Gallery UI
 *
 * Tests the individual artifact card rendered in the gallery grid.
 * Covers: name display (serif), relative date, tags as gold badges,
 * click handler, hover action buttons, thumbnail vs placeholder.
 *
 * @see src/components/gallery/ArtifactCard.tsx
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { ArtifactCard } from '@/components/gallery/ArtifactCard'
import type { CanvasArtifact } from '@/db/schema/canvasArtifacts'

// =============================================================================
// Mock Setup
// =============================================================================

const mockOpenAsApp = vi.fn()
const mockRemoveArtifact = vi.fn()
const mockEditArtifact = vi.fn()

vi.mock('@/stores/galleryStore', () => ({
  useGalleryStore: {
    getState: () => ({
      openAsApp: mockOpenAsApp,
      removeArtifact: mockRemoveArtifact,
      editArtifact: mockEditArtifact,
    }),
  },
}))

vi.mock('@/stores/projectStore', () => ({
  useProjectStore: vi.fn((selector: (s: { allProjects: unknown[] }) => unknown) =>
    selector({ allProjects: [] })
  ),
}))

vi.mock('@/components/gallery/ProjectAssignMenu', () => ({
  ProjectAssignMenu: () => <div data-testid="project-assign-menu" />,
}))

// =============================================================================
// Test Data
// =============================================================================

const NOW_MS = new Date('2026-02-28T12:00:00.000Z').getTime()

function makeArtifact(overrides: Partial<CanvasArtifact> = {}): CanvasArtifact {
  return {
    id: 'art_test001',
    name: 'Sales Dashboard',
    description: 'Weekly metrics overview',
    spec: '{"version":1,"root":{"type":"Chart"}}',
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

// =============================================================================
// Tests
// =============================================================================

describe('ArtifactCard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // Mock Date.now for relative date consistency
    vi.setSystemTime(new Date(NOW_MS))
  })

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------

  describe('Rendering', () => {
    it('renders artifact name', () => {
      render(<ArtifactCard artifact={makeArtifact()} />)
      expect(screen.getByText('Sales Dashboard')).toBeInTheDocument()
    })

    it('renders name with font-serif class', () => {
      render(<ArtifactCard artifact={makeArtifact()} />)
      const name = screen.getByText('Sales Dashboard')
      expect(name.className).toContain('font-serif')
    })

    it('renders tags as badges', () => {
      render(<ArtifactCard artifact={makeArtifact({ tags: 'sales,dashboard' })} />)
      expect(screen.getByText('sales')).toBeInTheDocument()
      expect(screen.getByText('dashboard')).toBeInTheDocument()
    })

    it('renders no tags when artifact has no tags', () => {
      render(<ArtifactCard artifact={makeArtifact({ tags: null })} />)
      // No tag elements should be rendered
      expect(screen.queryByText('sales')).not.toBeInTheDocument()
    })

    it('limits visible tags to 3', () => {
      render(<ArtifactCard artifact={makeArtifact({ tags: 'a,b,c,d,e' })} />)
      expect(screen.getByText('a')).toBeInTheDocument()
      expect(screen.getByText('b')).toBeInTheDocument()
      expect(screen.getByText('c')).toBeInTheDocument()
      expect(screen.queryByText('d')).not.toBeInTheDocument()
    })

    it('renders relative date', () => {
      render(<ArtifactCard artifact={makeArtifact()} />)
      // Same day should show some relative date text
      const card = screen.getByTestId('artifact-card')
      expect(card.textContent).toBeTruthy()
    })
  })

  // ---------------------------------------------------------------------------
  // Thumbnail
  // ---------------------------------------------------------------------------

  describe('Thumbnail', () => {
    it('shows FileText placeholder when no thumbnail', () => {
      render(<ArtifactCard artifact={makeArtifact({ thumbnail: null })} />)
      // Should render a placeholder icon area (no <img> element)
      expect(screen.queryByRole('img')).not.toBeInTheDocument()
    })

    it('shows base64 image when thumbnail exists', () => {
      render(<ArtifactCard artifact={makeArtifact({ thumbnail: 'abc123base64' })} />)
      const img = screen.getByRole('img')
      expect(img).toHaveAttribute('src', 'data:image/png;base64,abc123base64')
    })
  })

  // ---------------------------------------------------------------------------
  // Click Handler
  // ---------------------------------------------------------------------------

  describe('Click handler', () => {
    it('calls openAsApp on click', () => {
      const artifact = makeArtifact()
      render(<ArtifactCard artifact={artifact} />)

      fireEvent.click(screen.getByTestId('artifact-card'))
      expect(mockOpenAsApp).toHaveBeenCalledWith(artifact)
    })
  })

  // ---------------------------------------------------------------------------
  // Design Token Compliance
  // ---------------------------------------------------------------------------

  describe('Design tokens', () => {
    it('card has no rounded-* classes', () => {
      render(<ArtifactCard artifact={makeArtifact()} />)
      const card = screen.getByTestId('artifact-card')
      expect(card.className).not.toMatch(/rounded-/)
    })

    it('card uses orion border token', () => {
      render(<ArtifactCard artifact={makeArtifact()} />)
      const card = screen.getByTestId('artifact-card')
      expect(card.className).toContain('border-orion-border')
    })
  })

  // ---------------------------------------------------------------------------
  // Phase 2: Hover Actions Row (Edit + Delete)
  // ---------------------------------------------------------------------------

  describe('Hover actions row', () => {
    it('renders edit button when sourceConversationId exists', () => {
      render(
        <ArtifactCard
          artifact={makeArtifact({ sourceConversationId: 'conv_abc' })}
        />,
      )
      expect(screen.getByTestId('artifact-edit')).toBeInTheDocument()
    })

    it('does NOT render edit button when sourceConversationId is null', () => {
      render(
        <ArtifactCard
          artifact={makeArtifact({ sourceConversationId: null })}
        />,
      )
      expect(screen.queryByTestId('artifact-edit')).not.toBeInTheDocument()
    })

    it('calls editArtifact when edit button is clicked', () => {
      const artifact = makeArtifact({ sourceConversationId: 'conv_abc' })
      render(<ArtifactCard artifact={artifact} />)

      fireEvent.click(screen.getByTestId('artifact-edit'))
      expect(mockEditArtifact).toHaveBeenCalledWith(artifact)
    })

    it('edit button click does not trigger card click (openAsApp)', () => {
      const artifact = makeArtifact({ sourceConversationId: 'conv_abc' })
      render(<ArtifactCard artifact={artifact} />)

      fireEvent.click(screen.getByTestId('artifact-edit'))
      expect(mockEditArtifact).toHaveBeenCalledWith(artifact)
      expect(mockOpenAsApp).not.toHaveBeenCalled()
    })

    it('delete button click does not trigger card click (openAsApp)', () => {
      const artifact = makeArtifact()
      render(<ArtifactCard artifact={artifact} />)

      fireEvent.click(screen.getByTestId('artifact-delete'))
      expect(mockRemoveArtifact).toHaveBeenCalledWith(artifact.id)
      expect(mockOpenAsApp).not.toHaveBeenCalled()
    })

    it('edit and delete buttons share a single hover actions container', () => {
      render(
        <ArtifactCard
          artifact={makeArtifact({ sourceConversationId: 'conv_abc' })}
        />,
      )
      const editBtn = screen.getByTestId('artifact-edit')
      const deleteBtn = screen.getByTestId('artifact-delete')
      // Both buttons should share the same parent container
      expect(editBtn.parentElement).toBe(deleteBtn.parentElement)
    })
  })
})
