/**
 * ArtifactCard Visual Polish Tests (Phase 4)
 *
 * Tests the card visual enhancements:
 * - Larger thumbnail area (aspect-[4/3])
 * - HTML artifact preview fallback
 * - Description preview (line-clamp-1)
 * - Hover border highlight (border-orion-gold/30)
 *
 * @see src/components/gallery/ArtifactCard.tsx
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ArtifactCard } from '@/components/gallery/ArtifactCard'
import type { CanvasArtifact } from '@/db/schema/canvasArtifacts'

// =============================================================================
// Mock Setup
// =============================================================================

const mockOpenAsApp = vi.fn()
const mockRemoveArtifact = vi.fn()

vi.mock('@/stores/galleryStore', () => ({
  useGalleryStore: {
    getState: () => ({
      openAsApp: mockOpenAsApp,
      removeArtifact: mockRemoveArtifact,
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

vi.mock('@/components/gallery/ArtifactThumbnail', () => ({
  ArtifactThumbnail: ({ html, title }: { html: string; title: string }) => (
    <div data-testid="artifact-thumbnail" data-html={html}>{title}</div>
  ),
}))

// =============================================================================
// Test Data
// =============================================================================

const NOW_MS = new Date('2026-03-14T12:00:00.000Z').getTime()

function makeArtifact(overrides: Partial<CanvasArtifact> = {}): CanvasArtifact {
  return {
    id: 'art_test001',
    name: 'Sales Dashboard',
    description: 'Weekly metrics overview for the sales team',
    spec: '<main>Sales dashboard</main>',
    thumbnail: null,
    tags: 'sales,dashboard',
    projectId: null,
    sourceConversationId: null,
    isArchived: 0,
    createdAt: '2026-03-14T10:00:00.000Z',
    updatedAt: '2026-03-14T10:00:00.000Z',
    ...overrides,
  }
}

// =============================================================================
// Tests
// =============================================================================

describe('ArtifactCard Visual Polish (Phase 4)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.setSystemTime(new Date(NOW_MS))
  })

  // ---------------------------------------------------------------------------
  // Thumbnail area
  // ---------------------------------------------------------------------------

  describe('Thumbnail area', () => {
    it('uses aspect-[4/3] for thumbnail area', () => {
      render(<ArtifactCard artifact={makeArtifact()} />)
      const card = screen.getByTestId('artifact-card')
      // The thumbnail container should have aspect-[4/3]
      const thumbnailArea = card.querySelector('[class*="aspect-"]')
      expect(thumbnailArea).toBeTruthy()
      expect(thumbnailArea!.className).toContain('aspect-[4/3]')
      expect(thumbnailArea!.className).not.toContain('aspect-video')
    })
  })

  // ---------------------------------------------------------------------------
  // HTML preview
  // ---------------------------------------------------------------------------

  describe('HTML preview', () => {
    it('passes saved HTML to the artifact thumbnail', () => {
      const artifact = makeArtifact({
        thumbnail: null,
        spec: '<main>Dashboard</main>',
      })
      render(<ArtifactCard artifact={artifact} />)
      expect(screen.getByTestId('artifact-thumbnail')).toHaveAttribute(
        'data-html',
        '<main>Dashboard</main>',
      )
    })
  })

  // ---------------------------------------------------------------------------
  // Description preview
  // ---------------------------------------------------------------------------

  describe('Description preview', () => {
    it('shows description when available', () => {
      render(<ArtifactCard artifact={makeArtifact({ description: 'Weekly metrics overview' })} />)
      expect(screen.getByText('Weekly metrics overview')).toBeInTheDocument()
    })

    it('does not render description element when description is null', () => {
      render(<ArtifactCard artifact={makeArtifact({ description: null })} />)
      // Should NOT have a description paragraph
      const card = screen.getByTestId('artifact-card')
      const descEl = card.querySelector('[data-testid="artifact-description"]')
      expect(descEl).toBeNull()
    })

    it('description has line-clamp-1 for truncation', () => {
      render(
        <ArtifactCard
          artifact={makeArtifact({
            description: 'A very long description that should be truncated to a single line',
          })}
        />
      )
      const descEl = screen.getByTestId('artifact-description')
      expect(descEl.className).toContain('line-clamp-1')
    })
  })

  // ---------------------------------------------------------------------------
  // Card hover
  // ---------------------------------------------------------------------------

  describe('Card hover', () => {
    it('has hover:border-orion-gold/30 class', () => {
      render(<ArtifactCard artifact={makeArtifact()} />)
      const card = screen.getByTestId('artifact-card')
      expect(card.className).toContain('hover:border-orion-gold/30')
    })
  })

  // ---------------------------------------------------------------------------
  // Design token compliance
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
})
