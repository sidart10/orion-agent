/**
 * ProjectContextSidebar Component Tests
 *
 * Right sidebar on project landing pages. After the FILES-card removal the rail
 * is two cards: PROJECT vitals (Tasks / Active / Resources) and RESOURCES.
 * - Renders the Resources child (and NO file tree)
 * - Passes projectId + onResourcesChanged to Resources
 * - Renders the vitals labels
 * - Returns null when isCollapsed is true
 * - Renders aside with correct border and width classes
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ProjectContextSidebar } from '@/components/project/ProjectContextSidebar'

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock('@/components/project/ProjectResources', () => ({
  ProjectResources: ({
    projectId,
    onResourcesChanged,
  }: {
    projectId: string
    onResourcesChanged?: () => void
  }) => (
    <div
      data-testid="project-resources"
      data-id={projectId}
      data-has-callback={onResourcesChanged ? '1' : '0'}
    />
  ),
}))

vi.mock('@/lib/para/queries/tasks', () => ({
  getTasksByProject: vi.fn(async () => []),
}))

vi.mock('@/lib/para/queries/relations', () => ({
  getResourcesForProject: vi.fn(async () => []),
}))

vi.mock('@/lib/utils', () => ({
  cn: (...args: unknown[]) => args.filter(Boolean).join(' '),
}))

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('ProjectContextSidebar', () => {
  const defaultProps = { projectId: 'proj_abc' }

  it('renders the Resources child and NO file tree', () => {
    render(<ProjectContextSidebar {...defaultProps} />)
    expect(screen.getByTestId('project-resources')).toBeTruthy()
    expect(screen.queryByTestId('project-file-tree')).toBeNull()
  })

  it('passes projectId and an onResourcesChanged callback to Resources', () => {
    render(<ProjectContextSidebar {...defaultProps} />)
    const res = screen.getByTestId('project-resources')
    expect(res.getAttribute('data-id')).toBe('proj_abc')
    expect(res.getAttribute('data-has-callback')).toBe('1')
  })

  it('renders the PROJECT vitals labels (Tasks / Active / Resources)', () => {
    render(<ProjectContextSidebar {...defaultProps} />)
    expect(screen.getByText('Tasks')).toBeTruthy()
    expect(screen.getByText('Active')).toBeTruthy()
    // "Resources" appears as both a vital label and the RESOURCES card label.
    expect(screen.getAllByText('Resources').length).toBeGreaterThan(0)
  })

  it('returns null when isCollapsed is true', () => {
    const { container } = render(<ProjectContextSidebar {...defaultProps} isCollapsed />)
    expect(container.innerHTML).toBe('')
  })

  it('renders aside with border-l and w-context classes', () => {
    const { container } = render(<ProjectContextSidebar {...defaultProps} />)
    const aside = container.querySelector('aside')
    expect(aside).toBeTruthy()
    expect(aside?.className).toContain('border-l')
    expect(aside?.className).toContain('w-context')
  })
})
