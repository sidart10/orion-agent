/**
 * Chat Content Blocks IPC Tests
 * Epic: File Upload -- Phase 6: IPC Layer Updates
 *
 * Tests that sendMessage correctly passes content blocks (images, PDFs, text)
 * through to the Tauri invoke layer via the options.contentBlocks field.
 *
 * RED Phase TDD: These tests will FAIL until contentBlocks is wired into sendMessage.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import type {
  ContentBlockParam,
  ImageBlockParam,
  DocumentBlockParam,
  TextBlockParam,
} from '@/lib/sdk/content-blocks'

// =============================================================================
// Mocks
// =============================================================================

const mockInvoke = vi.fn()

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}))

// =============================================================================
// Test Fixtures
// =============================================================================

/** Small base64 PNG (1x1 pixel transparent) */
const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

const imageBlock: ImageBlockParam = {
  type: 'image',
  source: {
    type: 'base64',
    media_type: 'image/png',
    data: TINY_PNG_BASE64,
  },
}

const documentBlock: DocumentBlockParam = {
  type: 'document',
  source: {
    type: 'base64',
    media_type: 'application/pdf',
    data: 'JVBERi0xLjQKMSAwIG9iago8PAovVHlwZSAvQ2F0YWxvZwo+PgplbmRvYmoK',
  },
}

const textBlock: TextBlockParam = {
  type: 'text',
  text: 'Here is my analysis of the attached files.',
}

// =============================================================================
// Backward Compatibility
// =============================================================================

describe('sendMessage content blocks (Phase 6 IPC)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.resetModules()
    mockInvoke.mockResolvedValue(undefined)
  })

  // ---------------------------------------------------------------------------
  // ICC-001: text-only prompt still works (backward compatibility)
  // ---------------------------------------------------------------------------
  describe('ICC-001: text-only prompt still works', () => {
    it('invokes with conversationId, requestId, prompt and NO contentBlocks key', async () => {
      const { sendMessage } = await import('@/lib/ipc/chat-commands')

      await sendMessage('conv_001', 'req_001', 'Hello')

      expect(mockInvoke).toHaveBeenCalledTimes(1)
      const [cmd, payload] = mockInvoke.mock.calls[0]
      expect(cmd).toBe('send_message')
      expect(payload).toHaveProperty('conversationId', 'conv_001')
      expect(payload).toHaveProperty('requestId', 'req_001')
      expect(payload).toHaveProperty('prompt', 'Hello')
      // contentBlocks key must NOT be present
      expect(payload).not.toHaveProperty('contentBlocks')
    })
  })

  // ---------------------------------------------------------------------------
  // ICC-002: text prompt with empty options works
  // ---------------------------------------------------------------------------
  describe('ICC-002: text prompt with empty options works', () => {
    it('invokes without contentBlocks when options is empty object', async () => {
      const { sendMessage } = await import('@/lib/ipc/chat-commands')

      await sendMessage('conv_002', 'req_002', 'Hello', {})

      const payload = mockInvoke.mock.calls[0][1]
      expect(payload).toHaveProperty('prompt', 'Hello')
      expect(payload).not.toHaveProperty('contentBlocks')
    })
  })

  // ---------------------------------------------------------------------------
  // ICC-003: passes content blocks when provided via options
  // ---------------------------------------------------------------------------
  describe('ICC-003: passes content blocks when provided via options', () => {
    it('includes contentBlocks in invoke payload', async () => {
      const { sendMessage } = await import('@/lib/ipc/chat-commands')

      await sendMessage('conv_003', 'req_003', 'Analyze this image', {
        contentBlocks: [imageBlock],
      })

      expect(mockInvoke).toHaveBeenCalledTimes(1)
      const payload = mockInvoke.mock.calls[0][1]
      expect(payload).toHaveProperty('conversationId', 'conv_003')
      expect(payload).toHaveProperty('requestId', 'req_003')
      expect(payload).toHaveProperty('prompt', 'Analyze this image')
      expect(payload).toHaveProperty('contentBlocks')
      expect(payload.contentBlocks).toHaveLength(1)
      expect(payload.contentBlocks[0]).toEqual(imageBlock)
    })
  })

  // ---------------------------------------------------------------------------
  // ICC-004: serializes image blocks correctly
  // ---------------------------------------------------------------------------
  describe('ICC-004: serializes image blocks correctly', () => {
    it('preserves source.type, source.media_type, and source.data', async () => {
      const { sendMessage } = await import('@/lib/ipc/chat-commands')

      await sendMessage('conv_004', 'req_004', 'Describe this', {
        contentBlocks: [imageBlock],
      })

      const payload = mockInvoke.mock.calls[0][1]
      const block = payload.contentBlocks[0] as ImageBlockParam
      expect(block.type).toBe('image')
      expect(block.source.type).toBe('base64')
      expect(block.source).toHaveProperty('media_type', 'image/png')
      expect(block.source).toHaveProperty('data', TINY_PNG_BASE64)
    })
  })

  // ---------------------------------------------------------------------------
  // ICC-005: serializes document blocks correctly
  // ---------------------------------------------------------------------------
  describe('ICC-005: serializes document blocks correctly', () => {
    it('preserves PDF document source structure', async () => {
      const { sendMessage } = await import('@/lib/ipc/chat-commands')

      await sendMessage('conv_005', 'req_005', 'Summarize this PDF', {
        contentBlocks: [documentBlock],
      })

      const payload = mockInvoke.mock.calls[0][1]
      const block = payload.contentBlocks[0] as DocumentBlockParam
      expect(block.type).toBe('document')
      expect(block.source.type).toBe('base64')
      expect(block.source.media_type).toBe('application/pdf')
      expect(block.source.data).toBe(documentBlock.source.data)
    })
  })

  // ---------------------------------------------------------------------------
  // ICC-006: handles mixed content (text + image + document blocks)
  // ---------------------------------------------------------------------------
  describe('ICC-006: handles mixed content blocks', () => {
    it('passes array with text, image, and document blocks', async () => {
      const { sendMessage } = await import('@/lib/ipc/chat-commands')

      const mixedBlocks: ContentBlockParam[] = [textBlock, imageBlock, documentBlock]

      await sendMessage('conv_006', 'req_006', 'Analyze all of these', {
        contentBlocks: mixedBlocks,
      })

      const payload = mockInvoke.mock.calls[0][1]
      expect(payload.contentBlocks).toHaveLength(3)
      expect(payload.contentBlocks[0]).toEqual(textBlock)
      expect(payload.contentBlocks[1]).toEqual(imageBlock)
      expect(payload.contentBlocks[2]).toEqual(documentBlock)
    })
  })

  // ---------------------------------------------------------------------------
  // ICC-007: omits contentBlocks when array is empty
  // ---------------------------------------------------------------------------
  describe('ICC-007: omits contentBlocks when array is empty', () => {
    it('does NOT include contentBlocks key for empty array', async () => {
      const { sendMessage } = await import('@/lib/ipc/chat-commands')

      await sendMessage('conv_007', 'req_007', 'Just text', {
        contentBlocks: [],
      })

      const payload = mockInvoke.mock.calls[0][1]
      expect(payload).toHaveProperty('prompt', 'Just text')
      expect(payload).not.toHaveProperty('contentBlocks')
    })
  })

  // ---------------------------------------------------------------------------
  // ICC-010: uses camelCase contentBlocks key (not content_blocks)
  // ---------------------------------------------------------------------------
  describe('ICC-010: uses camelCase contentBlocks key', () => {
    it('payload key is "contentBlocks" not "content_blocks"', async () => {
      const { sendMessage } = await import('@/lib/ipc/chat-commands')

      await sendMessage('conv_010', 'req_010', 'Check naming', {
        contentBlocks: [imageBlock],
      })

      const payload = mockInvoke.mock.calls[0][1]
      // camelCase key must exist
      expect(payload).toHaveProperty('contentBlocks')
      // snake_case key must NOT exist
      expect(payload).not.toHaveProperty('content_blocks')
    })
  })

  // ---------------------------------------------------------------------------
  // ICC-011: source fields use snake_case media_type (per Claude API spec)
  // ---------------------------------------------------------------------------
  describe('ICC-011: source fields use snake_case media_type', () => {
    it('image source has media_type (not mediaType)', async () => {
      const { sendMessage } = await import('@/lib/ipc/chat-commands')

      await sendMessage('conv_011', 'req_011', 'Check source format', {
        contentBlocks: [imageBlock],
      })

      const payload = mockInvoke.mock.calls[0][1]
      const source = payload.contentBlocks[0].source
      // Claude API uses snake_case for source fields
      expect(source).toHaveProperty('media_type')
      expect(source).not.toHaveProperty('mediaType')
    })

    it('document source has media_type (not mediaType)', async () => {
      const { sendMessage } = await import('@/lib/ipc/chat-commands')

      await sendMessage('conv_011b', 'req_011b', 'Check doc format', {
        contentBlocks: [documentBlock],
      })

      const payload = mockInvoke.mock.calls[0][1]
      const source = payload.contentBlocks[0].source
      expect(source).toHaveProperty('media_type')
      expect(source).not.toHaveProperty('mediaType')
    })
  })

  // ---------------------------------------------------------------------------
  // ICC-020: handles Rust deserialization errors
  // ---------------------------------------------------------------------------
  describe('ICC-020: handles Rust deserialization errors', () => {
    it('propagates invoke rejection as Error', async () => {
      mockInvoke.mockRejectedValueOnce('Deserialization error: unknown field `contentBlocks`')

      const { sendMessage } = await import('@/lib/ipc/chat-commands')

      await expect(
        sendMessage('conv_020', 'req_020', 'Will fail', {
          contentBlocks: [imageBlock],
        })
      ).rejects.toThrow(/Failed to send message/)
    })
  })

  // ---------------------------------------------------------------------------
  // ICC-021: handles large payloads (5MB base64)
  // ---------------------------------------------------------------------------
  describe('ICC-021: handles large payloads (5MB base64)', () => {
    it('passes large base64 data without timeout', async () => {
      // Generate ~5MB of base64 data (approx 3.75MB raw -> 5MB base64)
      const largeData = 'A'.repeat(5 * 1024 * 1024)

      const largeImageBlock: ImageBlockParam = {
        type: 'image',
        source: {
          type: 'base64',
          media_type: 'image/jpeg',
          data: largeData,
        },
      }

      const { sendMessage } = await import('@/lib/ipc/chat-commands')

      await sendMessage('conv_021', 'req_021', 'Large image', {
        contentBlocks: [largeImageBlock],
      })

      expect(mockInvoke).toHaveBeenCalledTimes(1)
      const payload = mockInvoke.mock.calls[0][1]
      expect(payload.contentBlocks[0].source.data).toHaveLength(5 * 1024 * 1024)
    }, 10_000) // 10s timeout
  })
})
