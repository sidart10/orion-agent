/**
 * ProjectsSection Component Tests
 * V3 left-sidebar design (TASK-002).
 *
 * Design under test:
 * - Section header = "Projects" label + a create-project ("+") button (NOT a
 *   collapsible "Active Projects" header — that was the pre-V3 design).
 * - Selection = solid gold dot for the selected project, gold-outline dot for
 *   the rest (no underline / font-weight / bounce-class indicators).
 * - Each project is a collapsible GROUP: its own chevron toggles its nested
 *   sessions (per-project), reflected by the row's aria-expanded.
 * - Each project row is wrapped in the shared RowActionsMenu (Rename + Archive
 *   — Pin/Share/Copy link removed 2026-06-02; project Rename now wired via the
 *   `rename_project` IPC, mirroring session inline rename).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import React from 'react'

// ---------------------------------------------------------------------------
// vi.hoisted — mock store factory + shared mock functions
// ---------------------------------------------------------------------------
const { _ms, mockEnterProjectView, mockExitProjectView } = vi.hoisted(() => {
  function _ms<T extends Record<string, unknown>>(d: T) {
    const s = { ...d }
    const fn = vi.fn((selectorOrVoid?: unknown) => {
      if (typeof selectorOrVoid === 'function') {
        return (selectorOrVoid as (state: T) => unknown)(s)
      }
      return s
    }) as ReturnType<typeof vi.fn> & {
      getState: ReturnType<typeof vi.fn>
      setState: ReturnType<typeof vi.fn>
      subscribe: ReturnType<typeof vi.fn>
      destroy: ReturnType<typeof vi.fn>
      _replaceState: (newState: Partial<T>) => void
    }
    fn.getState = vi.fn(() => s)
    fn.setState = vi.fn()
    fn.subscribe = vi.fn(() => vi.fn())
    fn.destroy = vi.fn()
    fn._replaceState = (newState: Partial<T>) => {
      Object.assign(s, newState)
    }
    return fn
  }
  return {
    _ms,
    mockEnterProjectView: vi.fn(),
    mockExitProjectView: vi.fn(),
  }
})

// IPC mock removed — getProjectSessionCounts no longer used by component

// Mock logger
vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

// Mock store — default state, overridden per test via _replaceState
vi.mock('@/stores/projectStore', () => ({
  useProjectStore: _ms({
    allProjects: [] as Array<{
      id: string; name: string; status: string; priority: string;
      path: string; createdAt: string; updatedAt: string
    }>,
    isLoading: false,
    currentProjectId: null as string | null,
    isViewingProjectLanding: false,
    setCurrentProjectId: vi.fn(),
    enterProjectView: mockEnterProjectView,
    exitProjectView: mockExitProjectView,
    loadAllProjects: vi.fn(),
    renameProject: vi.fn(),
    error: null,
  }),
}))

import { useProjectStore } from '@/stores/projectStore'

// Mock project data
const mockProjects = [
  {
    id: 'proj-1',
    name: 'Orion Butler Launch',
    status: 'active' as const,
    priority: 'high' as const,
    path: '/path/to/orion',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-02-01T00:00:00Z',
  },
  {
    id: 'proj-2',
    name: 'Robot Building',
    status: 'active' as const,
    priority: 'medium' as const,
    path: '/path/to/robot',
    createdAt: '2026-01-15T00:00:00Z',
    updatedAt: '2026-02-05T00:00:00Z',
  },
  {
    id: 'proj-3',
    name: 'Orion VC Pitch',
    status: 'active' as const,
    priority: 'low' as const,
    path: '/path/to/pitch',
    createdAt: '2026-01-20T00:00:00Z',
    updatedAt: '2026-02-06T00:00:00Z',
  },
]

// Helper to set project store state before rendering
function setStoreState(overrides: Record<string, unknown>) {
  const store = useProjectStore as unknown as { _replaceState: (s: Record<string, unknown>) => void }
  store._replaceState(overrides)
}

describe('ProjectsSection Component', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // Default: projects loaded, no sessions
    setStoreState({
      allProjects: mockProjects,
      isLoading: false,
      currentProjectId: null,
      isViewingProjectLanding: false,
    })
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  // Lazy import to ensure mocks are in place
  async function renderProjectsSection() {
    const { ProjectsSection } = await import('@/components/sidebar/ProjectsSection')
    return render(<ProjectsSection />)
  }

  describe('Loading States', () => {
    it('shows loading state while projects are loading', async () => {
      setStoreState({ allProjects: [], isLoading: true, currentProjectId: null })
      await renderProjectsSection()
      expect(screen.getByText('Loading projects...')).toBeInTheDocument()
    }, 15_000)

    // Removed: "shows loading state while session counts are loading"
    // Session counts are no longer fetched by this component
  })

  describe('Empty State', () => {
    it('shows empty state when no projects exist', async () => {
      setStoreState({ allProjects: [], isLoading: false })
      await renderProjectsSection()

      await waitFor(() => {
        expect(screen.getByText('No active projects')).toBeInTheDocument()
      })
    })
  })

  describe('Header Design', () => {
    it('displays the "Projects" section label', async () => {
      await renderProjectsSection()

      await waitFor(() => {
        expect(screen.getByText('Projects')).toBeInTheDocument()
      })
    })

    it('has a create-project (+) button', async () => {
      await renderProjectsSection()

      await waitFor(() => {
        const createBtn = screen.getByTestId('create-project-button')
        expect(createBtn).toBeInTheDocument()
        expect(createBtn.tagName).toBe('BUTTON')
      })
    })
  })

  describe('Project List', () => {
    it('displays project names', async () => {
      await renderProjectsSection()

      await waitFor(() => {
        expect(screen.getByText('Orion Butler Launch')).toBeInTheDocument()
        expect(screen.getByText('Robot Building')).toBeInTheDocument()
      })
    })

    it('shows all projects (E1 mitigation: zero-session projects are reachable)', async () => {
      await renderProjectsSection()

      await waitFor(() => {
        expect(screen.getByText('Orion Butler Launch')).toBeInTheDocument()
        expect(screen.getByText('Robot Building')).toBeInTheDocument()
        // E1: Project with no sessions IS shown (for landing page access)
        expect(screen.getByText('Orion VC Pitch')).toBeInTheDocument()
      })
    })
  })

  describe('Selection State - Gold Dot Design', () => {
    it('shows filled gold dot for selected project', async () => {
      setStoreState({
        allProjects: mockProjects,
        isLoading: false,
        currentProjectId: 'proj-1',
      })
      await renderProjectsSection()

      await waitFor(() => {
        const projectButton = screen.getByRole('button', { name: /orion butler launch/i })
        // Selected project should have bg-orion-gold class (filled dot)
        expect(projectButton.querySelector('.bg-orion-gold')).toBeInTheDocument()
      })
    })

    it('shows bordered dot for unselected project', async () => {
      setStoreState({
        allProjects: mockProjects,
        isLoading: false,
        currentProjectId: 'proj-1',
      })
      await renderProjectsSection()

      await waitFor(() => {
        const projectButton = screen.getByRole('button', { name: /robot building/i })
        // Unselected project should have border class (empty dot)
        expect(projectButton.querySelector('.border')).toBeInTheDocument()
      })
    })

    // V3: selection is conveyed by the dot ONLY (gold filled vs gold outline).
    // The pre-V3 name-class indicators (project-underline / font-medium /
    // text-muted-on-name) were removed — see the two dot tests above.
  })

  describe('Project Selection Behavior', () => {
    it('calls enterProjectView when project is clicked', async () => {
      const user = userEvent.setup()
      await renderProjectsSection()

      await waitFor(() => {
        expect(screen.getByText('Orion Butler Launch')).toBeInTheDocument()
      })

      await user.click(screen.getByRole('button', { name: /orion butler launch/i }))

      expect(mockEnterProjectView).toHaveBeenCalledWith('proj-1')
    })

    it('clicking the already-selected project stays in its view (no deselect)', async () => {
      const user = userEvent.setup()
      setStoreState({
        allProjects: mockProjects,
        isLoading: false,
        currentProjectId: 'proj-1',
        isViewingProjectLanding: true,
      })

      await renderProjectsSection()

      await waitFor(() => {
        expect(screen.getByText('Orion Butler Launch')).toBeInTheDocument()
      })

      // V3: re-clicking the selected+viewing project is a no-op (stays put) —
      // it does NOT exit the project view (the pre-V3 deselect was removed).
      await user.click(screen.getByRole('button', { name: /orion butler launch/i }))

      expect(mockExitProjectView).not.toHaveBeenCalled()
    })
  })

  describe('Per-project collapse', () => {
    it('always shows the project rows (no section-level collapse)', async () => {
      await renderProjectsSection()

      await waitFor(() => {
        expect(screen.getByText('Orion Butler Launch')).toBeInTheDocument()
        expect(screen.getByText('Robot Building')).toBeInTheDocument()
      })
    })

    it('each project row toggles its own group via the chevron (aria-expanded)', async () => {
      const user = userEvent.setup()
      await renderProjectsSection()

      await waitFor(() => {
        expect(screen.getByText('Orion Butler Launch')).toBeInTheDocument()
      })

      // No project selected by default → all groups start collapsed.
      const projectButton = screen.getByRole('button', { name: /orion butler launch/i })
      expect(projectButton).toHaveAttribute('aria-expanded', 'false')

      // Clicking the row's own chevron toggles only THAT group open/closed.
      const chevron = screen.getAllByTestId('project-collapse-toggle')[0]
      await user.click(chevron)
      expect(projectButton).toHaveAttribute('aria-expanded', 'true')

      await user.click(chevron)
      expect(projectButton).toHaveAttribute('aria-expanded', 'false')
    })
  })

  // Removed: Event Handling section — project-session-linked listener removed from component
  // Removed: Error Handling section — getProjectSessionCounts IPC call removed from component

  describe('Accessibility', () => {
    it('has an accessible create-project button', async () => {
      await renderProjectsSection()

      await waitFor(() => {
        const createBtn = screen.getByTestId('create-project-button')
        expect(createBtn).toBeInTheDocument()
        expect(createBtn.tagName).toBe('BUTTON')
      })
    })

    it('project items are clickable buttons', async () => {
      await renderProjectsSection()

      await waitFor(() => {
        const projectButton = screen.getByRole('button', { name: /orion butler launch/i })
        expect(projectButton).toBeInTheDocument()
      })
    })

    it('project rows are keyboard-focusable', async () => {
      await renderProjectsSection()

      await waitFor(() => {
        expect(screen.getByText('Orion Butler Launch')).toBeInTheDocument()
      })

      const projectButton = screen.getByRole('button', { name: /orion butler launch/i })
      projectButton.focus()
      expect(projectButton).toHaveFocus()
    })
  })

  // Each project row is wrapped in the shared RowActionsMenu. Post-2026-06-02
  // the project menu is Rename + Archive (stubs removed; project Rename wired).
  describe('RowActionsMenu wrapping', () => {
    it('renders a RowActionsMenu trigger per project row', async () => {
      await renderProjectsSection()
      await waitFor(() => {
        expect(screen.getByText('Orion Butler Launch')).toBeInTheDocument()
      })
      // One "Row actions" trigger per project (3 mock projects).
      expect(
        screen.getAllByRole('button', { name: /row actions/i }),
      ).toHaveLength(mockProjects.length)
    })

    it('project menu shows Pin + Rename + Archive and no removed stubs / Delete', async () => {
      const user = userEvent.setup()
      await renderProjectsSection()
      await waitFor(() => {
        expect(screen.getByText('Orion Butler Launch')).toBeInTheDocument()
      })
      await user.click(
        screen.getAllByRole('button', { name: /row actions/i })[0],
      )
      // Project Rename is now wired (rename_project IPC).
      expect(screen.getByText('Pin')).toBeInTheDocument()
      expect(screen.getByText('Rename')).toBeInTheDocument()
      expect(screen.getByText('Archive')).toBeInTheDocument()
      // Pin re-added with real behavior (Phase 2 Step B); Share/Copy link stay
      // removed, Delete never existed.
      for (const gone of ['Share', 'Copy link', 'Delete']) {
        expect(screen.queryByText(gone)).not.toBeInTheDocument()
      }
    })

    it('clicking Rename swaps the project row for an inline edit input', async () => {
      const user = userEvent.setup()
      await renderProjectsSection()
      await waitFor(() => {
        expect(screen.getByText('Orion Butler Launch')).toBeInTheDocument()
      })
      await user.click(
        screen.getAllByRole('button', { name: /row actions/i })[0],
      )
      await user.click(screen.getByText('Rename'))
      // The first project's row is now an inline text input pre-filled with
      // its current name (InlineSessionRename focuses + selects on mount).
      const input = await screen.findByDisplayValue('Orion Butler Launch')
      expect(input.tagName).toBe('INPUT')
    })
  })
})
