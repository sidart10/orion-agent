/// <reference types="vitest/config" />
/**
 * ChatInput Attachment Integration Tests
 * Epic: File Upload — Phase 5: ChatInput + Attachment Store Integration
 *
 * TDD Phase: RED — Tests written FIRST, expected to FAIL until implementation.
 *
 * Tests that the existing ChatInput component integrates with the attachment store:
 * - File picker button rendered inside ChatInput
 * - Attachment chips displayed when files are attached
 * - Max attachment limit enforcement
 * - Content blocks passed through onSend callback
 * - Attachment cleanup after send
 * - Send enabled with attachments even when text input is empty
 * - File picker disabled when ChatInput is disabled
 *
 * Test ID Convention: CIA-{SEQ} (ChatInput Attachments)
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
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

// Mock the attachment store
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
    addAttachment: vi.fn(),
    removeAttachment: vi.fn(),
    retryAttachment: vi.fn(),
    isProcessing: false,
    error: null,
  }
  // Mock selector pattern: useAttachmentStore(selector) calls selector(mockStore)
  ;(useAttachmentStore as unknown as ReturnType<typeof vi.fn>).mockImplementation(
    (selector?: (state: any) => any) => (selector ? selector(mockStore) : mockStore)
  )
  // getState() form used by actions + the addAttachmentsWithToast helper
  ;(useAttachmentStore as unknown as { getState: () => unknown }).getState = () => mockStore
  return mockStore
}

// =============================================================================
// Tests
// =============================================================================

describe('ChatInput Attachment Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setupMockStore()
  })

  describe('File Picker', () => {
    it('CIA-001: renders file picker button inside ChatInput', () => {
      setupMockStore()
      render(<ChatInput />)

      const filePickerButton = screen.getByTestId('file-picker-button')
      expect(filePickerButton).toBeInTheDocument()
    })

    it('CIA-003: hides/disables file picker when max attachments (10) reached', () => {
      const maxAttachments = Array.from({ length: 10 }, (_, i) =>
        createAttachment({ id: `att_${i}`, filename: `file_${i}.png` })
      )
      setupMockStore(maxAttachments)
      render(<ChatInput />)

      const filePickerButton = screen.getByTestId('file-picker-button')
      expect(filePickerButton).toBeDisabled()
    })

    it('CIA-020: disables file picker when ChatInput disabled prop is true', () => {
      setupMockStore()
      render(<ChatInput disabled />)

      const filePickerButton = screen.getByTestId('file-picker-button')
      expect(filePickerButton).toBeDisabled()
    })
  })

  describe('Attachment Chips', () => {
    it('CIA-002: shows attachment chips when files are attached', () => {
      const attachments = [
        createAttachment({ id: 'att_1', filename: 'photo.png' }),
        createAttachment({ id: 'att_2', filename: 'doc.pdf', type: 'document' }),
      ]
      setupMockStore(attachments)
      render(<ChatInput />)

      const chips = screen.getByTestId('attachment-chips')
      expect(chips).toBeInTheDocument()
    })
  })

  describe('Send with Attachments', () => {
    it('CIA-010: includes content blocks in onSend callback', async () => {
      const user = userEvent.setup()
      const onSend = vi.fn()
      const imageBlock: ContentBlockParam = {
        type: 'image',
        source: { type: 'base64', media_type: 'image/png', data: 'abc123' },
      }
      const attachments = [createAttachment({ contentBlock: imageBlock })]
      setupMockStore(attachments, [imageBlock])

      render(<ChatInput onSend={onSend} />)

      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, 'Check this image')
      await user.keyboard('{Enter}')

      expect(onSend).toHaveBeenCalledWith(
        'Check this image',
        expect.arrayContaining([expect.objectContaining({ type: 'image' })])
      )
    })

    it('CIA-011: clears attachments after send', async () => {
      const user = userEvent.setup()
      const onSend = vi.fn()
      const imageBlock: ContentBlockParam = {
        type: 'image',
        source: { type: 'base64', media_type: 'image/png', data: 'abc123' },
      }
      const attachments = [createAttachment({ contentBlock: imageBlock })]
      const mockStore = setupMockStore(attachments, [imageBlock])

      render(<ChatInput onSend={onSend} />)

      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, 'Here you go')
      await user.keyboard('{Enter}')

      expect(mockStore.clearAttachments).toHaveBeenCalled()
    })

    it('CIA-012: allows sending attachments without text (send button enabled)', () => {
      const imageBlock: ContentBlockParam = {
        type: 'image',
        source: { type: 'base64', media_type: 'image/png', data: 'abc123' },
      }
      const attachments = [createAttachment({ contentBlock: imageBlock })]
      setupMockStore(attachments, [imageBlock])

      render(<ChatInput onSend={vi.fn()} />)

      // Input is empty, but send button should be enabled because attachments exist
      const sendButton = screen.getByRole('button', { name: 'Send message' })
      expect(sendButton).not.toBeDisabled()
    })
  })
})
