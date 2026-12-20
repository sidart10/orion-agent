/**
 * ProjectSelector — ephemeral-session guard regression.
 *
 * Bug: assigning a project from the right-rail "Working Folder" selector on a
 * brand-new (ephemeral) launchpad session fired updateConversationProjectId
 * against a conv_adhoc id with no DB row → Rust "Conversation not found", and
 * the chosen project was silently lost. Fix: on an ephemeral session, bind the
 * project in the store only (persists on the first delta via ensure_session_row)
 * and never call the conversations IPC.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ProjectSelector } from '@/components/context/ProjectSelector'
import { mockProject1, mockProject2 } from '../../../fixtures/projects'

vi.mock('@/stores/projectStore', () => ({ useProjectStore: vi.fn() }))
vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: Object.assign(vi.fn(), { getState: vi.fn() }),
}))
vi.mock('@/lib/ipc/conversation', () => ({
  updateConversationProjectId: vi.fn().mockResolvedValue(undefined),
  clearSdkSessionId: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/lib/ipc/folderPermission', () => ({ saveFolderPermission: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/para/project-path', () => ({ getProjectDir: (p: string) => p }))

import { useProjectStore } from '@/stores/projectStore'
import { useSessionStore } from '@/stores/sessionStore'
import { updateConversationProjectId } from '@/lib/ipc/conversation'

const updateSessionProject = vi.fn()

function mockSession(session: { conversationId: string; ephemeral?: boolean; sdkSessionId?: string; messages?: unknown[] } | null) {
  ;(useProjectStore as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
    allProjects: [mockProject1, mockProject2],
    isLoading: false,
    error: null,
  })
  ;(useSessionStore as unknown as ReturnType<typeof vi.fn>).mockReturnValue(session)
  ;(useSessionStore.getState as ReturnType<typeof vi.fn>).mockReturnValue({
    activeSession: session,
    updateSessionProject,
  })
}

describe('ProjectSelector — ephemeral guard', () => {
  beforeEach(() => vi.clearAllMocks())

  it('binds project in the store and does NOT call the conversations IPC on an ephemeral session', async () => {
    const user = userEvent.setup()
    mockSession({ conversationId: 'conv_adhoc-xyz', ephemeral: true, messages: [] })

    render(<ProjectSelector />)
    await user.click(screen.getByRole('combobox', { name: /select project/i }))
    await user.click(screen.getByRole('option', { name: new RegExp(mockProject1.name, 'i') }))

    expect(updateSessionProject).toHaveBeenCalledWith('conv_adhoc-xyz', mockProject1.id, mockProject1.name)
    expect(updateConversationProjectId).not.toHaveBeenCalled()
  })

  it('still writes through to the DB on a normal (non-ephemeral) session', async () => {
    const user = userEvent.setup()
    mockSession({ conversationId: 'conv_real', ephemeral: false, messages: [] })

    render(<ProjectSelector />)
    await user.click(screen.getByRole('combobox', { name: /select project/i }))
    await user.click(screen.getByRole('option', { name: new RegExp(mockProject1.name, 'i') }))

    expect(updateConversationProjectId).toHaveBeenCalledWith('conv_real', mockProject1.id)
  })
})
