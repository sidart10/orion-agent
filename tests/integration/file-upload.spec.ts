/**
 * File Upload Integration Tests
 * Test IDs: INT-FU-001 through INT-FU-033
 *
 * End-to-end flows: attachment → send → IPC → state machine → replay
 * Follows existing patterns from message-queue-flow.spec.ts
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// =============================================================================
// HOISTED MOCKS
// =============================================================================

const {
  mockSendMessage,
  mockChatCancel,
  mockSubscribeToChatEvents,
  mockRegister,
  mockUnregister,
  mockSetCurrentRequest,
  mockSetReady,
  mockBufferReset,
  mockSetActiveRequest,
  mockSaveConversationTurn,
} = vi.hoisted(() => ({
  mockSendMessage: vi.fn().mockResolvedValue(undefined),
  mockChatCancel: vi.fn(),
  mockSubscribeToChatEvents: vi.fn().mockResolvedValue(() => {}),
  mockRegister: vi.fn(),
  mockUnregister: vi.fn(),
  mockSetCurrentRequest: vi.fn(),
  mockSetReady: vi.fn(),
  mockBufferReset: vi.fn(),
  mockSetActiveRequest: vi.fn(),
  mockSaveConversationTurn: vi.fn().mockResolvedValue(undefined),
}))

const mockUUIDs = ['uuid-1', 'uuid-2', 'uuid-3', 'uuid-4', 'uuid-5']
let uuidIndex = 0
vi.stubGlobal('crypto', { randomUUID: () => mockUUIDs[uuidIndex++ % mockUUIDs.length] })
vi.stubGlobal('URL', {
  ...URL,
  createObjectURL: vi.fn(() => 'blob:mock-thumbnail'),
  revokeObjectURL: vi.fn(),
})

// =============================================================================
// MODULE MOCKS
// =============================================================================

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn().mockResolvedValue(() => {}) }))
vi.mock('@/lib/ipc/chat', () => ({
  sendMessage: (...args: unknown[]) => mockSendMessage(...args),
  chatCancel: (...args: unknown[]) => mockChatCancel(...args),
  subscribeToChatEvents: (...args: unknown[]) => mockSubscribeToChatEvents(...args),
}))
vi.mock('@/lib/ipc/conversation', () => ({
  saveConversationTurn: (...args: unknown[]) => mockSaveConversationTurn(...args),
  formatTimestamp: vi.fn((ts: number) => new Date(ts).toISOString()),
  updateSdkSessionId: vi.fn(),
  updateConversationTitle: vi.fn(),
}))
vi.mock('@/lib/ipc/request-registry', () => ({
  requestRegistry: { register: mockRegister, unregister: mockUnregister, set: vi.fn() },
}))
vi.mock('@/lib/ipc/event-buffer', () => ({
  chatEventBuffer: { setCurrentRequest: mockSetCurrentRequest, setReady: mockSetReady, reset: mockBufferReset },
}))
vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: { getState: () => ({ setActiveRequest: mockSetActiveRequest }) },
}))
vi.mock('@/lib/ipc/preferences', () => ({ getPreference: vi.fn(), sendPreferenceResponse: vi.fn() }))
vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}))

// Mock file-validation and file-encoding for controlled responses
vi.mock('@/lib/file-validation', () => ({
  validateFile: vi.fn().mockResolvedValue({ valid: true, fileType: 'image' }),
  toRejectionReason: vi.fn((validation: { error?: string }) => ({
    reason: 'unsupported',
    message: validation.error ?? 'This file type is not supported.',
  })),
  IMAGE_BYTE_CAP: 5 * 1024 * 1024,
}))
vi.mock('@/lib/file-encoding', () => ({
  encodeFileToBase64: vi.fn().mockResolvedValue('dGVzdA=='),
  createContentBlockFromFile: vi.fn().mockImplementation((file: File) => {
    const isImage = file.type.startsWith('image/')
    if (isImage) {
      return Promise.resolve({
        type: 'image',
        source: { type: 'base64', media_type: file.type, data: 'dGVzdA==' },
      })
    }
    return Promise.resolve({
      type: 'document',
      source: { type: 'base64', media_type: file.type, data: 'dGVzdA==' },
    })
  }),
}))

import { StreamingSession } from '@/lib/sdk/streaming-session'
import { useAttachmentStore } from '@/stores/attachmentStore'
import type { ContentBlockParam } from '@/lib/sdk/content-blocks'
import { validateFile } from '@/lib/file-validation'

// =============================================================================
// Helpers
// =============================================================================

function createMockFile(name: string, type: string, sizeBytes: number): File {
  const buffer = new Uint8Array(Math.min(sizeBytes, 1024))
  for (let i = 0; i < buffer.length; i++) buffer[i] = i % 256
  const file = new File([buffer], name, { type })
  if (sizeBytes > 1024) {
    Object.defineProperty(file, 'size', { value: sizeBytes, writable: false })
  }
  return file
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function getActor(session: StreamingSession): any { return (session as any).actor }
function getState(session: StreamingSession): string { return session.getSnapshot().value as string }
function flushMicrotasks(): Promise<void> { return new Promise((resolve) => setTimeout(resolve, 10)) }

const COMPLETE_EVENT = {
  type: 'COMPLETE' as const,
  stopReason: 'end_turn',
  sessionId: 'ses_1',
  costUsd: 0.01,
  tokenCount: 100,
  durationMs: 500,
}

async function waitForAttachmentReady(convId: string, timeoutMs = 2000): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const attachments = useAttachmentStore.getState().getAttachments(convId)
    if (attachments.length > 0 && attachments.every((a) => a.status === 'ready' || a.status === 'error')) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`Timed out waiting for attachments to be ready in ${convId}`)
}

// =============================================================================
// Tests
// =============================================================================

describe('File Upload Integration', () => {
  let session: StreamingSession
  const CONV_ID = 'test-conv'

  beforeEach(async () => {
    vi.clearAllMocks()
    uuidIndex = 0

    // Restore default mock implementations after clearAllMocks wipes them
    ;(validateFile as ReturnType<typeof vi.fn>).mockResolvedValue({ valid: true, fileType: 'image' })
    const encoding = await import('@/lib/file-encoding')
    ;(encoding.encodeFileToBase64 as ReturnType<typeof vi.fn>).mockResolvedValue('dGVzdA==')
    ;(encoding.createContentBlockFromFile as ReturnType<typeof vi.fn>).mockImplementation((file: File) => {
      const isImage = file.type.startsWith('image/')
      if (isImage) {
        return Promise.resolve({
          type: 'image',
          source: { type: 'base64', media_type: file.type, data: 'dGVzdA==' },
        })
      }
      return Promise.resolve({
        type: 'document',
        source: { type: 'base64', media_type: file.type, data: 'dGVzdA==' },
      })
    })

    // Reset the attachment store to clean state
    useAttachmentStore.getState().clearAll()
    session = new StreamingSession('test-session', CONV_ID)
  })

  afterEach(() => {
    session.destroy()
    useAttachmentStore.getState().clearAll()
  })

  // ---------------------------------------------------------------------------
  // INT-FU-001: Select file → preview → send → display (happy path)
  // ---------------------------------------------------------------------------
  it('INT-FU-001: image file flows through attachment store → send → IPC with contentBlocks', async () => {
    const file = createMockFile('photo.png', 'image/png', 1024)

    // 1. Add file to attachment store
    await useAttachmentStore.getState().addAttachment(CONV_ID, file)
    await waitForAttachmentReady(CONV_ID)

    // 2. Verify attachment is ready with content block
    const attachments = useAttachmentStore.getState().getAttachments(CONV_ID)
    expect(attachments).toHaveLength(1)
    expect(attachments[0].status).toBe('ready')
    expect(attachments[0].contentBlock).toBeDefined()

    // 3. Get content blocks and send via StreamingSession
    const contentBlocks = useAttachmentStore.getState().getContentBlocks(CONV_ID)
    expect(contentBlocks).toHaveLength(1)
    expect(contentBlocks[0].type).toBe('image')

    await session.send('Check this image', contentBlocks)

    // 4. Verify IPC received content blocks
    expect(mockSendMessage).toHaveBeenCalledTimes(1)
    expect(mockSendMessage).toHaveBeenCalledWith(
      CONV_ID,
      expect.any(String),
      'Check this image',
      expect.objectContaining({
        contentBlocks: expect.arrayContaining([
          expect.objectContaining({
            type: 'image',
            source: expect.objectContaining({
              type: 'base64',
              media_type: 'image/png',
            }),
          }),
        ]),
      })
    )

    // 5. Machine should be in 'sending' state
    expect(getState(session)).toBe('sending')
  })

  // ---------------------------------------------------------------------------
  // INT-FU-002: Drag and drop upload flow (same as addAttachment but verifies
  // the encoding pipeline + thumbnail generation)
  // ---------------------------------------------------------------------------
  it('INT-FU-002: drag-and-drop file triggers encoding and generates thumbnail', async () => {
    const file = createMockFile('dragged.jpg', 'image/jpeg', 2048)

    await useAttachmentStore.getState().addAttachment(CONV_ID, file)
    await waitForAttachmentReady(CONV_ID)

    const attachments = useAttachmentStore.getState().getAttachments(CONV_ID)
    expect(attachments).toHaveLength(1)
    expect(attachments[0].type).toBe('image')
    expect(attachments[0].filename).toBe('dragged.jpg')
    expect(attachments[0].status).toBe('ready')
    // Thumbnail should be created for images
    expect(attachments[0].thumbnailUrl).toBe('blob:mock-thumbnail')
  })

  // ---------------------------------------------------------------------------
  // INT-FU-003: Multiple file upload
  // ---------------------------------------------------------------------------
  it('INT-FU-003: multiple files are encoded and sent as multiple contentBlocks', async () => {
    const files = [
      createMockFile('img1.png', 'image/png', 1024),
      createMockFile('img2.jpg', 'image/jpeg', 2048),
      createMockFile('doc.pdf', 'application/pdf', 4096),
    ]

    // Mock PDF as document type
    ;(validateFile as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ valid: true, fileType: 'image' })
      .mockResolvedValueOnce({ valid: true, fileType: 'image' })
      .mockResolvedValueOnce({ valid: true, fileType: 'document' })

    for (const file of files) {
      await useAttachmentStore.getState().addAttachment(CONV_ID, file)
    }
    await waitForAttachmentReady(CONV_ID)

    const attachments = useAttachmentStore.getState().getAttachments(CONV_ID)
    expect(attachments).toHaveLength(3)

    const contentBlocks = useAttachmentStore.getState().getContentBlocks(CONV_ID)
    expect(contentBlocks).toHaveLength(3)

    await session.send('Analyze these files', contentBlocks)

    expect(mockSendMessage).toHaveBeenCalledWith(
      CONV_ID,
      expect.any(String),
      'Analyze these files',
      expect.objectContaining({
        contentBlocks: expect.arrayContaining([
          expect.objectContaining({ type: 'image' }),
          expect.objectContaining({ type: 'document' }),
        ]),
      })
    )
  })

  // ---------------------------------------------------------------------------
  // INT-FU-010: File too large shows error
  // ---------------------------------------------------------------------------
  it('INT-FU-010: oversized file is rejected by store size limit', async () => {
    // 60MB exceeds the 50MB total store limit (BF-2), so addAttachment rejects
    // synchronously before validation even runs
    const hugeFile = createMockFile('huge.png', 'image/png', 60 * 1024 * 1024)

    await expect(
      useAttachmentStore.getState().addAttachment(CONV_ID, hugeFile)
    ).rejects.toThrow('Total attachment size cannot exceed 50MB')

    // Rejected file should not be in attachments
    const attachments = useAttachmentStore.getState().getAttachments(CONV_ID)
    expect(attachments).toHaveLength(0)

    // Error should be set in store
    expect(useAttachmentStore.getState().error).toContain('50MB')

    // No content blocks to send
    const contentBlocks = useAttachmentStore.getState().getContentBlocks(CONV_ID)
    expect(contentBlocks).toHaveLength(0)
  })

  // ---------------------------------------------------------------------------
  // INT-FU-011: Unsupported format shows error
  // ---------------------------------------------------------------------------
  it('INT-FU-011: unsupported format rejected by validation', async () => {
    const badFile = createMockFile('virus.exe', 'application/x-msdownload', 1024)

    ;(validateFile as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      valid: false,
      error: 'Unsupported file type: application/x-msdownload',
      fileType: undefined,
    })

    await useAttachmentStore.getState().addAttachment(CONV_ID, badFile)
    // Wait for the async encoding pipeline to reject
    await flushMicrotasks()
    await flushMicrotasks()
    await flushMicrotasks()

    const attachments = useAttachmentStore.getState().getAttachments(CONV_ID)
    expect(attachments).toHaveLength(1)
    expect(attachments[0]).toMatchObject({
      filename: 'virus.exe',
      status: 'rejected',
      rejectionReason: 'unsupported',
      contentBlock: undefined,
    })
    expect(useAttachmentStore.getState().error).toBe('Unsupported file type: application/x-msdownload')
  })

  // ---------------------------------------------------------------------------
  // INT-FU-020: Claude response streams while attachment visible
  // ---------------------------------------------------------------------------
  it('INT-FU-020: streaming proceeds normally after sending message with attachment', async () => {
    const file = createMockFile('test.png', 'image/png', 1024)

    await useAttachmentStore.getState().addAttachment(CONV_ID, file)
    await waitForAttachmentReady(CONV_ID)

    const contentBlocks = useAttachmentStore.getState().getContentBlocks(CONV_ID)
    await session.send('Describe this image', contentBlocks)

    expect(getState(session)).toBe('sending')

    // Simulate stream start from sidecar
    getActor(session).send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    expect(getState(session)).toBe('streaming')

    // Simulate text chunks
    getActor(session).send({ type: 'TEXT', text: 'I see a ' })
    getActor(session).send({ type: 'TEXT', text: 'test image' })

    // Complete
    getActor(session).send(COMPLETE_EVENT)

    // Machine transitions to 'complete' state (XState final-like state)
    await flushMicrotasks()
    expect(getState(session)).toBe('complete')
  })

  // ---------------------------------------------------------------------------
  // INT-FU-030: Clipboard paste → preview → send
  // ---------------------------------------------------------------------------
  it('INT-FU-030: pasted image flows through same pipeline as file selection', async () => {
    // Simulate what handlePaste does: create a File from clipboard and add it
    const pastedFile = new File(
      [new Uint8Array([0x89, 0x50, 0x4E, 0x47])],
      'pasted-image-1707840000000-0.png',
      { type: 'image/png' }
    )

    await useAttachmentStore.getState().addAttachment(CONV_ID, pastedFile)
    await waitForAttachmentReady(CONV_ID)

    const attachments = useAttachmentStore.getState().getAttachments(CONV_ID)
    expect(attachments).toHaveLength(1)
    expect(attachments[0].filename).toBe('pasted-image-1707840000000-0.png')

    const contentBlocks = useAttachmentStore.getState().getContentBlocks(CONV_ID)
    await session.send('What is this?', contentBlocks)

    expect(mockSendMessage).toHaveBeenCalledWith(
      CONV_ID,
      expect.any(String),
      'What is this?',
      expect.objectContaining({
        contentBlocks: expect.arrayContaining([
          expect.objectContaining({ type: 'image' }),
        ]),
      })
    )
  })

  // ---------------------------------------------------------------------------
  // INT-FU-031: Session switch preserves attachments in store
  // ---------------------------------------------------------------------------
  it('INT-FU-031: attachments are scoped by conversationId and preserved on switch', async () => {
    const CONV_A = 'conv-a'
    const CONV_B = 'conv-b'

    const fileA = createMockFile('a.png', 'image/png', 1024)
    const fileB = createMockFile('b.jpg', 'image/jpeg', 2048)

    await useAttachmentStore.getState().addAttachment(CONV_A, fileA)
    await waitForAttachmentReady(CONV_A)

    await useAttachmentStore.getState().addAttachment(CONV_B, fileB)
    await waitForAttachmentReady(CONV_B)

    // Both conversations should have their own attachments
    const attachmentsA = useAttachmentStore.getState().getAttachments(CONV_A)
    const attachmentsB = useAttachmentStore.getState().getAttachments(CONV_B)

    expect(attachmentsA).toHaveLength(1)
    expect(attachmentsA[0].filename).toBe('a.png')

    expect(attachmentsB).toHaveLength(1)
    expect(attachmentsB[0].filename).toBe('b.jpg')

    // Switching conversations doesn't clear the other
    useAttachmentStore.getState().clearAttachments(CONV_A)
    expect(useAttachmentStore.getState().getAttachments(CONV_A)).toHaveLength(0)
    expect(useAttachmentStore.getState().getAttachments(CONV_B)).toHaveLength(1)
  })

  // ---------------------------------------------------------------------------
  // INT-FU-033: Mixed text + image + PDF message
  // ---------------------------------------------------------------------------
  it('INT-FU-033: mixed text + image + PDF all arrive in single IPC call', async () => {
    const imageFile = createMockFile('photo.png', 'image/png', 1024)
    const pdfFile = createMockFile('report.pdf', 'application/pdf', 4096)

    ;(validateFile as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ valid: true, fileType: 'image' })
      .mockResolvedValueOnce({ valid: true, fileType: 'document' })

    await useAttachmentStore.getState().addAttachment(CONV_ID, imageFile)
    await useAttachmentStore.getState().addAttachment(CONV_ID, pdfFile)
    await waitForAttachmentReady(CONV_ID)

    const contentBlocks = useAttachmentStore.getState().getContentBlocks(CONV_ID)
    expect(contentBlocks).toHaveLength(2)

    // Send with text + attachments
    await session.send('Summarize the report and describe the photo', contentBlocks)

    expect(mockSendMessage).toHaveBeenCalledTimes(1)
    const callArgs = mockSendMessage.mock.calls[0]
    expect(callArgs[2]).toBe('Summarize the report and describe the photo')

    const options = callArgs[3]
    expect(options.contentBlocks).toHaveLength(2)

    // Verify both types present
    const types = options.contentBlocks.map((b: ContentBlockParam) => b.type)
    expect(types).toContain('image')
    expect(types).toContain('document')
  })
})
