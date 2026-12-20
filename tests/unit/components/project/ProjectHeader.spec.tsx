/**
 * ProjectHeader Component Tests
 *
 * The hero was rebuilt into a slim, DISPLAY-ONLY header (TASK-001 subtask 6):
 * Breadcrumbs → Cardo serif h1 → description → derived count-chips (+ a
 * ProgressFill when project.progress is set) → ProvenanceCaption, with a kebab
 * menu linking to the Settings tab.
 *
 * It has NO inline name/description editing, NO status/priority/owner/date
 * dropdowns, and NO ProgressCircle stats row — those moved to the Settings tab.
 * These tests assert the current surface and guard against the deleted behavior.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { ProjectHeader } from '@/components/project/ProjectHeader'
import type { ParaProject } from '@/db/schema'
import type { ProjectSummary } from '@/lib/para/queries/aggregates'

// ---------------------------------------------------------------------------
// Mock the project store — capture setActiveTab (kebab → Settings navigation)
// ---------------------------------------------------------------------------

const mockSetActiveTab = vi.fn()

vi.mock('@/stores/projectStore', () => ({
  useProjectStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ activeTab: 'home', setActiveTab: mockSetActiveTab }),
}))

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeProject(overrides: Partial<ParaProject> = {}): ParaProject {
  return {
    id: 'proj_test1',
    name: 'Test Project',
    status: 'active' as const,
    priority: 'medium' as const,
    deadline: '2026-04-15',
    areaId: 'area_biz',
    path: '/mock/path/Projects/test-project',
    metadata: null,
    description: 'A test project description',
    tags: null,
    owner: 'Alice',
    goal: 'Ship v1',
    startDate: '2026-03-01',
    estimatedCompletion: null,
    progress: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-03-13T00:00:00Z',
    heartbeatCadence: null,
    fileMtime: null,
    syncedAt: null,
    externalPath: null,
    externalType: null,
    kind: null,
    ...overrides,
  }
}

// `summary` is accepted by the header but display-only — kept here as a valid
// fixture (correct camelCase ParaResource fields) so the prop contract is exercised.
function makeSummary(overrides: Partial<ProjectSummary> = {}): ProjectSummary {
  return {
    project: makeProject(),
    area: {
      id: 'area_biz',
      name: 'Business',
      status: 'active' as const,
      reviewCadence: null,
      path: '/mock',
      metadata: null,
      createdAt: '',
      updatedAt: '',
      heartbeatCadence: null,
      description: null,
      tags: null,
      responsibility: null,
      goals: null,
      fileMtime: null,
      syncedAt: null,
    },
    resources: [
      {
        id: 'r1',
        name: 'R1',
        status: 'active' as const,
        category: null,
        path: '',
        metadata: null,
        createdAt: '',
        updatedAt: '',
        description: null,
        tags: null,
        type: null,
        sourceUrl: null,
        fileMtime: null,
        syncedAt: null,
      },
    ],
    conversationCount: 8,
    pendingInboxItems: [],
    ...overrides,
  }
}

const defaultTaskStats = { total: 12, completed: 7 }

/** Returns the outer CountChip span for a given label ("tasks" | "files" | "sessions"). */
function chipFor(label: string): HTMLElement {
  return screen.getByText(label).parentElement as HTMLElement
}

describe('ProjectHeader', () => {
  beforeEach(() => {
    mockSetActiveTab.mockReset()
  })

  // =========================================================================
  // Breadcrumbs
  // =========================================================================

  describe('breadcrumbs', () => {
    it('renders a "Projects / <name>" crumb trail', () => {
      render(<ProjectHeader project={makeProject({ name: 'Alpha' })} taskStats={defaultTaskStats} />)
      const nav = screen.getByRole('navigation', { name: 'Breadcrumb' })
      expect(within(nav).getByText('Projects')).toBeTruthy()
      expect(within(nav).getByText('Alpha')).toBeTruthy()
    })
  })

  // =========================================================================
  // Title (serif h1, display-only)
  // =========================================================================

  describe('title', () => {
    it('renders the project name as a serif h1', () => {
      render(<ProjectHeader project={makeProject({ name: 'Alpha Project' })} taskStats={defaultTaskStats} />)
      const heading = screen.getByRole('heading', { level: 1 })
      expect(heading.textContent).toBe('Alpha Project')
      expect(heading.tagName).toBe('H1')
      expect(heading.classList.contains('font-serif')).toBe(true)
    })

    it('uses orion-fg for the heading text', () => {
      render(<ProjectHeader project={makeProject()} taskStats={defaultTaskStats} />)
      const heading = screen.getByRole('heading', { level: 1 })
      expect(heading.classList.contains('text-orion-fg')).toBe(true)
    })

    it('does NOT switch to an input when the name is clicked (no inline edit)', () => {
      render(<ProjectHeader project={makeProject({ name: 'Static Name' })} taskStats={defaultTaskStats} />)
      fireEvent.click(screen.getByRole('heading', { level: 1 }))
      expect(screen.queryByRole('textbox')).toBeNull()
      expect(screen.queryByDisplayValue('Static Name')).toBeNull()
    })
  })

  // =========================================================================
  // Description
  // =========================================================================

  describe('description', () => {
    it('renders the description text in muted base-lg', () => {
      render(<ProjectHeader project={makeProject({ description: 'Build the thing' })} taskStats={defaultTaskStats} />)
      const desc = screen.getByText('Build the thing')
      expect(desc.tagName).toBe('P')
      expect(desc.classList.contains('text-orion-fg-muted')).toBe(true)
    })

    it('falls back to metadata JSON for the description', () => {
      render(
        <ProjectHeader
          project={makeProject({ description: null, metadata: JSON.stringify({ description: 'From metadata' }) })}
          taskStats={defaultTaskStats}
        />
      )
      expect(screen.getByText('From metadata')).toBeTruthy()
    })

    it('renders no description (and no placeholder) when none exists', () => {
      render(
        <ProjectHeader
          project={makeProject({ description: null, metadata: null })}
          taskStats={defaultTaskStats}
        />
      )
      expect(screen.queryByText('A test project description')).toBeNull()
      // The deleted editable header showed an "Add a description..." placeholder.
      expect(screen.queryByText(/Add a description/)).toBeNull()
    })
  })

  // =========================================================================
  // Derived count-chips (gate-on-real-data)
  // =========================================================================

  describe('count chips', () => {
    it('always renders the tasks chip from taskStats.total', () => {
      render(<ProjectHeader project={makeProject()} taskStats={{ total: 12, completed: 7 }} />)
      const tasks = chipFor('tasks')
      expect(tasks.textContent).toContain('12')
    })

    it('renders the files chip only when fileCount is provided', () => {
      const { rerender } = render(<ProjectHeader project={makeProject()} taskStats={defaultTaskStats} />)
      expect(screen.queryByText('files')).toBeNull()

      rerender(<ProjectHeader project={makeProject()} taskStats={defaultTaskStats} fileCount={5} />)
      expect(chipFor('files').textContent).toContain('5')
    })

    it('renders the sessions chip only when sessionCount is provided', () => {
      const { rerender } = render(<ProjectHeader project={makeProject()} taskStats={defaultTaskStats} />)
      expect(screen.queryByText('sessions')).toBeNull()

      rerender(<ProjectHeader project={makeProject()} taskStats={defaultTaskStats} sessionCount={8} />)
      expect(chipFor('sessions').textContent).toContain('8')
    })

    it('does NOT render a ProgressCircle / percentage stats row', () => {
      render(<ProjectHeader project={makeProject()} taskStats={{ total: 20, completed: 10 }} />)
      // The deleted stats row rendered "20 Tasks" + a "50%" ProgressCircle.
      expect(screen.queryByText(/20 Tasks/)).toBeNull()
      expect(screen.queryByText(/50%/)).toBeNull()
    })
  })

  // =========================================================================
  // ProgressFill (TASK-004 — present only when project.progress is a number)
  // =========================================================================

  describe('progress fill', () => {
    it('renders a progressbar when project.progress is a number', () => {
      render(<ProjectHeader project={makeProject({ progress: 40 })} taskStats={defaultTaskStats} />)
      const bar = screen.getByRole('progressbar')
      expect(bar.getAttribute('aria-valuenow')).toBe('40')
      expect(screen.getByText('40%')).toBeTruthy()
    })

    it('renders the progressbar at 0 when progress is 0', () => {
      render(<ProjectHeader project={makeProject({ progress: 0 })} taskStats={defaultTaskStats} />)
      const bar = screen.getByRole('progressbar')
      expect(bar.getAttribute('aria-valuenow')).toBe('0')
    })

    it('renders no progressbar when project.progress is null', () => {
      render(<ProjectHeader project={makeProject({ progress: null })} taskStats={defaultTaskStats} />)
      expect(screen.queryByRole('progressbar')).toBeNull()
    })
  })

  // =========================================================================
  // Provenance caption (widget-without-provenance gate)
  // =========================================================================

  describe('provenance caption', () => {
    it('discloses the tasks source by default', () => {
      render(<ProjectHeader project={makeProject()} taskStats={defaultTaskStats} />)
      const caption = screen.getByText(/^Based on/)
      expect(caption.tagName).toBe('P')
      expect(caption.textContent).toContain("this project's tasks")
    })

    it('appends file and session sources when those counts are provided', () => {
      render(
        <ProjectHeader project={makeProject()} taskStats={defaultTaskStats} fileCount={5} sessionCount={8} />
      )
      const caption = screen.getByText(/^Based on/)
      expect(caption.textContent).toContain('project files')
      expect(caption.textContent).toContain('linked sessions')
    })
  })

  // =========================================================================
  // Kebab → Settings menu (no CTA in the hero)
  // =========================================================================

  describe('actions menu', () => {
    it('renders the kebab button collapsed by default', () => {
      render(<ProjectHeader project={makeProject()} taskStats={defaultTaskStats} />)
      const kebab = screen.getByRole('button', { name: 'Project actions' })
      expect(kebab.getAttribute('aria-haspopup')).toBe('menu')
      expect(kebab.getAttribute('aria-expanded')).toBe('false')
      expect(screen.queryByRole('menu')).toBeNull()
    })

    it('opens the menu on click and exposes a settings item', () => {
      render(<ProjectHeader project={makeProject()} taskStats={defaultTaskStats} />)
      fireEvent.click(screen.getByRole('button', { name: 'Project actions' }))

      const menu = screen.getByRole('menu')
      expect(menu).toBeTruthy()
      expect(within(menu).getByText(/Project settings/)).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Project actions' }).getAttribute('aria-expanded')).toBe('true')
    })

    it('navigates to the Settings tab when the settings item is clicked', () => {
      render(<ProjectHeader project={makeProject()} taskStats={defaultTaskStats} />)
      fireEvent.click(screen.getByRole('button', { name: 'Project actions' }))
      fireEvent.click(screen.getByText(/Project settings/))

      expect(mockSetActiveTab).toHaveBeenCalledWith('settings')
    })

    it('does NOT render status / priority / owner dropdown chips', () => {
      render(
        <ProjectHeader
          project={makeProject({ status: 'active', priority: 'high', owner: 'Alice' })}
          summary={makeSummary()}
          taskStats={defaultTaskStats}
        />
      )
      // Deleted editable metadata chips.
      expect(screen.queryByText('Active')).toBeNull()
      expect(screen.queryByText('High')).toBeNull()
      expect(screen.queryByText('Owner')).toBeNull()
    })
  })
})
