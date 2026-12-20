/**
 * useNotificationListener — multi-session toast filter (ISS-20260419-011)
 *
 * Verifies that orion://notification toasts are filtered by the active
 * conversationId, preventing cross-session contamination when multiple
 * windows are open.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook } from '@testing-library/react'
import type { EventCallback } from '@tauri-apps/api/event'

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

// Capture the registered listener so tests can drive it directly.
const capturedListeners = new Map<string, EventCallback<unknown>>()
const unlisten = vi.fn()

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn((event: string, handler: EventCallback<unknown>) => {
    capturedListeners.set(event, handler)
    return Promise.resolve(unlisten)
  }),
}))

const toastInfo = vi.fn()
const toastError = vi.fn()
const toastWarning = vi.fn()
vi.mock('sonner', () => ({
  toast: {
    info: (msg: string, opts?: unknown) => toastInfo(msg, opts),
    error: (msg: string, opts?: unknown) => toastError(msg, opts),
    warning: (msg: string, opts?: unknown) => toastWarning(msg, opts),
  },
}))

const updateContextSummaryMock = vi.fn().mockResolvedValue(undefined)
vi.mock('@/lib/ipc/session', () => ({
  updateContextSummary: (...args: unknown[]) => updateContextSummaryMock(...args),
}))

// Active conversationId is mutable per-test.
let mockActiveConversationId: string | null = 'conv-A'
vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: {
    getState: () => ({
      activeSession: mockActiveConversationId
        ? { conversationId: mockActiveConversationId }
        : null,
    }),
  },
}))

// ---------------------------------------------------------------------------
// Import under test (after mocks)
// ---------------------------------------------------------------------------

import { useNotificationListener } from '@/hooks/useNotificationListener'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface NotificationPayload {
  conversationId?: string
  requestId: string
  title: string
  message: string
  notificationType: string
}

function fireNotification(payload: NotificationPayload) {
  const handler = capturedListeners.get('orion://notification') as
    | EventCallback<NotificationPayload>
    | undefined
  if (!handler) throw new Error('orion://notification listener not registered')
  handler({ event: 'orion://notification', id: 1, payload } as Parameters<
    EventCallback<NotificationPayload>
  >[0])
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('useNotificationListener — conversationId filter (ISS-20260419-011)', () => {
  beforeEach(() => {
    capturedListeners.clear()
    toastInfo.mockClear()
    toastError.mockClear()
    toastWarning.mockClear()
    unlisten.mockClear()
    mockActiveConversationId = 'conv-A'
  })

  it('shows toast when conversationId matches active session', () => {
    renderHook(() => useNotificationListener())

    fireNotification({
      conversationId: 'conv-A',
      requestId: 'req-1',
      title: 'Orion',
      message: 'hello from A',
      notificationType: 'info',
    })

    expect(toastInfo).toHaveBeenCalledTimes(1)
    expect(toastInfo).toHaveBeenCalledWith('hello from A', { description: undefined })
  })

  it('suppresses toast when conversationId is for a different session', () => {
    renderHook(() => useNotificationListener())

    fireNotification({
      conversationId: 'conv-B',
      requestId: 'req-2',
      title: 'Orion',
      message: 'should be hidden',
      notificationType: 'info',
    })

    expect(toastInfo).not.toHaveBeenCalled()
    expect(toastError).not.toHaveBeenCalled()
    expect(toastWarning).not.toHaveBeenCalled()
  })

  it('routes error/warning notifications through the matching toast variants when scoped to active session', () => {
    renderHook(() => useNotificationListener())

    fireNotification({
      conversationId: 'conv-A',
      requestId: 'req-3',
      title: 'Build failed',
      message: 'tsc exited 1',
      notificationType: 'error',
    })
    fireNotification({
      conversationId: 'conv-A',
      requestId: 'req-4',
      title: 'Slow query',
      message: '10s threshold',
      notificationType: 'warning',
    })

    expect(toastError).toHaveBeenCalledWith('tsc exited 1', { description: 'Build failed' })
    expect(toastWarning).toHaveBeenCalledWith('10s threshold', { description: 'Slow query' })
  })

  it('passes payloads without conversationId straight through (global notifications)', () => {
    renderHook(() => useNotificationListener())

    fireNotification({
      requestId: 'req-global',
      title: 'Orion',
      message: 'sidecar restarted',
      notificationType: 'info',
    })

    expect(toastInfo).toHaveBeenCalledWith('sidecar restarted', { description: undefined })
  })

  it('passes through when no session is active (activeSession=null)', () => {
    mockActiveConversationId = null
    renderHook(() => useNotificationListener())

    fireNotification({
      conversationId: 'conv-A',
      requestId: 'req-5',
      title: 'Orion',
      message: 'no active session',
      notificationType: 'info',
    })

    // No active session means we can't filter — the toast surfaces.
    expect(toastInfo).toHaveBeenCalledWith('no active session', { description: undefined })
  })
})

// ---------------------------------------------------------------------------
// IMPL-009 (WFS-harness-grade-continuity-2026-05-27):
// `context-summary-updated` listener tolerates the OPTIONAL `continuity`
// structured snapshot. Today's contract is unchanged — the listener calls
// updateContextSummary(conversationId, summary). Whether `continuity` is
// absent, present, or present-but-empty must produce identical behavior.
// ---------------------------------------------------------------------------

interface ContextSummaryEventPayload {
  requestId: string
  conversationId: string
  summary: string
  continuity?: Record<string, unknown>
}

function fireContextSummary(payload: ContextSummaryEventPayload) {
  const handler = capturedListeners.get('context-summary-updated') as
    | EventCallback<ContextSummaryEventPayload>
    | undefined
  if (!handler) throw new Error('context-summary-updated listener not registered')
  handler({ event: 'context-summary-updated', id: 1, payload } as Parameters<
    EventCallback<ContextSummaryEventPayload>
  >[0])
}

describe('useNotificationListener — context-summary-updated continuity tolerance (IMPL-009)', () => {
  beforeEach(() => {
    capturedListeners.clear()
    updateContextSummaryMock.mockClear()
    mockActiveConversationId = 'conv-A'
  })

  it('old payload (no continuity field) calls updateContextSummary with conversationId+summary', () => {
    renderHook(() => useNotificationListener())

    fireContextSummary({
      requestId: 'req-old',
      conversationId: 'conv-old',
      summary: 'compacted text',
    })

    expect(updateContextSummaryMock).toHaveBeenCalledTimes(1)
    expect(updateContextSummaryMock).toHaveBeenCalledWith('conv-old', 'compacted text')
  })

  it('new payload (with continuity) still calls updateContextSummary with conversationId+summary; continuity is ignored', () => {
    renderHook(() => useNotificationListener())

    fireContextSummary({
      requestId: 'req-new',
      conversationId: 'conv-new',
      summary: 'compacted text',
      continuity: {
        currentObjective: 'Test IMPL-009',
        userDirectives: ['one', 'two'],
        decisions: [{ text: 'pick A', source: 'assistant' }],
        compactSummaries: [{ summary: 'prior', engine: 'claude' }],
        updatedAt: '2026-05-27T00:00:00Z',
      },
    })

    expect(updateContextSummaryMock).toHaveBeenCalledTimes(1)
    // CRITICAL: IPC call is still (conversationId, summary) only — no extra args.
    expect(updateContextSummaryMock).toHaveBeenCalledWith('conv-new', 'compacted text')
  })

  it('new payload with empty continuity {} produces identical behavior; no errors', () => {
    renderHook(() => useNotificationListener())

    expect(() =>
      fireContextSummary({
        requestId: 'req-empty',
        conversationId: 'conv-empty',
        summary: 'compacted text',
        continuity: {},
      }),
    ).not.toThrow()

    expect(updateContextSummaryMock).toHaveBeenCalledTimes(1)
    expect(updateContextSummaryMock).toHaveBeenCalledWith('conv-empty', 'compacted text')
  })

  it('skips IPC call when conversationId is missing (existing guard preserved)', () => {
    renderHook(() => useNotificationListener())

    fireContextSummary({
      requestId: 'req-noconv',
      conversationId: '',
      summary: 'something',
      continuity: { currentObjective: 'guard test' },
    })

    expect(updateContextSummaryMock).not.toHaveBeenCalled()
  })

  it('skips IPC call when summary is empty (existing guard preserved)', () => {
    renderHook(() => useNotificationListener())

    fireContextSummary({
      requestId: 'req-nosum',
      conversationId: 'conv-nosum',
      summary: '',
      continuity: { currentObjective: 'guard test' },
    })

    expect(updateContextSummaryMock).not.toHaveBeenCalled()
  })
})
