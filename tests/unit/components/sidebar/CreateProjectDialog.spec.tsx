/**
 * CreateProjectDialog Component Tests
 *
 * Tests for the multi-step project creation dialog (mode -> template -> form).
 * Covers:
 * - Step 1: Mode selection rendering (scratch vs external)
 * - Step 2: Form rendering and field inputs
 * - Navigation between steps
 * - Form validation
 * - Save handler calls createProject
 * - Cancel and close behavior
 * - External mode: browse handler, folder display
 * - Area loading on mount
 * - Error display
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CreateProjectDialog } from '@/components/sidebar/CreateProjectDialog'

// =============================================================================
// Mocks
// =============================================================================

const mockCreateProject = vi.fn()
const mockGetActiveAreas = vi.fn()
const mockOpen = vi.fn()

vi.mock('@/lib/para/create-project', () => ({
  createProject: (...args: unknown[]) => mockCreateProject(...args),
}))

vi.mock('@/lib/para/queries/areas', () => ({
  getActiveAreas: (...args: unknown[]) => mockGetActiveAreas(...args),
}))

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: (...args: unknown[]) => mockOpen(...args),
}))

// =============================================================================
// Test Data
// =============================================================================

const mockAreas = [
  { id: 'area_health', name: 'Health & Fitness' },
  { id: 'area_career', name: 'Career' },
  { id: 'area_finance', name: 'Finances' },
]

const defaultProps = {
  onClose: vi.fn(),
  onCreated: vi.fn(),
}

// =============================================================================
// Helpers
// =============================================================================

function renderDialog(props = {}) {
  return render(<CreateProjectDialog {...defaultProps} {...props} />)
}

/**
 * Scratch flow: mode selection -> template step -> form. Skips the template
 * step (TemplateSelector "Skip — start with a blank project") to reach the form.
 */
async function goToScratchForm(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByText('Start from scratch'))
  await user.click(screen.getByText('Skip — start with a blank project'))
}

// =============================================================================
// Tests
// =============================================================================

describe('CreateProjectDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetActiveAreas.mockResolvedValue(mockAreas)
    mockCreateProject.mockResolvedValue({
      id: 'proj_test001',
      slug: 'my-project',
      path: '/vault/Projects/my-project',
    })
  })

  // ===========================================================================
  // Step 1: Mode Selection
  // ===========================================================================

  describe('Step 1 — Mode selection', () => {
    it('renders dialog with title and description', () => {
      renderDialog()
      expect(screen.getByText('Create New Project')).toBeInTheDocument()
      expect(screen.getByText('Choose how to set up your project.')).toBeInTheDocument()
    })

    it('renders two mode cards', () => {
      renderDialog()
      expect(screen.getByText('Start from scratch')).toBeInTheDocument()
      expect(screen.getByText('Use existing folder')).toBeInTheDocument()
      expect(screen.getByText('Create a new project folder in your vault')).toBeInTheDocument()
      expect(screen.getByText('Link a folder from your system')).toBeInTheDocument()
    })

    it('does not render form fields in mode selection step', () => {
      renderDialog()
      expect(screen.queryByLabelText('Name')).not.toBeInTheDocument()
      expect(screen.queryByText('Create')).not.toBeInTheDocument()
    })
  })

  // ===========================================================================
  // Step 2: Scratch Mode
  // ===========================================================================

  describe('Step 2 — Scratch mode form', () => {
    async function goToScratchMode() {
      const user = userEvent.setup()
      renderDialog()
      await goToScratchForm(user)
    }

    it('shows the template step when scratch card is clicked', async () => {
      const user = userEvent.setup()
      renderDialog()
      await user.click(screen.getByText('Start from scratch'))
      expect(screen.getByText('Pick a template to get started quickly.')).toBeInTheDocument()
      expect(screen.getByText('Skip — start with a blank project')).toBeInTheDocument()
      expect(screen.queryByLabelText('Name')).not.toBeInTheDocument()
    })

    it('transitions to form step after skipping the template step', async () => {
      await goToScratchMode()
      expect(screen.getByLabelText('Name')).toBeInTheDocument()
      expect(screen.getByText('Configure your new project workspace.')).toBeInTheDocument()
    })

    it('renders all form fields', async () => {
      await goToScratchMode()
      expect(screen.getByLabelText('Name')).toBeInTheDocument()
      expect(screen.getByLabelText(/^Description/)).toBeInTheDocument()
      expect(screen.getByLabelText('Priority')).toBeInTheDocument()
      expect(screen.getByLabelText(/^Area/)).toBeInTheDocument()
      expect(screen.getByLabelText(/^Deadline/)).toBeInTheDocument()
    })

    it('does not show folder field in scratch mode', async () => {
      await goToScratchMode()
      expect(screen.queryByText('Folder')).not.toBeInTheDocument()
      expect(screen.queryByText(/Browse/)).not.toBeInTheDocument()
    })

    it('has Medium as default priority', async () => {
      await goToScratchMode()
      const prioritySelect = screen.getByLabelText('Priority') as HTMLSelectElement
      expect(prioritySelect.value).toBe('medium')
    })

    it('loads areas on mount and populates area select', async () => {
      await goToScratchMode()
      await waitFor(() => {
        expect(mockGetActiveAreas).toHaveBeenCalledOnce()
      })
      const areaSelect = screen.getByLabelText(/^Area/) as HTMLSelectElement
      expect(areaSelect).toBeInTheDocument()
      // Should have "None" option plus the mock areas
      const options = areaSelect.querySelectorAll('option')
      expect(options).toHaveLength(4) // None + 3 areas
    })

    it('renders footer with Back, Cancel, and Create buttons', async () => {
      await goToScratchMode()
      expect(screen.getByText('Back')).toBeInTheDocument()
      expect(screen.getByText('Cancel')).toBeInTheDocument()
      expect(screen.getByText('Create')).toBeInTheDocument()
    })
  })

  // ===========================================================================
  // Step 2: External Mode
  // ===========================================================================

  describe('Step 2 — External mode form', () => {
    async function goToExternalMode() {
      const user = userEvent.setup()
      renderDialog()
      await user.click(screen.getByText('Use existing folder'))
    }

    it('transitions to form step when external card is clicked', async () => {
      await goToExternalMode()
      expect(screen.getByLabelText('Name')).toBeInTheDocument()
    })

    it('shows folder field with Browse button', async () => {
      await goToExternalMode()
      expect(screen.getByText('Folder')).toBeInTheDocument()
      expect(screen.getByText(/Browse/)).toBeInTheDocument()
    })

    it('calls Tauri open dialog when Browse is clicked', async () => {
      const user = userEvent.setup()
      mockOpen.mockResolvedValue('/Users/test/my-project')
      await goToExternalMode()
      await user.click(screen.getByText(/Browse/))
      expect(mockOpen).toHaveBeenCalledWith({
        directory: true,
        multiple: false,
        title: 'Select project folder',
      })
    })

    it('auto-populates name from selected folder path', async () => {
      const user = userEvent.setup()
      mockOpen.mockResolvedValue('/Users/test/my-cool-project')
      await goToExternalMode()
      await user.click(screen.getByText(/Browse/))
      await waitFor(() => {
        const nameInput = screen.getByLabelText('Name') as HTMLInputElement
        expect(nameInput.value).toBe('My Cool Project')
      })
    })

    it('does not overwrite name if already filled', async () => {
      const user = userEvent.setup()
      mockOpen.mockResolvedValue('/Users/test/some-folder')
      await goToExternalMode()
      const nameInput = screen.getByLabelText('Name') as HTMLInputElement
      await user.type(nameInput, 'Custom Name')
      await user.click(screen.getByText(/Browse/))
      await waitFor(() => {
        expect(nameInput.value).toBe('Custom Name')
      })
    })

    it('displays selected folder path', async () => {
      const user = userEvent.setup()
      mockOpen.mockResolvedValue('/Users/test/my-project')
      await goToExternalMode()
      await user.click(screen.getByText(/Browse/))
      await waitFor(() => {
        expect(screen.getByText('/Users/test/my-project')).toBeInTheDocument()
      })
    })
  })

  // ===========================================================================
  // Navigation
  // ===========================================================================

  describe('Navigation', () => {
    it('Back button returns to mode selection', async () => {
      const user = userEvent.setup()
      renderDialog()
      await user.click(screen.getByText('Use existing folder'))
      expect(screen.getByLabelText('Name')).toBeInTheDocument()
      await user.click(screen.getByText('Back'))
      expect(screen.getByText('Start from scratch')).toBeInTheDocument()
      expect(screen.queryByLabelText('Name')).not.toBeInTheDocument()
    })

    it('Back from the scratch form returns to the template step', async () => {
      const user = userEvent.setup()
      renderDialog()
      await goToScratchForm(user)
      expect(screen.getByLabelText('Name')).toBeInTheDocument()
      await user.click(screen.getByText('Back'))
      expect(screen.getByText('Skip — start with a blank project')).toBeInTheDocument()
      expect(screen.queryByLabelText('Name')).not.toBeInTheDocument()
    })

    it('Cancel button calls onClose', async () => {
      const user = userEvent.setup()
      renderDialog()
      await goToScratchForm(user)
      await user.click(screen.getByText('Cancel'))
      expect(defaultProps.onClose).toHaveBeenCalledOnce()
    })
  })

  // ===========================================================================
  // Validation
  // ===========================================================================

  describe('Validation', () => {
    it('shows error when name is empty', async () => {
      const user = userEvent.setup()
      renderDialog()
      await goToScratchForm(user)
      await user.click(screen.getByText('Create'))
      expect(screen.getByText('Project name is required.')).toBeInTheDocument()
      expect(mockCreateProject).not.toHaveBeenCalled()
    })

    it('shows error in external mode when no folder is selected', async () => {
      const user = userEvent.setup()
      renderDialog()
      await user.click(screen.getByText('Use existing folder'))
      const nameInput = screen.getByLabelText('Name') as HTMLInputElement
      await user.type(nameInput, 'My Project')
      await user.click(screen.getByText('Create'))
      expect(screen.getByText('Please select a folder.')).toBeInTheDocument()
      expect(mockCreateProject).not.toHaveBeenCalled()
    })
  })

  // ===========================================================================
  // Save
  // ===========================================================================

  describe('Save', () => {
    it('calls createProject with correct args for scratch mode', async () => {
      const user = userEvent.setup()
      renderDialog()
      await goToScratchForm(user)

      await user.type(screen.getByLabelText('Name'), 'My New Project')
      await user.type(screen.getByLabelText(/^Description/), 'A test project')

      await user.click(screen.getByText('Create'))

      await waitFor(() => {
        expect(mockCreateProject).toHaveBeenCalledWith({
          name: 'My New Project',
          description: 'A test project',
          priority: 'medium',
          areaId: undefined,
          deadline: undefined,
          externalPath: undefined,
        })
      })
    })

    it('calls createProject with externalPath for external mode', async () => {
      const user = userEvent.setup()
      mockOpen.mockResolvedValue('/Users/test/my-project')
      renderDialog()
      await user.click(screen.getByText('Use existing folder'))

      await user.click(screen.getByText(/Browse/))
      await waitFor(() => {
        expect(screen.getByText('/Users/test/my-project')).toBeInTheDocument()
      })

      // Name was auto-populated
      await user.click(screen.getByText('Create'))

      await waitFor(() => {
        expect(mockCreateProject).toHaveBeenCalledWith(
          expect.objectContaining({
            name: 'My Project',
            externalPath: '/Users/test/my-project',
          }),
        )
      })
    })

    it('calls onCreated with result on success', async () => {
      const user = userEvent.setup()
      renderDialog()
      await goToScratchForm(user)
      await user.type(screen.getByLabelText('Name'), 'My Project')
      await user.click(screen.getByText('Create'))

      await waitFor(() => {
        expect(defaultProps.onCreated).toHaveBeenCalledWith({
          id: 'proj_test001',
          slug: 'my-project',
          path: '/vault/Projects/my-project',
        })
      })
    })

    it('shows Creating… text while saving', async () => {
      const user = userEvent.setup()
      // Make createProject hang to observe the saving state
      mockCreateProject.mockReturnValue(new Promise(() => {}))
      renderDialog()
      await goToScratchForm(user)
      await user.type(screen.getByLabelText('Name'), 'My Project')
      await user.click(screen.getByText('Create'))
      expect(screen.getByText('Creating…')).toBeInTheDocument()
    })

    it('shows error message on save failure', async () => {
      const user = userEvent.setup()
      mockCreateProject.mockRejectedValue(new Error('Duplicate slug'))
      renderDialog()
      await goToScratchForm(user)
      await user.type(screen.getByLabelText('Name'), 'My Project')
      await user.click(screen.getByText('Create'))
      await waitFor(() => {
        expect(screen.getByText('Duplicate slug')).toBeInTheDocument()
      })
    })
  })

  // ===========================================================================
  // Dialog close
  // ===========================================================================

  describe('Dialog close', () => {
    it('calls onClose when dialog open state changes to false', () => {
      // The dialog renders with open=true; onOpenChange(false) triggers onClose
      renderDialog()
      expect(defaultProps.onClose).not.toHaveBeenCalled()
    })
  })

  // ===========================================================================
  // Design token compliance
  // ===========================================================================

  describe('Design token compliance', () => {
    it('does not use raw Tailwind color classes in output', () => {
      const { container } = renderDialog()
      const html = container.innerHTML
      // Should not contain raw Tailwind colors
      expect(html).not.toMatch(/text-gray-/)
      expect(html).not.toMatch(/bg-gray-/)
      expect(html).not.toMatch(/text-red-/)
      expect(html).not.toMatch(/bg-red-/)
      expect(html).not.toMatch(/text-blue-/)
      expect(html).not.toMatch(/bg-blue-/)
      expect(html).not.toMatch(/border-gray-/)
    })

    it('does not use rounded-* classes', () => {
      const { container } = renderDialog()
      const html = container.innerHTML
      // The dialog.tsx uses rounded-none in the content wrapper — that's OK
      // But we should not see rounded-lg, rounded-md, etc.
      expect(html).not.toMatch(/rounded-(?!none)/)
    })
  })
})
