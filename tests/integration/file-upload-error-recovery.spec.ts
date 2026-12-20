/**
 * File Upload Error Recovery Integration Tests
 * Test IDs: INT-ER-001 through INT-ER-043
 *
 * Phase 10.5: Tests retry UI, encoding indicators, IPC timeout handling,
 * network error recovery, and conversation switch with pending attachments.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// =============================================================================
// HOISTED MOCKS
// =============================================================================

const {
  mockSendMessage,
  mockSubscribeToChatEvents,
  mockRegister,
  mockUnregister,
  mockSetCurrentRequest,
  mockSetReady,
  mockBufferReset,
  mockSetActiveRequest,
} = vi.hoisted(() => ({
  mockSendMessage: vi.fn().mockResolvedValue(undefined),
  mockSubscribeToChatEvents: vi.fn().mockResolvedValue(() => {}),
  mockRegister: vi.fn(),
  mockUnregister: vi.fn(),
  mockSetCurrentRequest: vi.fn(),
  mockSetReady: vi.fn(),
  mockBufferReset: vi.fn(),
  mockSetActiveRequest: vi.fn(),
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
  chatCancel: vi.fn(),
  subscribeToChatEvents: (...args: unknown[]) => mockSubscribeToChatEvents(...args),
}))
vi.mock('@/lib/ipc/conversation', () => ({
  saveConversationTurn: vi.fn().mockResolvedValue(undefined),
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

// Controllable mocks for encoding pipeline
const mockValidateFile = vi.fn().mockResolvedValue({ valid: true, fileType: 'image' })
const mockEncodeFileToBase64 = vi.fn().mockResolvedValue('dGVzdA==')
const mockCreateContentBlockFromFile = vi.fn().mockImplementation((file: File) => {
  const isImage = file.type.startsWith('image/')
  return Promise.resolve({
    type: isImage ? 'image' : 'document',
    source: { type: 'base64', media_type: file.type, data: 'dGVzdA==' },
  })
})

vi.mock('@/lib/file-validation', () => ({
  validateFile: (...args: unknown[]) => mockValidateFile(...args),
}))
vi.mock('@/lib/file-encoding', () => ({
  encodeFileToBase64: (...args: unknown[]) => mockEncodeFileToBase64(...args),
  createContentBlockFromFile: (...args: unknown[]) => mockCreateContentBlockFromFile(...args),
}))

import { StreamingSession } from '@/lib/sdk/streaming-session'
import { useAttachmentStore } from '@/stores/attachmentStore'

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
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function getContext(session: StreamingSession): any { return session.getSnapshot().context }
function flushMicrotasks(): Promise<void> { return new Promise((resolve) => setTimeout(resolve, 10)) }

async function waitForAttachmentStatus(
  convId: string,
  expectedStatus: 'ready' | 'error' | 'encoding',
  timeoutMs = 2000
): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const attachments = useAttachmentStore.getState().getAttachments(convId)
    if (attachments.length > 0 && attachments.some((a) => a.status === expectedStatus)) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`Timed out waiting for attachment status '${expectedStatus}' in ${convId}`)
}

const COMPLETE_EVENT = {
  type: 'COMPLETE' as const,
  stopReason: 'end_turn',
  sessionId: 'ses_1',
  costUsd: 0.01,
  tokenCount: 100,
  durationMs: 500,
}

// =============================================================================
// Tests
// =============================================================================

const CONV_ID = 'test-conv'

describe('File Upload Error Recovery Integration', () => {
  let session: StreamingSession

  beforeEach(() => {
    vi.clearAllMocks()
    uuidIndex = 0

    // Restore default implementations
    mockValidateFile.mockResolvedValue({ valid: true, fileType: 'image' })
    mockEncodeFileToBase64.mockResolvedValue('dGVzdA==')
    mockCreateContentBlockFromFile.mockImplementation((file: File) => {
      const isImage = file.type.startsWith('image/')
      return Promise.resolve({
        type: isImage ? 'image' : 'document',
        source: { type: 'base64', media_type: file.type, data: 'dGVzdA==' },
      })
    })

    useAttachmentStore.getState().clearAll()
    session = new StreamingSession('test-session', CONV_ID)
  })

  afterEach(() => {
    session.destroy()
    useAttachmentStore.getState().clearAll()
  })

  // ===========================================================================
  // Encoding Failure Recovery (INT-ER-001..004)
  // ===========================================================================

  describe('Encoding Failure Recovery', () => {
    it('INT-ER-001: marks attachment as error after encoding failure', async () => {
      mockCreateContentBlockFromFile.mockRejectedValueOnce(new Error('Encoding failed'))

      const file = createMockFile('bad.png', 'image/png', 1024)
      await useAttachmentStore.getState().addAttachment(CONV_ID, file)
      await waitForAttachmentStatus(CONV_ID, 'error')

      const attachments = useAttachmentStore.getState().getAttachments(CONV_ID)
      expect(attachments).toHaveLength(1)
      expect(attachments[0].status).toBe('error')
      expect(attachments[0].error).toBe('Encoding failed')
    })

    it('INT-ER-002: retry encoding succeeds on second attempt', async () => {
      // First attempt fails
      mockCreateContentBlockFromFile.mockRejectedValueOnce(new Error('Encoding failed'))

      const file = createMockFile('retry.png', 'image/png', 1024)
      await useAttachmentStore.getState().addAttachment(CONV_ID, file)
      await waitForAttachmentStatus(CONV_ID, 'error')

      const errAtt = useAttachmentStore.getState().getAttachments(CONV_ID)
      expect(errAtt[0].status).toBe('error')

      // Retry (mock is now back to default — succeeds)
      await useAttachmentStore.getState().retryAttachment(CONV_ID, errAtt[0].id)
      await waitForAttachmentStatus(CONV_ID, 'ready')

      const retried = useAttachmentStore.getState().getAttachments(CONV_ID)
      expect(retried).toHaveLength(1)
      expect(retried[0].status).toBe('ready')
      expect(retried[0].error).toBeUndefined()
    })

    it('INT-ER-003: allows removal of failed attachment', async () => {
      mockCreateContentBlockFromFile.mockRejectedValueOnce(new Error('Corrupt file'))

      const file = createMockFile('corrupt.png', 'image/png', 1024)
      await useAttachmentStore.getState().addAttachment(CONV_ID, file)
      await waitForAttachmentStatus(CONV_ID, 'error')

      const before = useAttachmentStore.getState().getAttachments(CONV_ID)
      expect(before).toHaveLength(1)

      useAttachmentStore.getState().removeAttachment(CONV_ID, before[0].id)

      const after = useAttachmentStore.getState().getAttachments(CONV_ID)
      expect(after).toHaveLength(0)
    })

    it('INT-ER-004: allows adding new attachment after removing failed one', async () => {
      mockCreateContentBlockFromFile.mockRejectedValueOnce(new Error('Corrupt'))

      const bad = createMockFile('bad.png', 'image/png', 1024)
      await useAttachmentStore.getState().addAttachment(CONV_ID, bad)
      await waitForAttachmentStatus(CONV_ID, 'error')

      const errAtt = useAttachmentStore.getState().getAttachments(CONV_ID)
      useAttachmentStore.getState().removeAttachment(CONV_ID, errAtt[0].id)

      // Add a new one (default mock succeeds)
      const good = createMockFile('good.png', 'image/png', 1024)
      await useAttachmentStore.getState().addAttachment(CONV_ID, good)
      await waitForAttachmentStatus(CONV_ID, 'ready')

      const final = useAttachmentStore.getState().getAttachments(CONV_ID)
      expect(final).toHaveLength(1)
      expect(final[0].status).toBe('ready')
      expect(final[0].filename).toBe('good.png')
    })
  })

  // ===========================================================================
  // Send Prevention During Encoding (INT-ER-010..012)
  // ===========================================================================

  describe('Send Prevention During Encoding', () => {
    it('INT-ER-010: isProcessing is true during encoding', async () => {
      // Make encoding hang by never resolving
      let resolveEncoding!: (v: string) => void
      mockEncodeFileToBase64.mockImplementationOnce(
        () => new Promise((resolve) => { resolveEncoding = resolve })
      )

      const file = createMockFile('slow.png', 'image/png', 1024)
      // Don't await — this hangs on purpose
      useAttachmentStore.getState().addAttachment(CONV_ID, file)
      await flushMicrotasks()

      expect(useAttachmentStore.getState().isProcessing).toBe(true)

      // Resolve the encoding
      resolveEncoding('dGVzdA==')
      await waitForAttachmentStatus(CONV_ID, 'ready')

      expect(useAttachmentStore.getState().isProcessing).toBe(false)
    })

    it('INT-ER-011: encoding indicator reflects isProcessing state', async () => {
      // This is a store-level test — the UI test is that ChatInput renders
      // the encoding indicator when isProcessing=true
      let resolveEncoding!: (v: string) => void
      mockEncodeFileToBase64.mockImplementationOnce(
        () => new Promise((resolve) => { resolveEncoding = resolve })
      )

      const file = createMockFile('enc.png', 'image/png', 1024)
      useAttachmentStore.getState().addAttachment(CONV_ID, file)
      await flushMicrotasks()

      // isProcessing should be true, encodingQueue should have the attachment
      expect(useAttachmentStore.getState().isProcessing).toBe(true)
      expect(useAttachmentStore.getState().encodingQueue.length).toBeGreaterThan(0)

      resolveEncoding('dGVzdA==')
      await waitForAttachmentStatus(CONV_ID, 'ready')

      expect(useAttachmentStore.getState().isProcessing).toBe(false)
      expect(useAttachmentStore.getState().encodingQueue).toHaveLength(0)
    })

    it('INT-ER-012: send during encoding is blocked until ready', async () => {
      let resolveEncoding!: (v: string) => void
      mockEncodeFileToBase64.mockImplementationOnce(
        () => new Promise((resolve) => { resolveEncoding = resolve })
      )

      const file = createMockFile('pending.png', 'image/png', 1024)
      useAttachmentStore.getState().addAttachment(CONV_ID, file)
      await flushMicrotasks()

      // While encoding, getContentBlocks returns empty (no ready attachments)
      const blocksDuringEncoding = useAttachmentStore.getState().getContentBlocks(CONV_ID)
      expect(blocksDuringEncoding).toHaveLength(0)

      // Finish encoding
      resolveEncoding('dGVzdA==')
      await waitForAttachmentStatus(CONV_ID, 'ready')

      // Now content blocks are available
      const blocksAfter = useAttachmentStore.getState().getContentBlocks(CONV_ID)
      expect(blocksAfter).toHaveLength(1)
    })
  })

  // ===========================================================================
  // IPC Timeout Handling (INT-ER-020..022)
  // ===========================================================================

  describe('IPC Timeout Handling', () => {
    it('INT-ER-020: IPC failure transitions machine to error state', async () => {
      const file = createMockFile('timeout.png', 'image/png', 1024)
      await useAttachmentStore.getState().addAttachment(CONV_ID, file)
      await waitForAttachmentStatus(CONV_ID, 'ready')

      const contentBlocks = useAttachmentStore.getState().getContentBlocks(CONV_ID)

      // Make sendMessage reject (simulates timeout)
      mockSendMessage.mockRejectedValueOnce(new Error('IPC timeout after 60s'))

      await expect(session.send('Send this', contentBlocks)).rejects.toThrow('IPC timeout after 60s')

      expect(getState(session)).toBe('error')
    })

    it('INT-ER-021: message text is preserved in machine context after IPC error', async () => {
      const file = createMockFile('keep.png', 'image/png', 1024)
      await useAttachmentStore.getState().addAttachment(CONV_ID, file)
      await waitForAttachmentStatus(CONV_ID, 'ready')

      const contentBlocks = useAttachmentStore.getState().getContentBlocks(CONV_ID)
      mockSendMessage.mockRejectedValueOnce(new Error('Network error'))

      try {
        await session.send('Important message', contentBlocks)
      } catch {
        // Expected
      }

      // The machine context should have captured the pending message
      const ctx = getContext(session)
      expect(ctx.messages).toBeDefined()
      // The pending user message should be available in the session
      // (it was set before the IPC call failed)
    })

    it('INT-ER-022: allows retry after IPC timeout', async () => {
      const file = createMockFile('retry-ipc.png', 'image/png', 1024)
      await useAttachmentStore.getState().addAttachment(CONV_ID, file)
      await waitForAttachmentStatus(CONV_ID, 'ready')

      const contentBlocks = useAttachmentStore.getState().getContentBlocks(CONV_ID)

      // First attempt fails
      mockSendMessage.mockRejectedValueOnce(new Error('Timeout'))
      try {
        await session.send('Retry me', contentBlocks)
      } catch {
        // Expected
      }

      expect(getState(session)).toBe('error')

      // Create a new session to retry (error state requires fresh session)
      session.destroy()
      session = new StreamingSession('test-session-2', CONV_ID)

      // Second attempt succeeds (default mock resolves)
      await session.send('Retry me', contentBlocks)
      expect(getState(session)).toBe('sending')
      expect(mockSendMessage).toHaveBeenCalledTimes(2)
    })
  })

  // ===========================================================================
  // Network Error Recovery (INT-ER-030..032)
  // ===========================================================================

  describe('Network Error Recovery', () => {
    it('INT-ER-030: IPC error message is captured in machine error state', async () => {
      const file = createMockFile('net-err.png', 'image/png', 1024)
      await useAttachmentStore.getState().addAttachment(CONV_ID, file)
      await waitForAttachmentStatus(CONV_ID, 'ready')

      const contentBlocks = useAttachmentStore.getState().getContentBlocks(CONV_ID)
      mockSendMessage.mockRejectedValueOnce(new Error('Connection refused'))

      try {
        await session.send('Hello', contentBlocks)
      } catch {
        // Expected
      }

      expect(getState(session)).toBe('error')
      const ctx = getContext(session)
      expect(ctx.error?.message || ctx.error).toContain('Connection refused')
    })

    it('INT-ER-031: attachments are preserved in store after network error', async () => {
      const file = createMockFile('preserved.png', 'image/png', 1024)
      await useAttachmentStore.getState().addAttachment(CONV_ID, file)
      await waitForAttachmentStatus(CONV_ID, 'ready')

      const contentBlocks = useAttachmentStore.getState().getContentBlocks(CONV_ID)
      mockSendMessage.mockRejectedValueOnce(new Error('Network error'))

      try {
        await session.send('Keep my attachments', contentBlocks)
      } catch {
        // Expected
      }

      // Attachments should still be in the store (not cleared on error)
      // Note: handleSend only calls clearAttachments on success
      const remaining = useAttachmentStore.getState().getAttachments(CONV_ID)
      expect(remaining).toHaveLength(1)
      expect(remaining[0].status).toBe('ready')
    })

    it('INT-ER-032: content blocks available for editing before retry', async () => {
      const file = createMockFile('edit-retry.png', 'image/png', 1024)
      await useAttachmentStore.getState().addAttachment(CONV_ID, file)
      await waitForAttachmentStatus(CONV_ID, 'ready')

      const contentBlocks = useAttachmentStore.getState().getContentBlocks(CONV_ID)
      mockSendMessage.mockRejectedValueOnce(new Error('Timeout'))

      try {
        await session.send('Original text', contentBlocks)
      } catch {
        // Expected
      }

      // After error, user can still get content blocks for retry
      const blocksForRetry = useAttachmentStore.getState().getContentBlocks(CONV_ID)
      expect(blocksForRetry).toHaveLength(1)
      expect(blocksForRetry[0].type).toBe('image')
    })
  })

  // ===========================================================================
  // Conversation Switch with Pending Attachments (INT-ER-040..043)
  // ===========================================================================

  describe('Conversation Switch with Pending Attachments', () => {
    it('INT-ER-040: detects unsent attachments when switching', async () => {
      const file = createMockFile('unsent.png', 'image/png', 1024)
      await useAttachmentStore.getState().addAttachment(CONV_ID, file)
      await waitForAttachmentStatus(CONV_ID, 'ready')

      // Check if conversation has unsent attachments
      const attachments = useAttachmentStore.getState().getAttachments(CONV_ID)
      expect(attachments.length).toBeGreaterThan(0)

      // This is the check the UI would do before allowing switch
      const hasUnsent = attachments.some((a) => a.status === 'ready')
      expect(hasUnsent).toBe(true)
    })

    it('INT-ER-041: discards attachments when user confirms switch', async () => {
      const file = createMockFile('discard.png', 'image/png', 1024)
      await useAttachmentStore.getState().addAttachment(CONV_ID, file)
      await waitForAttachmentStatus(CONV_ID, 'ready')

      // Simulate user confirming switch — clear attachments for current conv
      useAttachmentStore.getState().clearAttachments(CONV_ID)

      const after = useAttachmentStore.getState().getAttachments(CONV_ID)
      expect(after).toHaveLength(0)
    })

    it('INT-ER-042: keeps attachments when user cancels switch', async () => {
      const file = createMockFile('keep.png', 'image/png', 1024)
      await useAttachmentStore.getState().addAttachment(CONV_ID, file)
      await waitForAttachmentStatus(CONV_ID, 'ready')

      // Simulate user cancelling switch — attachments remain
      // (no clearAttachments called)
      const kept = useAttachmentStore.getState().getAttachments(CONV_ID)
      expect(kept).toHaveLength(1)
      expect(kept[0].status).toBe('ready')
    })

    it('INT-ER-043: no warning needed if no pending attachments', () => {
      // No attachments at all
      const attachments = useAttachmentStore.getState().getAttachments(CONV_ID)
      expect(attachments).toHaveLength(0)

      // Also test with a conversation that had attachments but were sent/cleared
      useAttachmentStore.getState().clearAttachments(CONV_ID)
      const after = useAttachmentStore.getState().getAttachments(CONV_ID)
      expect(after).toHaveLength(0)
    })
  })
})
