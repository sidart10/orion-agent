/// <reference types="vitest/config" />
/**
 * Attachment lifecycle — transcript render / optimistic / follow-up / queue /
 * persist→restore (TASK-004, USER PRIORITY)
 *
 * This pipeline EXISTS but was untested; the TASK-001 attachment status-union
 * change ('encoding' | 'ready' | 'error' | 'rejected') and the contentBlocks
 * plumbing could silently regress the rendering/streaming/restore lifecycle.
 * Each section is the lightest real assertion (action output, mocked IPC
 * payload, serialize round-trip) — NOT a full integration harness.
 *
 *  (a) TRANSCRIPT RENDER — UserMessage renders LazyMessageAttachments for a sent
 *      message with contentBlocks; MessageAttachments renders an IMAGE block as
 *      a preview and a DOCUMENT block as a chip from contentBlocks.
 *  (b) OPTIMISTIC/LIVE — addUserMessage puts contentBlocks on BOTH the transcript
 *      message AND pendingUserMessage (chip shows the instant SEND fires).
 *  (c) FOLLOW-UP — StreamingSession.send on a session WITH sdkSessionId still
 *      calls sendMessage with BOTH { sessionId } AND { contentBlocks } in one IPC
 *      payload (regression guard for "follow-ups drop attachments").
 *  (d) QUEUE — a 2nd attachment-bearing SEND while busy preserves contentBlocks
 *      through the queue.
 *  (e) PERSIST→RESTORE — JSON.stringify(contentBlocks) on save round-trips with
 *      the JSON.parse + Array.isArray guard on restore.
 *
 * @see src/components/chat/{UserMessage,MessageAttachments}.tsx
 * @see src/machines/streaming/actions/{messages,queue}.ts
 * @see src/lib/sdk/streaming-session.ts
 * @see src/lib/sdk/streaming-session/conversation-persistence.ts (serialize)
 * @see src/hooks/useStreamingSession.ts (restore parse)
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { createActor } from 'xstate'
import type { ContentBlockParam } from '@/lib/sdk/content-blocks'

// =============================================================================
// Module mocks — needed for the StreamingSession (c)/(d) sections. They are
// inert for the pure component/machine/serialize sections.
// =============================================================================

const mockInvoke = vi.fn().mockResolvedValue(undefined)
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}))

const mockSendMessage = vi.fn().mockResolvedValue(undefined)
vi.mock('@/lib/ipc/chat', () => ({
  chatCancel: vi.fn().mockResolvedValue(undefined),
  sendMessage: (...args: unknown[]) => mockSendMessage(...args),
  subscribeToChatEvents: vi.fn().mockResolvedValue(() => {}),
}))

vi.mock('@/lib/ipc/request-registry', () => ({
  requestRegistry: {
    register: vi.fn(),
    unregister: vi.fn(),
    cleanup: vi.fn(),
  },
}))

vi.mock('@/lib/ipc/event-buffer', () => ({
  chatEventBuffer: {
    setCurrentRequest: vi.fn(),
    setReady: vi.fn(),
    unregisterSession: vi.fn(),
    registerSession: vi.fn(),
    reset: vi.fn(),
  },
}))

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: {
    getState: () => ({ setActiveRequest: vi.fn() }),
  },
}))

vi.mock('@/lib/ipc/conversation', () => ({
  saveConversationTurn: vi.fn().mockResolvedValue(undefined),
  updateSdkSessionId: vi.fn(),
  updateConversationTitle: vi.fn(),
  formatTimestamp: vi.fn((ts: number) => new Date(ts).toISOString()),
}))

vi.mock('@/lib/ipc/preferences', () => ({
  getPreference: vi.fn(),
  sendPreferenceResponse: vi.fn(),
}))

vi.mock('@/lib/ipc/permission', () => ({
  respondToPermission: vi.fn(),
  saveToolMemory: vi.fn(),
}))

vi.mock('@/lib/ipc/question', () => ({
  respondToQuestion: vi.fn(),
  respondToQuestionBatch: vi.fn(),
}))

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

// UserMessage children — shallow so (a) is a wiring test, not a behavior test.
vi.mock('@/components/chat/CopyButton', () => ({
  CopyButton: () => <button data-testid="copy-button" />,
}))
vi.mock('@/components/chat/ImageLightbox', () => ({
  ImageLightbox: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? <div data-testid="image-lightbox" /> : null,
}))
vi.mock('@/components/chat/PDFAttachmentActions', () => ({
  PDFAttachmentActions: ({ filename }: { filename?: string }) => (
    <div data-testid="pdf-attachment-actions" data-filename={filename} />
  ),
}))

// =============================================================================
// Imports AFTER mocks
// =============================================================================

import { UserMessage } from '@/components/chat/UserMessage'
import { streamingMachine } from '@/machines/streamingMachine'
import { StreamingSession } from '@/lib/sdk/streaming-session'

// =============================================================================
// Fixtures
// =============================================================================

const IMAGE_BLOCK: ContentBlockParam = {
  type: 'image',
  source: {
    type: 'base64',
    media_type: 'image/png',
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  },
}

const DOC_BLOCK: ContentBlockParam = {
  type: 'document',
  source: {
    type: 'base64',
    media_type: 'application/pdf',
    data: 'JVBERi0xLjQKJcfsj6IKMSAwIG9iago=',
  },
}

// =============================================================================
// (a) TRANSCRIPT RENDER — UserMessage → LazyMessageAttachments → MessageAttachments
// =============================================================================

describe('(a) transcript render — sent message renders its attachments', () => {
  it('UserMessage renders LazyMessageAttachments when contentBlocks present', async () => {
    render(<UserMessage content="see attached" contentBlocks={[IMAGE_BLOCK]} />)
    // The lazy wrapper mounts; IntersectionObserver is undefined in jsdom so it
    // renders eagerly (the fallback branch flips isVisible=true on mount).
    expect(await screen.findByTestId('lazy-attachments')).toBeInTheDocument()
  })

  it('UserMessage does NOT render attachments when contentBlocks absent/empty', () => {
    const { rerender } = render(<UserMessage content="plain" />)
    expect(screen.queryByTestId('lazy-attachments')).not.toBeInTheDocument()
    rerender(<UserMessage content="plain" contentBlocks={[]} />)
    expect(screen.queryByTestId('lazy-attachments')).not.toBeInTheDocument()
  })

  it('an IMAGE contentBlock renders as a preview image', async () => {
    render(<UserMessage content="photo" contentBlocks={[IMAGE_BLOCK]} />)
    const img = await screen.findByRole('img')
    expect(img).toHaveAttribute('src', expect.stringContaining('data:image/png;base64,'))
  })

  it('a DOCUMENT contentBlock renders as a PDF chip/card', async () => {
    render(<UserMessage content="doc" contentBlocks={[DOC_BLOCK]} />)
    expect(await screen.findByTestId('pdf-card')).toBeInTheDocument()
    expect(screen.getByTestId('pdf-attachment-actions')).toBeInTheDocument()
  })

  it('mixed image + document both render from contentBlocks', async () => {
    render(<UserMessage content="both" contentBlocks={[IMAGE_BLOCK, DOC_BLOCK]} />)
    expect(await screen.findByRole('img')).toBeInTheDocument()
    expect(screen.getByTestId('pdf-card')).toBeInTheDocument()
  })
})

// =============================================================================
// (b) OPTIMISTIC/LIVE — addUserMessage carries contentBlocks onto BOTH the
//     transcript message AND pendingUserMessage.
// =============================================================================

describe('(b) optimistic addUserMessage carries contentBlocks (chip shows instantly)', () => {
  function createTestActor() {
    const actor = createActor(streamingMachine, { input: {} })
    actor.start()
    return actor
  }

  it('SEND with contentBlocks → transcript message has the same contentBlocks', () => {
    const actor = createTestActor()
    actor.send({ type: 'SEND', prompt: 'look at this', contentBlocks: [IMAGE_BLOCK] })

    const ctx = actor.getSnapshot().context
    const userMsg = ctx.messages[ctx.messages.length - 1]
    expect(userMsg.role).toBe('user')
    expect(userMsg.content).toBe('look at this')
    expect(userMsg.contentBlocks).toEqual([IMAGE_BLOCK])
  })

  it('SEND with contentBlocks → pendingUserMessage ALSO carries the contentBlocks', () => {
    const actor = createTestActor()
    actor.send({ type: 'SEND', prompt: 'look at this', contentBlocks: [IMAGE_BLOCK, DOC_BLOCK] })

    const ctx = actor.getSnapshot().context
    expect(ctx.pendingUserMessage).not.toBeNull()
    expect(ctx.pendingUserMessage?.contentBlocks).toEqual([IMAGE_BLOCK, DOC_BLOCK])
  })

  it('SEND without contentBlocks → both message + pendingUserMessage have undefined blocks', () => {
    const actor = createTestActor()
    actor.send({ type: 'SEND', prompt: 'text only' })

    const ctx = actor.getSnapshot().context
    const userMsg = ctx.messages[ctx.messages.length - 1]
    expect(userMsg.contentBlocks).toBeUndefined()
    expect(ctx.pendingUserMessage?.contentBlocks).toBeUndefined()
  })
})

// =============================================================================
// (c) FOLLOW-UP — StreamingSession.send WITH sdkSessionId → sendMessage payload
//     carries BOTH { sessionId } AND { contentBlocks } (regression guard).
// =============================================================================

describe('(c) follow-up send forwards BOTH sessionId AND contentBlocks', () => {
  let session: StreamingSession

  beforeEach(() => {
    vi.clearAllMocks()
    mockSendMessage.mockResolvedValue(undefined)
  })

  afterEach(() => {
    try {
      session?.destroy()
    } catch {
      /* ignore */
    }
  })

  it('first send (no sdkSessionId yet) → sendMessage has contentBlocks, sessionId undefined', async () => {
    session = new StreamingSession('s1', 'conv-1')
    await session.send('first turn', [IMAGE_BLOCK])

    expect(mockSendMessage).toHaveBeenCalledTimes(1)
    const [, , content, opts] = mockSendMessage.mock.calls[0]
    expect(content).toBe('first turn')
    expect((opts as { sessionId?: string }).sessionId).toBeUndefined()
    expect((opts as { contentBlocks?: unknown[] }).contentBlocks).toEqual([IMAGE_BLOCK])
  })

  it('follow-up send WITH sdkSessionId set → payload carries BOTH sessionId AND contentBlocks', async () => {
    session = new StreamingSession('s1', 'conv-1')

    // First turn establishes the SDK session.
    await session.send('first turn')
    // onSessionComplete clears currentRequestId so the next send is direct, not queued.
    ;(session as unknown as { currentRequestId: string | null }).currentRequestId = null
    // Server returned an SDK session id; the session resumes with it on follow-ups.
    session.setRuntimeSessionId('sdk-session-abc')
    expect(session.getRuntimeSessionId()).toBe('sdk-session-abc')

    mockSendMessage.mockClear()

    // Follow-up turn WITH an attachment.
    await session.send('follow up about the image', [IMAGE_BLOCK])

    expect(mockSendMessage).toHaveBeenCalledTimes(1)
    const [conversationId, , content, opts] = mockSendMessage.mock.calls[0]
    expect(conversationId).toBe('conv-1')
    expect(content).toBe('follow up about the image')
    // The regression guard: BOTH must be present in the SAME IPC payload.
    expect((opts as { sessionId?: string }).sessionId).toBe('sdk-session-abc')
    expect((opts as { contentBlocks?: unknown[] }).contentBlocks).toEqual([IMAGE_BLOCK])
  })

  it('follow-up WITHOUT attachment still forwards sessionId (contentBlocks omitted)', async () => {
    session = new StreamingSession('s1', 'conv-1')
    await session.send('first turn')
    ;(session as unknown as { currentRequestId: string | null }).currentRequestId = null
    session.setRuntimeSessionId('sdk-session-xyz')
    mockSendMessage.mockClear()

    await session.send('text-only follow up')

    const [, , , opts] = mockSendMessage.mock.calls[0]
    expect((opts as { sessionId?: string }).sessionId).toBe('sdk-session-xyz')
    // No attachment → contentBlocks omitted (undefined), never forced empty.
    expect((opts as { contentBlocks?: unknown[] }).contentBlocks).toBeUndefined()
  })
})

// =============================================================================
// (d) QUEUE — a 2nd attachment-bearing SEND while busy preserves contentBlocks
//     through the queue (enqueueMessage retains them).
// =============================================================================

describe('(d) queued follow-up keeps contentBlocks', () => {
  function createTestActor() {
    const actor = createActor(streamingMachine, { input: {} })
    actor.start()
    return actor
  }

  it('SEND during streaming enqueues a message that RETAINS contentBlocks', () => {
    const actor = createTestActor()
    // First message → sending → streaming (machine is now busy).
    actor.send({ type: 'SEND', prompt: 'first' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })

    // Second attachment-bearing SEND while busy → queued.
    actor.send({ type: 'SEND', prompt: 'queued with image', contentBlocks: [IMAGE_BLOCK] })

    const ctx = actor.getSnapshot().context
    expect(ctx.pendingMessages.length).toBeGreaterThanOrEqual(1)
    const queued = ctx.pendingMessages[ctx.pendingMessages.length - 1]
    expect(queued.content).toBe('queued with image')
    expect(queued.contentBlocks).toEqual([IMAGE_BLOCK])
  })

  it('dequeue carries the queued contentBlocks back into the transcript + pendingUserMessage', () => {
    const actor = createTestActor()
    actor.send({ type: 'SEND', prompt: 'first' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({ type: 'SEND', prompt: 'queued with doc', contentBlocks: [DOC_BLOCK] })

    // Complete the active turn → machine auto-dequeues the pending message.
    actor.send({
      type: 'COMPLETE',
      stopReason: 'end_turn',
      sessionId: 'ses_1',
      costUsd: 0.01,
      tokenCount: 100,
      inputTokens: 0,
      durationMs: 500,
    })

    const ctx = actor.getSnapshot().context
    // The dequeued message landed in the transcript with its contentBlocks.
    const lastUser = [...ctx.messages].reverse().find((m) => m.role === 'user' && m.content === 'queued with doc')
    expect(lastUser).toBeDefined()
    expect(lastUser?.contentBlocks).toEqual([DOC_BLOCK])
    // And the dequeued content blocks are threaded for the IPC pipeline.
    expect(ctx._dequeuedContentBlocks).toEqual([DOC_BLOCK])
  })
})

// =============================================================================
// (e) PERSIST→RESTORE — JSON.stringify(contentBlocks) on save round-trips with
//     the JSON.parse + Array.isArray guard on restore.
// =============================================================================

describe('(e) persist→restore round-trips contentBlocks', () => {
  // Mirror of the SAVE serialization in conversation-persistence.ts (L103-105):
  //   contentBlocks: pendingUserMessage.contentBlocks ? JSON.stringify(...) : undefined
  function serializeForSave(contentBlocks?: ContentBlockParam[]): string | undefined {
    return contentBlocks ? JSON.stringify(contentBlocks) : undefined
  }

  // Mirror of the RESTORE parse in useStreamingSession.ts (L407-417):
  //   if (msg.contentBlocks) { parsed = JSON.parse(...); if (Array.isArray) keep }
  function parseOnRestore(raw?: string): ContentBlockParam[] | undefined {
    if (!raw) return undefined
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) return parsed as ContentBlockParam[]
    } catch {
      /* swallow — restore tolerates a bad blob */
    }
    return undefined
  }

  it('image + document blocks survive serialize → parse intact', () => {
    const original = [IMAGE_BLOCK, DOC_BLOCK]
    const serialized = serializeForSave(original)
    expect(typeof serialized).toBe('string')

    const restored = parseOnRestore(serialized)
    expect(restored).toEqual(original)
  })

  it('undefined contentBlocks → serialize yields undefined → restore yields undefined', () => {
    const serialized = serializeForSave(undefined)
    expect(serialized).toBeUndefined()
    expect(parseOnRestore(serialized)).toBeUndefined()
  })

  it('restore tolerates a malformed blob (returns undefined, never throws)', () => {
    expect(parseOnRestore('{not valid json')).toBeUndefined()
  })

  it('restore rejects a non-array JSON value (Array.isArray guard)', () => {
    // A stray object that round-trips as JSON but is not a block array.
    expect(parseOnRestore(JSON.stringify({ type: 'image' }))).toBeUndefined()
  })

  it('round-trip preserves exact base64 image data (no truncation/mutation)', () => {
    const restored = parseOnRestore(serializeForSave([IMAGE_BLOCK]))
    expect(restored).toHaveLength(1)
    const block = restored?.[0]
    expect(block?.type).toBe('image')
    if (block?.type === 'image' && block.source.type === 'base64') {
      expect(block.source.data).toBe(
        (IMAGE_BLOCK as { source: { data: string } }).source.data,
      )
    }
  })
})
