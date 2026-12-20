/**
 * ProjectControl Component Tests
 *
 * Covers the composer ctrl-bar project picker that lets a user START a chat
 * already attached to a project (the launchpad born-attached flow), plus its
 * visibility gating and the ephemeral store-only assignment (no FK-racing IPC).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ProjectControl } from '@/components/chat/ProjectControl'
import { mockProject1, mockProject2 } from '../../../fixtures/projects'

// ---- Mocks (selector-aware) -------------------------------------------------

vi.mock('@/stores/projectStore', () => ({ useProjectStore: vi.fn() }))
vi.mock('@/stores/sessionStore', () => ({ useSessionStore: Object.assign(vi.fn(), { getState: vi.fn() }) }))
vi.mock('@/lib/ipc/conversation', () => ({ updateConversationProjectId: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/ipc/folderPermission', () => ({ saveFolderPermission: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/para/project-path', () => ({ getProjectDir: (p: string) => p }))

import { useProjectStore } from '@/stores/projectStore'
import { useSessionStore } from '@/stores/sessionStore'
import { updateConversationProjectId } from '@/lib/ipc/conversation'

const PROJECTS = [mockProject1, mockProject2]

type Sess = {
  conversationId: string
  ephemeral?: boolean
  projectId?: string
  sdkSessionId?: string
  messages?: unknown[]
} | null

const updateSessionProject = vi.fn()

function setup(session: Sess, projects = PROJECTS) {
  const projectState = { allProjects: projects }
  ;(useProjectStore as unknown as ReturnType<typeof vi.fn>).mockImplementation(
    (sel?: (s: typeof projectState) => unknown) => (sel ? sel(projectState) : projectState),
  )

  const sessionState = { activeSession: session, updateSessionProject }
  ;(useSessionStore as unknown as ReturnType<typeof vi.fn>).mockImplementation(
    (sel?: (s: typeof sessionState) => unknown) => (sel ? sel(sessionState) : sessionState),
  )
  ;(useSessionStore.getState as ReturnType<typeof vi.fn>).mockReturnValue(sessionState)
}

describe('ProjectControl', () => {
  beforeEach(() => vi.clearAllMocks())

  describe('Visibility', () => {
    it('hides when there is no active session', () => {
      setup(null)
      const { container } = render(<ProjectControl />)
      expect(container).toBeEmptyDOMElement()
    })

    it('hides once the chat has started (sdkSessionId set)', () => {
      setup({ conversationId: 'conv_x', ephemeral: false, sdkSessionId: 'sdk-1', messages: [] })
      render(<ProjectControl />)
      expect(screen.queryByTestId('project-control')).not.toBeInTheDocument()
    })

    it('hides once the chat has messages', () => {
      setup({ conversationId: 'conv_x', ephemeral: true, messages: [{}] })
      render(<ProjectControl />)
      expect(screen.queryByTestId('project-control')).not.toBeInTheDocument()
    })

    it('hides when no projects exist', () => {
      setup({ conversationId: 'conv_x', ephemeral: true, messages: [] }, [])
      render(<ProjectControl />)
      expect(screen.queryByTestId('project-control')).not.toBeInTheDocument()
    })

    it('shows on a fresh ephemeral session', () => {
      setup({ conversationId: 'conv_adhoc-1', ephemeral: true, messages: [] })
      render(<ProjectControl />)
      expect(screen.getByTestId('project-control')).toBeInTheDocument()
    })
  })

  describe('Trigger label', () => {
    it('reads "All Projects" with no project bound', () => {
      setup({ conversationId: 'conv_adhoc-1', ephemeral: true, messages: [] })
      render(<ProjectControl />)
      expect(screen.getByTestId('project-control')).toHaveTextContent('All Projects')
    })

    it('reads the bound project name', () => {
      setup({ conversationId: 'conv_adhoc-1', ephemeral: true, projectId: mockProject1.id, messages: [] })
      render(<ProjectControl />)
      expect(screen.getByTestId('project-control')).toHaveTextContent(mockProject1.name)
    })
  })

  describe('Assignment (born-attached, no FK race)', () => {
    it('binds the project in the store WITHOUT a DB IPC on an ephemeral session', async () => {
      const user = userEvent.setup()
      setup({ conversationId: 'conv_adhoc-1', ephemeral: true, messages: [] })
      render(<ProjectControl />)

      await user.click(screen.getByTestId('project-control'))
      await user.click(screen.getByTestId(`project-option-${mockProject1.id}`))

      expect(updateSessionProject).toHaveBeenCalledWith('conv_adhoc-1', mockProject1.id, mockProject1.name)
      // Ephemeral session has no DB row yet → must NOT hit the conversations table.
      expect(updateConversationProjectId).not.toHaveBeenCalled()
    })

    it('clears the project via "All Projects"', async () => {
      const user = userEvent.setup()
      setup({ conversationId: 'conv_adhoc-1', ephemeral: true, projectId: mockProject1.id, messages: [] })
      render(<ProjectControl />)

      await user.click(screen.getByTestId('project-control'))
      await user.click(screen.getByText('All Projects'))

      expect(updateSessionProject).toHaveBeenCalledWith('conv_adhoc-1', null, undefined)
      expect(updateConversationProjectId).not.toHaveBeenCalled()
    })

    it('writes through to the DB for an already-persisted pre-first-message session', async () => {
      const user = userEvent.setup()
      setup({ conversationId: 'conv_project-1', ephemeral: false, projectId: mockProject1.id, messages: [] })
      render(<ProjectControl />)

      await user.click(screen.getByTestId('project-control'))
      await user.click(screen.getByTestId(`project-option-${mockProject2.id}`))

      expect(updateSessionProject).toHaveBeenCalledWith('conv_project-1', mockProject2.id, mockProject2.name)
      expect(updateConversationProjectId).toHaveBeenCalledWith('conv_project-1', mockProject2.id)
    })
  })
})
