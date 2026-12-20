/// <reference types="vitest/config" />
/**
 * ChatInput Clipboard Paste Tests — Phase 5.7
 *
 * Tests that pasting images from clipboard routes through the attachment store.
 *
 * Test ID Convention: CIP-{SEQ}
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { ChatInput } from '@/components/chat/ChatInput'
import type { Attachment } from '@/stores/attachmentStore'
import { useAttachmentStore } from '@/stores/attachmentStore'
import type { ContentBlockParam } from '@/lib/sdk/content-blocks'
import { createMockAutocomplete } from '../../../helpers/mock-command-autocomplete'

// =============================================================================
// Mocks
// =============================================================================

// Mock the useCommandAutocomplete hook (required by ChatInput)
// Uses module-level variable so vi.mock factory (hoisted) can reference it
let mockAutocompleteReturn = createMockAutocomplete()

vi.mock('@/hooks/useCommandAutocomplete', () => ({
  useCommandAutocomplete: vi.fn(() => mockAutocompleteReturn),
}))

vi.mock('@/stores/attachmentStore', () => ({
  useAttachmentStore: vi.fn(),
}))

// =============================================================================
// Helpers
// =============================================================================

function createAttachment(overrides: Partial<Attachment> = {}): Attachment {
  return {
    id: 'att_1',
    type: 'image',
    filename: 'photo.png',
    mimeType: 'image/png',
    size: 1024,
    status: 'ready',
    contentBlock: {
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: 'abc123' },
    },
    thumbnailUrl: 'blob:http://localhost/thumb-1',
    ...overrides,
  }
}

function setupMockStore(
  attachments: Attachment[] = [],
  contentBlocks: ContentBlockParam[] = []
) {
  const mockStore = {
    // TASK-006: ChatInput subscribes via selector against attachmentsByConversation
    attachmentsByConversation: { default: attachments },
    getAttachments: vi.fn().mockReturnValue(attachments),
    getContentBlocks: vi.fn().mockReturnValue(contentBlocks),
    clearAttachments: vi.fn(),
    addAttachment: vi.fn().mockResolvedValue(undefined),
    removeAttachment: vi.fn(),
    retryAttachment: vi.fn(),
    isProcessing: false,
    error: null,
  }
  ;(useAttachmentStore as unknown as ReturnType<typeof vi.fn>).mockImplementation(
    (selector?: (state: any) => any) => (selector ? selector(mockStore) : mockStore)
  )
  // getState() form used by actions + the addAttachmentsWithToast helper
  ;(useAttachmentStore as unknown as { getState: () => unknown }).getState = () => mockStore
  return mockStore
}

/**
 * Fire a synthetic paste event with custom clipboardData on an element.
 * We must construct the event manually because ClipboardEvent.clipboardData is readonly.
 */
function firePasteWithData(
  element: HTMLElement,
  items: Array<{ kind: string; type: string; getAsFile: () => File | null }>
) {
  const event = new Event('paste', { bubbles: true, cancelable: true }) as any
  Object.defineProperty(event, 'clipboardData', {
    value: { items, getData: () => '', types: [], files: [] },
  })
  element.dispatchEvent(event)
  return event
}

function createImageItems(imageTypes: string[] = ['image/png']) {
  return imageTypes.map(type => ({
    kind: 'file' as const,
    type,
    getAsFile: () => new File([new Uint8Array(100)], 'clipboard-image', { type }),
  }))
}

function createTextItems() {
  return [{ kind: 'string' as const, type: 'text/plain', getAsFile: () => null }]
}

// =============================================================================
// Tests
// =============================================================================

describe('ChatInput Clipboard Paste (Phase 5.7)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setupMockStore()
  })

  afterEach(async () => {
    // ProseMirror re-dispatches image-only pastes through capturePaste's
    // setTimeout(..., 50) (sync doPaste returns false when the clipboard has
    // no text slice). Flush that timer inside THIS test's scope:
    // addAttachmentsWithToast (TASK-006) resolves useAttachmentStore.getState()
    // at CALL time, so a deferred paste handler leaking into the next test
    // would hit that test's mock store and produce phantom addAttachment
    // calls (proven: CIP-010/CIP-012/CIP-021 flakes).
    await new Promise((resolve) => setTimeout(resolve, 60))
  })

  it('CIP-001: handles paste event with image data', async () => {
    const mockStore = setupMockStore()
    render(<ChatInput />)

    const input = await screen.findByTestId('chat-input')
    const event = firePasteWithData(input, createImageItems(['image/png']))

    expect(event.defaultPrevented).toBe(true)
    expect(mockStore.addAttachment).toHaveBeenCalledTimes(1)
    expect(mockStore.addAttachment).toHaveBeenCalledWith(
      'default',
      expect.objectContaining({
        type: 'image/png',
        name: expect.stringContaining('pasted-image-'),
      })
    )
  })

  it('CIP-002: ignores paste without image data (text passthrough)', async () => {
    const mockStore = setupMockStore()
    render(<ChatInput />)

    const input = await screen.findByTestId('chat-input')
    const event = firePasteWithData(input, createTextItems())

    // Should NOT prevent default — let text paste through
    expect(event.defaultPrevented).toBe(false)
    expect(mockStore.addAttachment).not.toHaveBeenCalled()
  })

  it('CIP-003: handles paste with multiple images', async () => {
    const mockStore = setupMockStore()
    render(<ChatInput />)

    const input = await screen.findByTestId('chat-input')
    firePasteWithData(input, createImageItems(['image/png', 'image/jpeg']))

    expect(mockStore.addAttachment).toHaveBeenCalledTimes(2)
  })

  it('CIP-004: generates filename for pasted images', async () => {
    const mockStore = setupMockStore()
    render(<ChatInput />)

    const input = await screen.findByTestId('chat-input')
    firePasteWithData(input, createImageItems(['image/png']))

    const [, file] = mockStore.addAttachment.mock.calls[0]
    expect(file.name).toMatch(/^pasted-image-\d+-0\.png$/)
  })

  it('CIP-010: ignores paste when disabled', async () => {
    const mockStore = setupMockStore()
    render(<ChatInput disabled />)

    const input = await screen.findByTestId('chat-input')
    firePasteWithData(input, createImageItems())

    expect(mockStore.addAttachment).not.toHaveBeenCalled()
  })

  it('CIP-012: ignores paste at max attachments', async () => {
    const maxAttachments = Array.from({ length: 10 }, (_, i) =>
      createAttachment({ id: `att_${i}`, filename: `file_${i}.png` })
    )
    const mockStore = setupMockStore(maxAttachments)
    render(<ChatInput />)

    const input = await screen.findByTestId('chat-input')
    firePasteWithData(input, createImageItems())

    expect(mockStore.addAttachment).not.toHaveBeenCalled()
  })

  it('CIP-021: handles null from getAsFile gracefully', async () => {
    const mockStore = setupMockStore()
    render(<ChatInput />)

    const input = await screen.findByTestId('chat-input')
    const event = firePasteWithData(input, [{
      kind: 'file',
      type: 'image/png',
      getAsFile: () => null,
    }])

    // Should prevent default (images detected) but not add any (all null)
    expect(event.defaultPrevented).toBe(true)
    expect(mockStore.addAttachment).not.toHaveBeenCalled()
  })
})
