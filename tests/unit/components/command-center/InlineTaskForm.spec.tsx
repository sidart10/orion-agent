/**
 * InlineTaskForm — Todoist-style inline task creation
 *
 * Tests cover:
 * 1. Collapsed state renders "+ New task" button
 * 2. Clicking expands form with name input autofocused
 * 3. Submit with empty title is a no-op
 * 4. Submit with valid title calls createTaskInline with correct args
 * 5. Cancel collapses form
 * 6. After successful submit, form collapses and resets
 * 7. Escape key collapses form
 * 8. Fallback entityPath = vault Inbox when no project selected
 * 9. Priority defaults to medium
 */

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import React from 'react'

// ─── Mocks ──────────────────────────────────────────────────────────────────

const mockCreateTaskInline = vi.fn().mockResolvedValue({})

vi.mock('@/lib/ipc/task-commands', () => ({
  createTaskInline: (...args: unknown[]) => mockCreateTaskInline(...args),
}))

vi.mock('@/lib/path-service', () => ({
  isPathServiceReady: vi.fn(() => true),
  getOrionRoot: () => '/mock/orion',
}))

// ─── Helpers ────────────────────────────────────────────────────────────────

function makeProjects(
  overrides: Array<Record<string, unknown>> = []
) {
  return overrides.map((o, i) => ({
    id: (o.id as string) ?? `proj_${i}`,
    name: (o.name as string) ?? `Project ${i}`,
    path: (o.path as string) ?? `/mock/orion/Projects/project-${i}`,
    status: ((o.status as string) ?? 'active') as 'active' | 'paused' | 'completed' | 'cancelled' | 'archived',
    priority: ((o.priority as string) ?? 'medium') as 'high' | 'medium' | 'low',
    deadline: null as string | null,
    areaId: null as string | null,
    metadata: null as string | null,
    createdAt: '2026-03-01T00:00:00Z',
    updatedAt: '2026-03-01T00:00:00Z',
    heartbeatCadence: null as 'daily' | 'weekly' | 'monthly' | 'quarterly' | null,
    description: null as string | null,
    tags: null as string | null,
    owner: null as string | null,
    goal: null as string | null,
    startDate: null as string | null,
    estimatedCompletion: null as string | null,
    progress: null as number | null,
    fileMtime: null as number | null,
    syncedAt: null as string | null,
    externalPath: null as string | null,
    externalType: null as 'local' | 'gdrive' | 'dropbox' | 'github' | null,
    kind: null as 'software' | 'writing' | 'business' | 'learning' | 'creative' | 'event' | 'research' | 'general' | null,
  }))
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe('InlineTaskForm', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  // ── 1. Collapsed state ──────────────────────────────────────────────────

  it('renders "+ New task" button in collapsed state', async () => {
    const { InlineTaskForm } = await import(
      '@/components/command-center/InlineTaskForm'
    )
    render(<InlineTaskForm projects={[]} />)

    expect(screen.getByText('+ New task')).toBeInTheDocument()
  })

  it('does not render a task name input in collapsed state', async () => {
    const { InlineTaskForm } = await import(
      '@/components/command-center/InlineTaskForm'
    )
    render(<InlineTaskForm projects={[]} />)

    expect(screen.queryByPlaceholderText(/task name/i)).not.toBeInTheDocument()
  })

  // ── 2. Expanding ────────────────────────────────────────────────────────

  it('expands to show form when "+ New task" is clicked', async () => {
    const user = userEvent.setup()
    const { InlineTaskForm } = await import(
      '@/components/command-center/InlineTaskForm'
    )
    render(<InlineTaskForm projects={[]} />)

    await user.click(screen.getByText('+ New task'))

    expect(screen.getByPlaceholderText(/task name/i)).toBeInTheDocument()
  })

  it('autofocuses the name input on expand', async () => {
    const user = userEvent.setup()
    const { InlineTaskForm } = await import(
      '@/components/command-center/InlineTaskForm'
    )
    render(<InlineTaskForm projects={[]} />)

    await user.click(screen.getByText('+ New task'))

    const input = screen.getByPlaceholderText(/task name/i)
    expect(document.activeElement).toBe(input)
  })

  // ── 3. Submit with empty title ──────────────────────────────────────────

  it('does NOT call createTaskInline when title is empty', async () => {
    const user = userEvent.setup()
    const { InlineTaskForm } = await import(
      '@/components/command-center/InlineTaskForm'
    )
    render(<InlineTaskForm projects={[]} />)

    await user.click(screen.getByText('+ New task'))
    await user.click(screen.getByRole('button', { name: /add task/i }))

    expect(mockCreateTaskInline).not.toHaveBeenCalled()
  })

  // ── 4. Submit with valid title ──────────────────────────────────────────

  it('calls createTaskInline with correct args on submit', async () => {
    const user = userEvent.setup()
    const projects = makeProjects([
      { id: 'proj_abc', name: 'My Project', path: '/mock/orion/Projects/my-project' },
      { id: 'proj_def', name: 'Other Project', path: '/mock/orion/Projects/other-project' },
    ])
    const { InlineTaskForm } = await import(
      '@/components/command-center/InlineTaskForm'
    )
    render(<InlineTaskForm projects={projects} />)

    // Expand form
    await user.click(screen.getByText('+ New task'))

    // Type a title
    const titleInput = screen.getByPlaceholderText(/task name/i)
    await user.type(titleInput, 'Buy groceries')

    // Select project from dropdown
    const projectSelect = screen.getByRole('combobox', { name: /project/i })
    await user.selectOptions(projectSelect, 'proj_abc')

    // Submit
    await user.click(screen.getByRole('button', { name: /add task/i }))

    await waitFor(() => {
      expect(mockCreateTaskInline).toHaveBeenCalledTimes(1)
      expect(mockCreateTaskInline).toHaveBeenCalledWith(
        'Buy groceries',
        '/mock/orion/Projects/my-project',
        expect.objectContaining({
          priority: 3,
          projectId: 'proj_abc',
        })
      )
    })
  })

  // ── 5. Cancel collapses form ────────────────────────────────────────────

  it('collapses form when Cancel is clicked', async () => {
    const user = userEvent.setup()
    const { InlineTaskForm } = await import(
      '@/components/command-center/InlineTaskForm'
    )
    render(<InlineTaskForm projects={[]} />)

    // Expand
    await user.click(screen.getByText('+ New task'))
    expect(screen.getByPlaceholderText(/task name/i)).toBeInTheDocument()

    // Cancel
    await user.click(screen.getByRole('button', { name: /cancel/i }))

    // Should be collapsed
    expect(screen.queryByPlaceholderText(/task name/i)).not.toBeInTheDocument()
    expect(screen.getByText('+ New task')).toBeInTheDocument()
  })

  // ── 6. Form resets and collapses after submit ───────────────────────────

  it('collapses and resets form after successful submit', async () => {
    const user = userEvent.setup()
    const { InlineTaskForm } = await import(
      '@/components/command-center/InlineTaskForm'
    )
    render(<InlineTaskForm projects={makeProjects([{ id: 'proj_1', name: 'P1' }])} />)

    // Expand and fill
    await user.click(screen.getByText('+ New task'))
    await user.type(screen.getByPlaceholderText(/task name/i), 'A task')
    await user.click(screen.getByRole('button', { name: /add task/i }))

    // After submit, form should collapse
    await waitFor(() => {
      expect(screen.getByText('+ New task')).toBeInTheDocument()
      expect(screen.queryByPlaceholderText(/task name/i)).not.toBeInTheDocument()
    })
  })

  // ── 7. Escape collapses form ────────────────────────────────────────────

  it('collapses form on Escape key', async () => {
    const user = userEvent.setup()
    const { InlineTaskForm } = await import(
      '@/components/command-center/InlineTaskForm'
    )
    render(<InlineTaskForm projects={[]} />)

    // Expand
    await user.click(screen.getByText('+ New task'))
    expect(screen.getByPlaceholderText(/task name/i)).toBeInTheDocument()

    // Press Escape
    await user.keyboard('{Escape}')

    // Should collapse
    expect(screen.queryByPlaceholderText(/task name/i)).not.toBeInTheDocument()
    expect(screen.getByText('+ New task')).toBeInTheDocument()
  })

  // ── 8. Fallback entityPath ──────────────────────────────────────────────

  it('uses vault Inbox as entityPath when no project selected', async () => {
    const user = userEvent.setup()
    const { InlineTaskForm } = await import(
      '@/components/command-center/InlineTaskForm'
    )
    render(<InlineTaskForm projects={[]} />)

    // Expand and submit with title only (no project selected)
    await user.click(screen.getByText('+ New task'))
    await user.type(screen.getByPlaceholderText(/task name/i), 'Inbox task')
    await user.click(screen.getByRole('button', { name: /add task/i }))

    await waitFor(() => {
      expect(mockCreateTaskInline).toHaveBeenCalledWith(
        'Inbox task',
        '/mock/orion/Inbox',
        expect.objectContaining({
          priority: 3,
          projectId: undefined,
        })
      )
    })
  })

  // ── 9. Priority defaults to medium ──────────────────────────────────────

  it('defaults priority to medium', async () => {
    const user = userEvent.setup()
    const { InlineTaskForm } = await import(
      '@/components/command-center/InlineTaskForm'
    )
    render(<InlineTaskForm projects={[]} />)

    await user.click(screen.getByText('+ New task'))

    // The priority selector should default to 3 (medium)
    const prioritySelect = screen.getByRole('combobox', { name: /priority/i }) as HTMLSelectElement
    expect(prioritySelect.value).toBe('3')
  })
})
