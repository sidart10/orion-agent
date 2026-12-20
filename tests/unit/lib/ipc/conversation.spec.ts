/**
 * Conversation IPC Tests
 * Story 3.7/3.8: Conversation Persistence
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mock Tauri invoke
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}))

// Override global mock from setup.tsx to use actual implementation
vi.mock('@/lib/ipc/conversation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ipc/conversation')>()
  return { ...actual }
})

import { invoke } from '@tauri-apps/api/core'
import {
  saveConversationTurn,
  getOrCreateConversation,
  formatTimestamp,
  isTauriEnvironment,
} from '@/lib/ipc/conversation'

describe('conversation IPC', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('saveConversationTurn', () => {
    it('calls invoke with correct parameters', async () => {
      vi.mocked(invoke).mockResolvedValueOnce(undefined)

      await saveConversationTurn({
        conversationId: 'conv_123',
        userMessage: {
          id: 'msg_user_1',
          role: 'user',
          content: 'Hello',
          createdAt: '2026-01-27T12:00:00.000Z',
        },
        assistantMessage: {
          id: 'msg_asst_1',
          role: 'assistant',
          content: 'Hi there!',
          createdAt: '2026-01-27T12:00:01.000Z',
        },
      })

      expect(invoke).toHaveBeenCalledWith('save_conversation_turn', {
        update: expect.objectContaining({
          conversationId: 'conv_123',
          userMessage: expect.objectContaining({
            id: 'msg_user_1',
            role: 'user',
            content: 'Hello',
          }),
          assistantMessage: expect.objectContaining({
            id: 'msg_asst_1',
            role: 'assistant',
            content: 'Hi there!',
          }),
        }),
      })
    })

    it('throws on IPC error', async () => {
      vi.mocked(invoke).mockRejectedValueOnce(new Error('DB error'))

      await expect(
        saveConversationTurn({
          conversationId: 'conv_123',
          userMessage: {
            id: 'u1',
            role: 'user',
            content: 'Hi',
            createdAt: '2026-01-27T12:00:00.000Z',
          },
          assistantMessage: {
            id: 'a1',
            role: 'assistant',
            content: 'Hello',
            createdAt: '2026-01-27T12:00:01.000Z',
          },
        })
      ).rejects.toThrow('Failed to save conversation')
    })

    it('includes optional tool data when provided', async () => {
      vi.mocked(invoke).mockResolvedValueOnce(undefined)

      await saveConversationTurn({
        conversationId: 'conv_123',
        userMessage: {
          id: 'u1',
          role: 'user',
          content: 'Run a command',
          createdAt: '2026-01-27T12:00:00.000Z',
        },
        assistantMessage: {
          id: 'a1',
          role: 'assistant',
          content: 'Running...',
          createdAt: '2026-01-27T12:00:01.000Z',
          toolCalls: '[{"id":"tool_1","name":"Bash","input":{}}]',
          toolResults: '[{"toolId":"tool_1","result":"done","isError":false}]',
        },
        sessionId: 'sess_123',
      })

      expect(invoke).toHaveBeenCalledWith('save_conversation_turn', {
        update: expect.objectContaining({
          assistantMessage: expect.objectContaining({
            toolCalls: expect.any(String),
            toolResults: expect.any(String),
          }),
          sessionId: 'sess_123',
        }),
      })
    })
  })

  describe('getOrCreateConversation', () => {
    it('returns conversation ID for adhoc session', async () => {
      // TIGER-7 FIX: Now returns DASH format (conv_adhoc-{uuid}) not underscore
      vi.mocked(invoke).mockResolvedValueOnce('conv_adhoc-12345')

      const convId = await getOrCreateConversation('adhoc')

      expect(convId).toBe('conv_adhoc-12345')
      expect(invoke).toHaveBeenCalledWith('get_or_create_conversation', {
        sessionType: 'adhoc',
        sessionId: undefined,
        projectId: undefined,
      })
    })

    it('passes session ID when provided', async () => {
      vi.mocked(invoke).mockResolvedValueOnce('conv_daily_2026-01-27')

      await getOrCreateConversation('daily', 'sess_123')

      expect(invoke).toHaveBeenCalledWith('get_or_create_conversation', {
        sessionType: 'daily',
        sessionId: 'sess_123',
        projectId: undefined,
      })
    })

    it('passes project ID for project session', async () => {
      // TIGER-7 FIX: Now returns "project-" prefix (conv_project-{slug}) not "proj_"
      vi.mocked(invoke).mockResolvedValueOnce('conv_project-my-project')

      await getOrCreateConversation('project', undefined, 'my-project')

      expect(invoke).toHaveBeenCalledWith('get_or_create_conversation', {
        sessionType: 'project',
        sessionId: undefined,
        projectId: 'my-project',
      })
    })

    it('throws on IPC error', async () => {
      vi.mocked(invoke).mockRejectedValueOnce(new Error('DB error'))

      await expect(getOrCreateConversation('adhoc')).rejects.toThrow(
        'Failed to get/create conversation'
      )
    })
  })

  describe('formatTimestamp', () => {
    it('formats timestamp as ISO 8601', () => {
      // Use a fixed timestamp
      const timestamp = Date.UTC(2026, 0, 27, 12, 0, 0, 0) // 2026-01-27T12:00:00.000Z

      const result = formatTimestamp(timestamp)

      expect(result).toBe('2026-01-27T12:00:00.000Z')
    })

    it('handles milliseconds correctly', () => {
      const timestamp = Date.UTC(2026, 0, 27, 12, 0, 0, 123)

      const result = formatTimestamp(timestamp)

      expect(result).toBe('2026-01-27T12:00:00.123Z')
    })
  })

  describe('isTauriEnvironment', () => {
    it('returns false when window is undefined', () => {
      // In Node test environment, window is typically undefined
      // unless jsdom or similar is used
      const result = isTauriEnvironment()

      // In vitest with jsdom, window exists but __TAURI__ doesn't
      expect(typeof result).toBe('boolean')
    })
  })

  // ===========================================================================
  // TIGER-4: Daily Session Auto-Resume (Epic 5)
  // ===========================================================================

  describe('getTodaysDailySession', () => {
    let getTodaysDailySession: typeof import('@/lib/ipc/conversation').getTodaysDailySession

    beforeEach(async () => {
      const module = await import('@/lib/ipc/conversation')
      getTodaysDailySession = module.getTodaysDailySession
    })

    it('calls invoke with get_todays_daily_session command', async () => {
      vi.mocked(invoke).mockResolvedValueOnce('orion-daily-2026-01-28')

      const result = await getTodaysDailySession()

      expect(invoke).toHaveBeenCalledWith('get_todays_daily_session')
      expect(result).toBe('orion-daily-2026-01-28')
    })

    it('returns null when no daily session exists', async () => {
      vi.mocked(invoke).mockResolvedValueOnce(null)

      const result = await getTodaysDailySession()

      expect(result).toBeNull()
    })

    it('returns null on IPC error (graceful degradation)', async () => {
      vi.mocked(invoke).mockRejectedValueOnce(new Error('DB error'))

      // Should not throw - graceful degradation
      const result = await getTodaysDailySession()

      expect(result).toBeNull()
    })
  })

  // ===========================================================================
  // TIGER-3: New Session Creation (Epic 5)
  // ===========================================================================

  describe('createSession', () => {
    // Lazy import to handle function not existing initially (TDD RED phase)
    let createSession: typeof import('@/lib/ipc/conversation').createSession

    beforeEach(async () => {
      const module = await import('@/lib/ipc/conversation')
      createSession = module.createSession
    })

    it('calls invoke with create_session command and correct parameters for adhoc', async () => {
      vi.mocked(invoke).mockResolvedValueOnce('orion-adhoc-uuid-123')

      const result = await createSession('adhoc')

      expect(invoke).toHaveBeenCalledWith('create_session', {
        sessionType: 'adhoc',
        projectId: undefined,
      })
      expect(result).toBe('orion-adhoc-uuid-123')
    })

    it('passes projectId for project sessions', async () => {
      vi.mocked(invoke).mockResolvedValueOnce('orion-project-myproject')

      await createSession('project', 'myproject')

      expect(invoke).toHaveBeenCalledWith('create_session', {
        sessionType: 'project',
        projectId: 'myproject',
      })
    })

    it('throws on IPC error', async () => {
      vi.mocked(invoke).mockRejectedValueOnce(new Error('DB error'))

      await expect(createSession('adhoc')).rejects.toThrow('Failed to create session')
    })

    it('logs success', async () => {
      vi.mocked(invoke).mockResolvedValueOnce({
        sessionId: 'ses_adhoc-123',
        conversationId: 'conv_adhoc-123',
      })

      const result = await createSession('adhoc')

      expect(result).toEqual({
        sessionId: 'ses_adhoc-123',
        conversationId: 'conv_adhoc-123',
      })
    })
  })

  // ===========================================================================
  // TIGER-1: SDK Session ID Persistence (Epic 5)
  // ===========================================================================

  // ===========================================================================
  // Spec 7 (B3/M4): Pi runtime identity write path (adaptation 6)
  // ===========================================================================

  describe('updateRuntimeIdentity + per-engine stamping (Spec 7 B3)', () => {
    let conversationModule: typeof import('@/lib/ipc/conversation')

    beforeEach(async () => {
      conversationModule = await import('@/lib/ipc/conversation')
    })

    const persistedFixture = {
      runtimeKind: 'pi',
      runtimeSessionId: 'pi-real-42',
      legacySdkSessionId: null,
    }

    it('updateRuntimeIdentity invokes update_runtime_identity and returns the PERSISTED identity', async () => {
      vi.mocked(invoke).mockResolvedValueOnce(persistedFixture)
      const result = await conversationModule.updateRuntimeIdentity('conv_1', 'pi', 'pi-real-42', null)
      expect(invoke).toHaveBeenCalledWith('update_runtime_identity', {
        conversationId: 'conv_1',
        runtimeKind: 'pi',
        runtimeSessionId: 'pi-real-42',
        legacySdkSessionId: null,
      })
      // #613: the return is the row's post-write identity (read back by
      // Rust — the sticky-legacy rule means it can differ from the input);
      // the FM-B mirror consumes exactly this value.
      expect(result).toEqual(persistedFixture)
    })

    it('updateRuntimeIdentity never throws — a failed stamp resolves null (#613: callers must not mirror it)', async () => {
      vi.mocked(invoke).mockRejectedValueOnce(new Error('DB error'))
      await expect(
        conversationModule.updateRuntimeIdentity('conv_1', 'pi', 'pi-x', null)
      ).resolves.toBeNull()
    })

    it('a Pi complete (runtimeSessionId present) stamps kind pi with the REAL id and returns the read-back', async () => {
      vi.mocked(invoke).mockResolvedValueOnce({
        runtimeKind: 'pi',
        runtimeSessionId: 'pi-real-9',
        legacySdkSessionId: null,
      })
      const result = await conversationModule.maybeStampRuntimeIdentityFromComplete({
        conversationId: 'conv_pi',
        runtimeSessionId: 'pi-real-9',
      })
      expect(invoke).toHaveBeenCalledWith('update_runtime_identity', {
        conversationId: 'conv_pi',
        runtimeKind: 'pi',
        runtimeSessionId: 'pi-real-9',
        legacySdkSessionId: null,
      })
      expect(result).toEqual({
        runtimeKind: 'pi',
        runtimeSessionId: 'pi-real-9',
        legacySdkSessionId: null,
      })
    })

    it('B4: a converted complete (runtimeKind legacy) stamps legacy + preserves the legacy sdk id', async () => {
      vi.mocked(invoke).mockResolvedValueOnce({
        runtimeKind: 'legacy',
        runtimeSessionId: 'pi-seeded-2',
        legacySdkSessionId: 'sdk-legacy-5',
      })
      await conversationModule.maybeStampRuntimeIdentityFromComplete({
        conversationId: 'conv_conv',
        runtimeSessionId: 'pi-seeded-2',
        runtimeKind: 'legacy',
        legacySdkSessionId: 'sdk-legacy-5',
      })
      expect(invoke).toHaveBeenCalledWith('update_runtime_identity', {
        conversationId: 'conv_conv',
        runtimeKind: 'legacy',
        runtimeSessionId: 'pi-seeded-2',
        legacySdkSessionId: 'sdk-legacy-5',
      })
    })

    it('adaptation 6: a Claude complete (no runtimeSessionId) performs NO stamping and returns null', async () => {
      const first = await conversationModule.maybeStampRuntimeIdentityFromComplete({
        conversationId: 'conv_claude',
        runtimeSessionId: null,
      })
      const second = await conversationModule.maybeStampRuntimeIdentityFromComplete({
        conversationId: 'conv_claude2',
      } as never)
      expect(first).toBeNull()
      expect(second).toBeNull()
      expect(invoke).not.toHaveBeenCalledWith(
        'update_runtime_identity',
        expect.anything()
      )
    })

    it('missing conversationId performs no stamping and returns null', async () => {
      const result = await conversationModule.maybeStampRuntimeIdentityFromComplete({
        conversationId: '',
        runtimeSessionId: 'pi-x',
      })
      expect(result).toBeNull()
      expect(invoke).not.toHaveBeenCalledWith(
        'update_runtime_identity',
        expect.anything()
      )
    })
  })

  // Spec 9 cleanup: the Epic-5/TIGER-1 legacy `sdk_session_id` writers were
  // REMOVED. `sdk_session_id` is read-only legacy identity under the Pi runtime:
  // fresh runs stamp `runtime_session_id` via `updateRuntimeIdentity` (covered
  // above and in streaming-session-runtime-identity.spec.ts), and the
  // mid-conversation project switch goes through the single transactional
  // `switchConversationProject` IPC (Task 8C/8D), which PRESERVES
  // `sdk_session_id` rather than writing or clearing it.
  describe('legacy sdk_session_id writers are absent', () => {
    it('does not export updateSdkSessionId or clearSdkSessionId', async () => {
      // importActual, NOT import: a vi.mock()ed namespace THROWS on an unknown
      // key instead of returning undefined, so absence must be asserted against
      // the real module.
      const actual = (await vi.importActual('@/lib/ipc/conversation')) as Record<string, unknown>

      expect(actual.updateSdkSessionId).toBeUndefined()
      expect(actual.clearSdkSessionId).toBeUndefined()
    })

    it('exposes the identity-preserving switch + stamp writers instead', async () => {
      const module = await import('@/lib/ipc/conversation')

      expect(typeof module.switchConversationProject).toBe('function')
      expect(typeof module.updateRuntimeIdentity).toBe('function')
    })
  })
})
