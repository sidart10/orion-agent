/**
 * ArtifactCard — Project Badge Tests
 * Phase 3: Project Association UI
 *
 * Tests that ArtifactCard displays project name badge and
 * ProjectAssignMenu trigger when artifact has a projectId.
 *
 * @see src/components/gallery/ArtifactCard.tsx
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import React from 'react'
import { ArtifactCard } from '@/components/gallery/ArtifactCard'
import type { CanvasArtifact } from '@/db/schema/canvasArtifacts'

// =============================================================================
// Mock Setup
// =============================================================================

const mockOpenAsApp = vi.fn()
const mockRemoveArtifact = vi.fn()
const mockSetArtifactProject = vi.fn().mockResolvedValue(undefined)

vi.mock('@/stores/galleryStore', () => ({
  useGalleryStore: Object.assign(
    (selector: (s: Record<string, unknown>) => unknown) =>
      selector({
        // No selector use in current component, but future-proof
      }),
    {
      getState: () => ({
        openAsApp: mockOpenAsApp,
        removeArtifact: mockRemoveArtifact,
        setArtifactProject: mockSetArtifactProject,
      }),
    }
  ),
}))

let mockAllProjects: Array<{ id: string; name: string }> = []

vi.mock('@/stores/projectStore', () => ({
  useProjectStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      allProjects: mockAllProjects,
    }),
}))

// Mock ProjectAssignMenu to avoid nested component complexity
vi.mock('@/components/gallery/ProjectAssignMenu', () => ({
  ProjectAssignMenu: ({ artifactId, currentProjectId }: { artifactId: string; currentProjectId: string | null }) => (
    <div data-testid="project-assign-menu-mock" data-artifact-id={artifactId} data-project-id={currentProjectId} />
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
    description: 'Weekly metrics overview',
    spec: '{"version":1,"root":{"type":"Chart"}}',
    thumbnail: null,
    tags: 'sales,dashboard',
    projectId: null,
    sourceConversationId: null,
    isArchived: 0,
    createdAt: '2026-03-14T12:00:00.000Z',
    updatedAt: '2026-03-14T12:00:00.000Z',
    ...overrides,
  }
}

// =============================================================================
// Tests
// =============================================================================

describe('ArtifactCard — project badge', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.setSystemTime(new Date(NOW_MS))
    mockAllProjects = [
      { id: 'proj_abc', name: 'Marketing Campaign' },
      { id: 'proj_def', name: 'Product Launch' },
    ]
  })

  it('shows project name badge when artifact has a projectId', () => {
    render(<ArtifactCard artifact={makeArtifact({ projectId: 'proj_abc' })} />)

    expect(screen.getByText('Marketing Campaign')).toBeTruthy()
  })

  it('does not show project badge when projectId is null', () => {
    render(<ArtifactCard artifact={makeArtifact({ projectId: null })} />)

    expect(screen.queryByText('Marketing Campaign')).toBeNull()
    expect(screen.queryByText('Product Launch')).toBeNull()
  })

  it('project badge has correct styling tokens', () => {
    render(<ArtifactCard artifact={makeArtifact({ projectId: 'proj_abc' })} />)

    const badge = screen.getByText('Marketing Campaign')
    expect(badge.className).toContain('text-orion-gold')
    expect(badge.className).toContain('uppercase')
    expect(badge.className).toContain('tracking-wider')
  })

  it('renders ProjectAssignMenu with correct props', () => {
    render(<ArtifactCard artifact={makeArtifact({ id: 'art_xyz', projectId: 'proj_def' })} />)

    const menuMock = screen.getByTestId('project-assign-menu-mock')
    expect(menuMock.getAttribute('data-artifact-id')).toBe('art_xyz')
    expect(menuMock.getAttribute('data-project-id')).toBe('proj_def')
  })
})
