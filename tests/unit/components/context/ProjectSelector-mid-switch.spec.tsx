/**
 * ProjectSelector Mid-Conversation Switch Tests (Spec 9 Task 8C/8D)
 *
 * The confirmed mid-conversation switch now routes through ONE transactional
 * command `switchConversationProject` (which archives Pi persistence, updates
 * both tables, and nulls only runtime_session_id — preserving sdk_session_id /
 * legacy_sdk_session_id / runtime_kind). The legacy clearSdkSessionId path is
 * GONE (export + Rust command removed in the Spec 9 cleanup),
 * and it resets the in-memory runtime via the identity-preserving
 * `resetRuntimeForProjectSwitch` store action. The fresh/immediate path
 * (no dialog) keeps the lightweight `updateConversationProjectId`.
 *
 * Test IDs: MIDSWITCH-001 through MIDSWITCH-012
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// =============================================================================
// Mocks — using globalThis to avoid vi.mock hoisting issues
// =============================================================================

const mockProjects = [
  { id: 'proj_abc123', name: 'Website Redesign', path: '/Users/example/Orion/projects/website-redesign/_meta.yaml' },
  { id: 'proj_def456', name: 'Finance Tracking', path: '/Users/example/Orion/projects/finance-tracking/_meta.yaml' },
  { id: 'proj_ghi789', name: 'Side Project', path: '/Users/example/Orion/projects/side-project/_meta.yaml' },
]

declare global {
  // eslint-disable-next-line no-var
  var mockMidSwitchSessionState: {
    activeSession: {
      conversationId: string
      projectId?: string
      projectName?: string
      sdkSessionId?: string
      messages: Array<{ id: string; role: string; content: string }>
    } | null
  }
  // eslint-disable-next-line no-var
  var mockMidSwitchProjectState: {
    allProjects: typeof mockProjects
    isLoading: boolean
    error: string | null
  }
  // eslint-disable-next-line no-var
  var mockMidSwitchStoreActions: {
    updateSessionProject: ReturnType<typeof vi.fn>
    resetRuntimeForProjectSwitch: ReturnType<typeof vi.fn>
  }
}

globalThis.mockMidSwitchSessionState = {
  activeSession: null,
}

globalThis.mockMidSwitchProjectState = {
  allProjects: mockProjects,
  isLoading: false,
  error: null,
}

globalThis.mockMidSwitchStoreActions = {
  updateSessionProject: vi.fn(),
  resetRuntimeForProjectSwitch: vi.fn(),
}

// IPC mocks
const mockSwitchConversationProject = vi.fn().mockResolvedValue(undefined)
const mockUpdateConversationProjectId = vi.fn().mockResolvedValue(undefined)

vi.mock('@/lib/ipc/conversation', () => ({
  updateConversationProjectId: (...args: unknown[]) => mockUpdateConversationProjectId(...args),
  switchConversationProject: (...args: unknown[]) => mockSwitchConversationProject(...args),
}))

vi.mock('@/lib/ipc/folderPermission', () => ({
  saveFolderPermission: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}))

vi.mock('lucide-react', () => ({
  ChevronDown: () => <span data-testid="chevron-down">v</span>,
  Check: () => <span data-testid="check-icon">✓</span>,
}))

vi.mock('@/lib/utils', () => ({
  cn: (...args: unknown[]) => args.filter(Boolean).join(' '),
}))

// Store mocks — use globalThis references inside factory to survive hoisting
vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: Object.assign(
    (selector?: (state: unknown) => unknown) => {
      const state = globalThis.mockMidSwitchSessionState
      if (selector) {
        return selector(state)
      }
      return state
    },
    {
      getState: () => ({
        ...globalThis.mockMidSwitchSessionState,
        ...globalThis.mockMidSwitchStoreActions,
      }),
    },
  ),
}))

vi.mock('@/stores/projectStore', () => ({
  useProjectStore: () => ({
    ...globalThis.mockMidSwitchProjectState,
  }),
}))

// =============================================================================
// Helpers
// =============================================================================

function mockActiveSessionWithSdk(overrides = {}) {
  return {
    conversationId: 'conv_mid_switch',
    projectId: 'proj_abc123',
    projectName: 'Website Redesign',
    sdkSessionId: 'sdk_session_old',
    messages: [{ id: 'msg_1', role: 'user', content: 'Hello' }],
    ...overrides,
  }
}

function mockFreshSession(overrides = {}) {
  return {
    conversationId: 'conv_fresh',
    projectId: undefined as string | undefined,
    sdkSessionId: undefined as string | undefined,
    messages: [] as Array<{ id: string; role: string; content: string }>,
    ...overrides,
  }
}

async function openDropdownAndSelect(user: ReturnType<typeof userEvent.setup>, projectName: string) {
  const combobox = screen.getByRole('combobox', { name: /select project/i })
  await user.click(combobox)
  const option = screen.getByText(projectName)
  await user.click(option)
}

async function openDropdownAndRemove(user: ReturnType<typeof userEvent.setup>) {
  const combobox = screen.getByRole('combobox', { name: /select project/i })
  await user.click(combobox)
  const removeButton = screen.getByTestId('remove-from-project')
  await user.click(removeButton)
}

// =============================================================================
// Test Suite
// =============================================================================

describe('ProjectSelector Mid-Conversation Switch (Task 8C/8D: single IPC)', () => {
  let ProjectSelector: typeof import('@/components/context/ProjectSelector').ProjectSelector

  beforeEach(async () => {
    vi.clearAllMocks()
    mockSwitchConversationProject.mockResolvedValue(undefined)
    mockUpdateConversationProjectId.mockResolvedValue(undefined)

    globalThis.mockMidSwitchProjectState = {
      allProjects: mockProjects,
      isLoading: false,
      error: null,
    }

    globalThis.mockMidSwitchStoreActions = {
      updateSessionProject: vi.fn(),
      resetRuntimeForProjectSwitch: vi.fn(),
    }

    globalThis.mockMidSwitchSessionState = { activeSession: null }

    // Dynamic import to pick up mocks
    const module = await import('@/components/context/ProjectSelector')
    ProjectSelector = module.ProjectSelector
  })

  afterEach(() => {
    globalThis.mockMidSwitchSessionState = { activeSession: null }
  })

  it('MIDSWITCH-001: shows confirmation dialog when switching project on session with sdkSessionId', async () => {
    const user = userEvent.setup()
    globalThis.mockMidSwitchSessionState = {
      activeSession: mockActiveSessionWithSdk({ messages: [] }),
    }

    render(<ProjectSelector />)

    await openDropdownAndSelect(user, 'Finance Tracking')

    // Dialog should be visible
    expect(screen.getByTestId('project-switch-confirm-dialog')).toBeTruthy()

    // No DB write should have happened yet
    expect(mockSwitchConversationProject).not.toHaveBeenCalled()
    expect(mockUpdateConversationProjectId).not.toHaveBeenCalled()
  })

  it('MIDSWITCH-002: shows confirmation dialog when switching project on session with messages (even without sdkSessionId)', async () => {
    const user = userEvent.setup()
    globalThis.mockMidSwitchSessionState = {
      activeSession: mockActiveSessionWithSdk({
        sdkSessionId: undefined,
        messages: [{ id: 'msg_1', role: 'user', content: 'Hello' }],
      }),
    }

    render(<ProjectSelector />)

    await openDropdownAndSelect(user, 'Finance Tracking')

    expect(screen.getByTestId('project-switch-confirm-dialog')).toBeTruthy()
  })

  it('MIDSWITCH-003: does NOT show dialog when switching on fresh session (no messages, no sdkSessionId)', async () => {
    const user = userEvent.setup()
    globalThis.mockMidSwitchSessionState = {
      activeSession: mockFreshSession(),
    }

    render(<ProjectSelector />)

    await openDropdownAndSelect(user, 'Finance Tracking')

    // No dialog
    expect(screen.queryByTestId('project-switch-confirm-dialog')).toBeNull()

    // Immediate application uses the lightweight path (NOT the transactional switch)
    await waitFor(() => {
      expect(mockUpdateConversationProjectId).toHaveBeenCalled()
    })
    expect(mockSwitchConversationProject).not.toHaveBeenCalled()
  })

  it('MIDSWITCH-004: confirming routes through the single transactional switch IPC (not clear+update)', async () => {
    const user = userEvent.setup()
    globalThis.mockMidSwitchSessionState = {
      activeSession: mockActiveSessionWithSdk(),
    }

    render(<ProjectSelector />)

    await openDropdownAndSelect(user, 'Finance Tracking')
    await user.click(screen.getByTestId('dialog-confirm'))

    await waitFor(() => {
      expect(mockSwitchConversationProject).toHaveBeenCalledWith('conv_mid_switch', 'proj_def456')
    })

    // The confirmed path must NOT use the split flow.
    expect(mockUpdateConversationProjectId).not.toHaveBeenCalled()
  })

  it('MIDSWITCH-005: confirming does NOT reset the in-memory runtime (#609 — the Pi session survives the switch)', async () => {
    // The pre-#609 contract archived the transcript and nulled the runtime
    // identity, so the frontend had to reset too. Now the transcript and
    // runtime_session_id both survive a real switch — resetting here would
    // desync the live identity from the DB and fail-close the next send.
    const user = userEvent.setup()
    globalThis.mockMidSwitchSessionState = {
      activeSession: mockActiveSessionWithSdk(),
    }

    render(<ProjectSelector />)

    await openDropdownAndSelect(user, 'Finance Tracking')
    await user.click(screen.getByTestId('dialog-confirm'))

    await waitFor(() => {
      expect(mockSwitchConversationProject).toHaveBeenCalledWith('conv_mid_switch', 'proj_def456')
    })
    expect(globalThis.mockMidSwitchStoreActions.resetRuntimeForProjectSwitch).not.toHaveBeenCalled()
  })

  it('MIDSWITCH-006: canceling the dialog does NOT call any DB write', async () => {
    const user = userEvent.setup()
    globalThis.mockMidSwitchSessionState = {
      activeSession: mockActiveSessionWithSdk(),
    }

    render(<ProjectSelector />)

    await openDropdownAndSelect(user, 'Finance Tracking')

    expect(screen.getByTestId('project-switch-confirm-dialog')).toBeTruthy()

    await user.click(screen.getByTestId('dialog-cancel'))

    expect(mockSwitchConversationProject).not.toHaveBeenCalled()
    expect(mockUpdateConversationProjectId).not.toHaveBeenCalled()

    expect(screen.queryByTestId('project-switch-confirm-dialog')).toBeNull()
  })

  it('MIDSWITCH-007: canceling preserves original project state in the store', async () => {
    const user = userEvent.setup()
    globalThis.mockMidSwitchSessionState = {
      activeSession: mockActiveSessionWithSdk({ projectId: 'proj_abc123' }),
    }

    render(<ProjectSelector />)

    await openDropdownAndSelect(user, 'Finance Tracking')
    await user.click(screen.getByTestId('dialog-cancel'))

    expect(globalThis.mockMidSwitchStoreActions.updateSessionProject).not.toHaveBeenCalled()
  })

  it('MIDSWITCH-008: works for ad-hoc -> project direction (no existing project)', async () => {
    const user = userEvent.setup()
    globalThis.mockMidSwitchSessionState = {
      activeSession: mockActiveSessionWithSdk({
        projectId: undefined,
        sdkSessionId: 'sdk_old',
      }),
    }

    render(<ProjectSelector />)

    await openDropdownAndSelect(user, 'Finance Tracking')
    await user.click(screen.getByTestId('dialog-confirm'))

    await waitFor(() => {
      expect(mockSwitchConversationProject).toHaveBeenCalledWith('conv_mid_switch', 'proj_def456')
    })
  })

  it('MIDSWITCH-009: works for project -> ad-hoc direction (removing project via "Remove from project")', async () => {
    const user = userEvent.setup()
    globalThis.mockMidSwitchSessionState = {
      activeSession: mockActiveSessionWithSdk({
        projectId: 'proj_abc123',
        sdkSessionId: 'sdk_old',
      }),
    }

    render(<ProjectSelector />)

    await openDropdownAndRemove(user)

    const dialog = screen.getByTestId('project-switch-confirm-dialog')
    expect(dialog).toBeTruthy()
    expect(dialog.textContent).toMatch(/[Rr]emov/)

    await user.click(screen.getByTestId('dialog-confirm'))

    await waitFor(() => {
      expect(mockSwitchConversationProject).toHaveBeenCalledWith('conv_mid_switch', null)
    })
  })

  it('MIDSWITCH-010: works for project -> different-project direction', async () => {
    const user = userEvent.setup()
    globalThis.mockMidSwitchSessionState = {
      activeSession: mockActiveSessionWithSdk({
        projectId: 'proj_abc123',
        sdkSessionId: 'sdk_old',
      }),
    }

    render(<ProjectSelector />)

    await openDropdownAndSelect(user, 'Side Project')

    const dialog = screen.getByTestId('project-switch-confirm-dialog')
    expect(dialog.textContent).toMatch(/Side Project/)

    await user.click(screen.getByTestId('dialog-confirm'))

    await waitFor(() => {
      expect(mockSwitchConversationProject).toHaveBeenCalledWith('conv_mid_switch', 'proj_ghi789')
    })
  })

  it('MIDSWITCH-011: switch IPC failure aborts the switch (no store mutation)', async () => {
    const user = userEvent.setup()
    globalThis.mockMidSwitchSessionState = {
      activeSession: mockActiveSessionWithSdk(),
    }

    mockSwitchConversationProject.mockRejectedValue(new Error('Database locked'))

    render(<ProjectSelector />)

    await openDropdownAndSelect(user, 'Finance Tracking')
    await user.click(screen.getByTestId('dialog-confirm'))

    await waitFor(() => {
      expect(mockSwitchConversationProject).toHaveBeenCalled()
    })

    // Store must NOT be mutated when the transactional switch fails.
    expect(globalThis.mockMidSwitchStoreActions.updateSessionProject).not.toHaveBeenCalled()
    expect(globalThis.mockMidSwitchStoreActions.resetRuntimeForProjectSwitch).not.toHaveBeenCalled()
  })

  it('MIDSWITCH-012: selecting the same project does not show dialog or trigger any action', async () => {
    const user = userEvent.setup()
    globalThis.mockMidSwitchSessionState = {
      activeSession: mockActiveSessionWithSdk({ projectId: 'proj_abc123' }),
    }

    render(<ProjectSelector />)

    await openDropdownAndSelect(user, 'Website Redesign')

    expect(screen.queryByTestId('project-switch-confirm-dialog')).toBeNull()
    expect(mockSwitchConversationProject).not.toHaveBeenCalled()
    expect(mockUpdateConversationProjectId).not.toHaveBeenCalled()
  })
})
