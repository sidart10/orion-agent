/**
 * ProjectAssignMenu Component Tests
 * Phase 3: Project Association UI
 *
 * Tests the dropdown menu for assigning a project to a canvas artifact.
 *
 * @see src/components/gallery/ProjectAssignMenu.tsx
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import React from 'react'

// =============================================================================
// Mock Setup
// =============================================================================

const mockSetArtifactProject = vi.fn().mockResolvedValue(undefined)

vi.mock('@/stores/galleryStore', () => ({
  useGalleryStore: {
    getState: () => ({
      setArtifactProject: mockSetArtifactProject,
    }),
  },
}))

let mockAllProjects: Array<{ id: string; name: string }> = []

vi.mock('@/stores/projectStore', () => ({
  useProjectStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      allProjects: mockAllProjects,
    }),
}))

import { ProjectAssignMenu } from '@/components/gallery/ProjectAssignMenu'

// =============================================================================
// Tests
// =============================================================================

describe('ProjectAssignMenu', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockAllProjects = [
      { id: 'proj_001', name: 'Marketing Campaign' },
      { id: 'proj_002', name: 'Product Launch' },
      { id: 'proj_003', name: 'Q4 Review' },
    ]
  })

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------

  describe('trigger button', () => {
    it('renders a trigger button', () => {
      render(
        <ProjectAssignMenu artifactId="art_001" currentProjectId={null} />
      )

      const trigger = screen.getByTestId('project-assign-trigger')
      expect(trigger).toBeTruthy()
    })

    it('does not show the menu by default', () => {
      render(
        <ProjectAssignMenu artifactId="art_001" currentProjectId={null} />
      )

      expect(screen.queryByTestId('project-assign-menu')).toBeNull()
    })
  })

  // ---------------------------------------------------------------------------
  // Opening the menu
  // ---------------------------------------------------------------------------

  describe('menu open/close', () => {
    it('shows the menu when trigger is clicked', () => {
      render(
        <ProjectAssignMenu artifactId="art_001" currentProjectId={null} />
      )

      fireEvent.click(screen.getByTestId('project-assign-trigger'))

      expect(screen.getByTestId('project-assign-menu')).toBeTruthy()
    })

    it('lists all projects', () => {
      render(
        <ProjectAssignMenu artifactId="art_001" currentProjectId={null} />
      )

      fireEvent.click(screen.getByTestId('project-assign-trigger'))

      expect(screen.getByText('Marketing Campaign')).toBeTruthy()
      expect(screen.getByText('Product Launch')).toBeTruthy()
      expect(screen.getByText('Q4 Review')).toBeTruthy()
    })

    it('shows a "None" option', () => {
      render(
        <ProjectAssignMenu artifactId="art_001" currentProjectId="proj_001" />
      )

      fireEvent.click(screen.getByTestId('project-assign-trigger'))

      expect(screen.getByText('None')).toBeTruthy()
    })
  })

  // ---------------------------------------------------------------------------
  // Current selection indicator
  // ---------------------------------------------------------------------------

  describe('current selection', () => {
    it('shows a check indicator next to the currently assigned project', () => {
      render(
        <ProjectAssignMenu artifactId="art_001" currentProjectId="proj_002" />
      )

      fireEvent.click(screen.getByTestId('project-assign-trigger'))

      // The active project item should have a checkmark indicator
      const activeItem = screen.getByTestId('project-option-proj_002')
      expect(activeItem.textContent).toContain('Product Launch')
      // Check for the check icon (rendered as a child element)
      const checkIcon = activeItem.querySelector('[data-testid="check-icon"]')
      expect(checkIcon).toBeTruthy()
    })

    it('does not show check next to non-assigned projects', () => {
      render(
        <ProjectAssignMenu artifactId="art_001" currentProjectId="proj_002" />
      )

      fireEvent.click(screen.getByTestId('project-assign-trigger'))

      const nonActiveItem = screen.getByTestId('project-option-proj_001')
      const checkIcon = nonActiveItem.querySelector('[data-testid="check-icon"]')
      expect(checkIcon).toBeNull()
    })
  })

  // ---------------------------------------------------------------------------
  // Selection actions
  // ---------------------------------------------------------------------------

  describe('selecting a project', () => {
    it('calls setArtifactProject when a project is selected', () => {
      render(
        <ProjectAssignMenu artifactId="art_001" currentProjectId={null} />
      )

      fireEvent.click(screen.getByTestId('project-assign-trigger'))
      fireEvent.click(screen.getByTestId('project-option-proj_001'))

      expect(mockSetArtifactProject).toHaveBeenCalledWith('art_001', 'proj_001')
    })

    it('calls setArtifactProject with null when "None" is selected', () => {
      render(
        <ProjectAssignMenu artifactId="art_001" currentProjectId="proj_002" />
      )

      fireEvent.click(screen.getByTestId('project-assign-trigger'))
      fireEvent.click(screen.getByTestId('project-option-none'))

      expect(mockSetArtifactProject).toHaveBeenCalledWith('art_001', null)
    })

    it('closes the menu after selection', () => {
      render(
        <ProjectAssignMenu artifactId="art_001" currentProjectId={null} />
      )

      fireEvent.click(screen.getByTestId('project-assign-trigger'))
      expect(screen.getByTestId('project-assign-menu')).toBeTruthy()

      fireEvent.click(screen.getByTestId('project-option-proj_001'))

      expect(screen.queryByTestId('project-assign-menu')).toBeNull()
    })
  })

  // ---------------------------------------------------------------------------
  // Design tokens
  // ---------------------------------------------------------------------------

  describe('design tokens', () => {
    it('menu uses orion-surface background', () => {
      render(
        <ProjectAssignMenu artifactId="art_001" currentProjectId={null} />
      )

      fireEvent.click(screen.getByTestId('project-assign-trigger'))

      const menu = screen.getByTestId('project-assign-menu')
      expect(menu.className).toContain('bg-orion-surface')
    })

    it('menu has no rounded-* classes', () => {
      render(
        <ProjectAssignMenu artifactId="art_001" currentProjectId={null} />
      )

      fireEvent.click(screen.getByTestId('project-assign-trigger'))

      const menu = screen.getByTestId('project-assign-menu')
      expect(menu.className).not.toMatch(/rounded-/)
    })
  })

  // ---------------------------------------------------------------------------
  // Empty state
  // ---------------------------------------------------------------------------

  describe('when no projects exist', () => {
    it('shows empty message when there are no projects', () => {
      mockAllProjects = []

      render(
        <ProjectAssignMenu artifactId="art_001" currentProjectId={null} />
      )

      fireEvent.click(screen.getByTestId('project-assign-trigger'))

      expect(screen.getByText(/no projects/i)).toBeTruthy()
    })
  })
})
