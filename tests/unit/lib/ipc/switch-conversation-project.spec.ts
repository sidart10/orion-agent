/**
 * switchConversationProject IPC Tests (Spec 9 Task 8C/8D)
 *
 * Covers the typed wrapper over the Rust `switch_conversation_project` command:
 * success resolves; a structured `{ code, message, retryable }` rejection becomes
 * a typed ProjectSwitchError (retryable preserved); `*_INDETERMINATE` codes become
 * ProjectSwitchIndeterminateError; a non-structured error falls back to
 * PROJECT_SWITCH_COMMAND_FAILED.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockInvoke = vi.fn()

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}))

// Override the global mock from setup.tsx to use the actual implementation.
vi.mock('@/lib/ipc/conversation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ipc/conversation')>()
  return { ...actual }
})

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}))

describe('switchConversationProject (Task 8C/8D: transactional project-switch IPC)', () => {
  let mod: typeof import('@/lib/ipc/conversation')

  beforeEach(async () => {
    vi.clearAllMocks()
    mockInvoke.mockResolvedValue(undefined)
    mod = await import('@/lib/ipc/conversation')
  })

  it('SWITCH-IPC-001: invokes switch_conversation_project with the camelCase args envelope', async () => {
    await mod.switchConversationProject('conv_abc123', 'proj_target')

    expect(mockInvoke).toHaveBeenCalledWith('switch_conversation_project', {
      args: { conversationId: 'conv_abc123', targetProjectId: 'proj_target' },
    })
  })

  it('SWITCH-IPC-002: passes a null targetProjectId through (clear-project path)', async () => {
    await mod.switchConversationProject('conv_abc123', null)

    expect(mockInvoke).toHaveBeenCalledWith('switch_conversation_project', {
      args: { conversationId: 'conv_abc123', targetProjectId: null },
    })
  })

  it('SWITCH-IPC-003: resolves undefined on success', async () => {
    mockInvoke.mockResolvedValue(undefined)
    await expect(mod.switchConversationProject('conv_abc123', 'proj_target')).resolves.toBeUndefined()
  })

  it('SWITCH-IPC-004: maps a structured rejection to a typed ProjectSwitchError preserving code/retryable', async () => {
    mockInvoke.mockRejectedValue({
      code: 'PROJECT_SWITCH_ACTIVE_QUERY',
      message: 'Conversation already has an active query lease',
      retryable: true,
    })

    const error = await mod
      .switchConversationProject('conv_abc123', 'proj_target')
      .then(() => null)
      .catch((e) => e)

    expect(error).toBeInstanceOf(mod.ProjectSwitchError)
    expect(error).not.toBeInstanceOf(mod.ProjectSwitchIndeterminateError)
    expect(error.code).toBe('PROJECT_SWITCH_ACTIVE_QUERY')
    expect(error.retryable).toBe(true)
    expect(error.message).toBe('Conversation already has an active query lease')
  })

  it('SWITCH-IPC-005: maps a non-retryable structured rejection with retryable=false', async () => {
    mockInvoke.mockRejectedValue({
      code: 'PROJECT_SWITCH_NOT_FOUND',
      message: 'Conversation not found: conv_abc123',
      retryable: false,
    })

    const error = await mod
      .switchConversationProject('conv_abc123', 'proj_target')
      .catch((e) => e)

    expect(error).toBeInstanceOf(mod.ProjectSwitchError)
    expect(error.code).toBe('PROJECT_SWITCH_NOT_FOUND')
    expect(error.retryable).toBe(false)
  })

  it('SWITCH-IPC-006: maps an INDETERMINATE code to ProjectSwitchIndeterminateError (retryable)', async () => {
    mockInvoke.mockRejectedValue({
      code: 'PROJECT_SWITCH_CONTROL_INDETERMINATE',
      message: 'Project-switch outcome is indeterminate',
      retryable: true,
    })

    const error = await mod
      .switchConversationProject('conv_abc123', 'proj_target')
      .catch((e) => e)

    expect(error).toBeInstanceOf(mod.ProjectSwitchIndeterminateError)
    expect(error).toBeInstanceOf(mod.ProjectSwitchError)
    expect(error.code).toBe('PROJECT_SWITCH_CONTROL_INDETERMINATE')
    expect(error.retryable).toBe(true)
  })

  it('SWITCH-IPC-007: falls back to PROJECT_SWITCH_COMMAND_FAILED for a non-structured error', async () => {
    mockInvoke.mockRejectedValue(new Error('Database temporarily unavailable'))

    const error = await mod
      .switchConversationProject('conv_abc123', 'proj_target')
      .catch((e) => e)

    expect(error).toBeInstanceOf(mod.ProjectSwitchError)
    expect(error.code).toBe('PROJECT_SWITCH_COMMAND_FAILED')
    expect(error.retryable).toBe(false)
  })

  it('SWITCH-IPC-008: does not accept an extra-key object as a structured rejection', async () => {
    // Exact-key validation: an object with an unexpected extra field is NOT trusted
    // as the structured shape and falls back to the generic command-failed error.
    mockInvoke.mockRejectedValue({
      code: 'PROJECT_SWITCH_ACTIVE_QUERY',
      message: 'busy',
      retryable: true,
      extra: 'unexpected',
    })

    const error = await mod
      .switchConversationProject('conv_abc123', 'proj_target')
      .catch((e) => e)

    expect(error).toBeInstanceOf(mod.ProjectSwitchError)
    expect(error.code).toBe('PROJECT_SWITCH_COMMAND_FAILED')
    expect(error.retryable).toBe(false)
  })
})
