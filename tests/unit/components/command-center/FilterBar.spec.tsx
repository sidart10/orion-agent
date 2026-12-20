/**
 * FilterBar — Editorial pill navigation for time + project filtering
 *
 * Tests for the extracted FilterBar component:
 * - 4 time filter pills render with correct labels
 * - Active pill has gold styling
 * - Click fires onTimeFilterChange
 * - ProjectDropdown visibility based on project count
 * - Filter counts display correctly
 */

import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import React from 'react'
import { FilterBar, type FilterBarProps } from '@/components/command-center/FilterBar'
import type { ParaProject } from '@/db/schema'
import type { TimeFilter } from '@/lib/para/task-filters'

afterEach(cleanup)

// ---------------------------------------------------------------------------
// Factory Helpers
// ---------------------------------------------------------------------------

function makeProject(overrides: Partial<ParaProject> & { id: string; name: string }): ParaProject {
  return {
    slug: overrides.id,
    status: 'active',
    description: null,
    parentArea: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    sourcePath: '/test',
    ...overrides,
  } as ParaProject
}

const defaultCounts: Record<TimeFilter, number> = {
  all: 10,
  today: 3,
  'this-week': 7,
  overdue: 2,
}

function renderFilterBar(overrides: Partial<FilterBarProps> = {}) {
  const props: FilterBarProps = {
    timeFilter: 'all',
    onTimeFilterChange: vi.fn(),
    projectFilter: 'all',
    onProjectFilterChange: vi.fn(),
    projects: [
      makeProject({ id: 'p1', name: 'Alpha' }),
      makeProject({ id: 'p2', name: 'Beta' }),
    ],
    counts: defaultCounts,
    ...overrides,
  }
  return { ...render(<FilterBar {...props} />), props }
}

// ---------------------------------------------------------------------------
// Time filter pills
// ---------------------------------------------------------------------------

describe('FilterBar', () => {
  describe('time filter pills', () => {
    it('renders all 4 time filter pills', () => {
      renderFilterBar()
      expect(screen.getByTestId('filter-today')).toBeDefined()
      expect(screen.getByTestId('filter-this-week')).toBeDefined()
      expect(screen.getByTestId('filter-all')).toBeDefined()
      expect(screen.getByTestId('filter-overdue')).toBeDefined()
    })

    it('renders correct labels', () => {
      renderFilterBar()
      expect(screen.getByTestId('filter-today').textContent).toContain('Today')
      expect(screen.getByTestId('filter-this-week').textContent).toContain('This Week')
      expect(screen.getByTestId('filter-all').textContent).toContain('All')
      expect(screen.getByTestId('filter-overdue').textContent).toContain('Overdue')
    })

    it('applies gold styling to the active pill', () => {
      renderFilterBar({ timeFilter: 'today' })
      const todayPill = screen.getByTestId('filter-today')
      expect(todayPill.className).toContain('text-orion-gold')
      expect(todayPill.className).toContain('border-orion-gold')
    })

    it('does not apply gold styling to inactive pills', () => {
      renderFilterBar({ timeFilter: 'today' })
      const allPill = screen.getByTestId('filter-all')
      expect(allPill.className).not.toContain('text-orion-gold')
      expect(allPill.className).toContain('text-orion-fg-muted')
    })

    it('fires onTimeFilterChange when a pill is clicked', () => {
      const onTimeFilterChange = vi.fn()
      renderFilterBar({ timeFilter: 'all', onTimeFilterChange })

      fireEvent.click(screen.getByTestId('filter-today'))
      expect(onTimeFilterChange).toHaveBeenCalledOnce()
      expect(onTimeFilterChange).toHaveBeenCalledWith('today')
    })

    it('fires onTimeFilterChange with correct value for each pill', () => {
      const onTimeFilterChange = vi.fn()
      renderFilterBar({ timeFilter: 'all', onTimeFilterChange })

      fireEvent.click(screen.getByTestId('filter-this-week'))
      expect(onTimeFilterChange).toHaveBeenCalledWith('this-week')

      fireEvent.click(screen.getByTestId('filter-overdue'))
      expect(onTimeFilterChange).toHaveBeenCalledWith('overdue')
    })
  })

  // ── Filter counts ───────────────────────────────────────────────────

  describe('filter counts', () => {
    it('displays correct counts next to each pill', () => {
      renderFilterBar({ counts: { all: 15, today: 4, 'this-week': 9, overdue: 1 } })

      expect(screen.getByTestId('filter-all').textContent).toContain('15')
      expect(screen.getByTestId('filter-today').textContent).toContain('4')
      expect(screen.getByTestId('filter-this-week').textContent).toContain('9')
      expect(screen.getByTestId('filter-overdue').textContent).toContain('1')
    })

    it('displays zero counts', () => {
      renderFilterBar({ counts: { all: 0, today: 0, 'this-week': 0, overdue: 0 } })

      expect(screen.getByTestId('filter-all').textContent).toContain('0')
      expect(screen.getByTestId('filter-today').textContent).toContain('0')
    })
  })

  // ── ProjectDropdown visibility ──────────────────────────────────────

  describe('project dropdown visibility', () => {
    it('renders ProjectDropdown when projects.length > 1', () => {
      renderFilterBar({
        projects: [
          makeProject({ id: 'p1', name: 'Alpha' }),
          makeProject({ id: 'p2', name: 'Beta' }),
        ],
      })
      expect(screen.getByTestId('project-filter')).toBeDefined()
    })

    it('hides ProjectDropdown when projects.length <= 1', () => {
      renderFilterBar({
        projects: [makeProject({ id: 'p1', name: 'Solo Project' })],
      })
      expect(screen.queryByTestId('project-filter')).toBeNull()
    })

    it('hides ProjectDropdown when projects is empty', () => {
      renderFilterBar({ projects: [] })
      expect(screen.queryByTestId('project-filter')).toBeNull()
    })

    it('shows "All Projects" as default label when projectFilter is "all"', () => {
      renderFilterBar({ projectFilter: 'all' })
      const filterButton = screen.getByTestId('project-filter')
      expect(filterButton.textContent).toContain('All Projects')
    })

    it('shows project name when a specific project is selected', () => {
      renderFilterBar({
        projectFilter: 'p1',
        projects: [
          makeProject({ id: 'p1', name: 'Alpha' }),
          makeProject({ id: 'p2', name: 'Beta' }),
        ],
      })
      const filterButton = screen.getByTestId('project-filter')
      expect(filterButton.textContent).toContain('Alpha')
    })
  })

  // ── ProjectDropdown interaction ─────────────────────────────────────

  describe('project dropdown interaction', () => {
    it('opens dropdown menu on click', () => {
      renderFilterBar()
      expect(screen.queryByTestId('project-filter-menu')).toBeNull()

      fireEvent.click(screen.getByTestId('project-filter'))
      expect(screen.getByTestId('project-filter-menu')).toBeDefined()
    })

    it('dropdown menu shows "All Projects" and individual projects', () => {
      renderFilterBar({
        projects: [
          makeProject({ id: 'p1', name: 'Alpha' }),
          makeProject({ id: 'p2', name: 'Beta' }),
        ],
      })

      fireEvent.click(screen.getByTestId('project-filter'))
      const menu = screen.getByTestId('project-filter-menu')
      expect(menu.textContent).toContain('All Projects')
      expect(menu.textContent).toContain('Alpha')
      expect(menu.textContent).toContain('Beta')
    })

    it('fires onProjectFilterChange when a project is selected', () => {
      const onProjectFilterChange = vi.fn()
      renderFilterBar({
        onProjectFilterChange,
        projects: [
          makeProject({ id: 'p1', name: 'Alpha' }),
          makeProject({ id: 'p2', name: 'Beta' }),
        ],
      })

      fireEvent.click(screen.getByTestId('project-filter'))
      // Click "Beta" in the dropdown
      const menuButtons = screen.getByTestId('project-filter-menu').querySelectorAll('button')
      // menuButtons[0] = "All Projects", menuButtons[1] = "Alpha", menuButtons[2] = "Beta"
      fireEvent.click(menuButtons[2])
      expect(onProjectFilterChange).toHaveBeenCalledWith('p2')
    })
  })
})
