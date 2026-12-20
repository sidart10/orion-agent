/// <reference types="vitest/config" />
/**
 * ChatInput — per-conversation send-gate + pre-send modality guard (TASK-004)
 *
 * Regression coverage for the TASK-001/TASK-002 robustness fixes wired into
 * src/components/chat/ChatInput.tsx:
 *
 *  - F3 PER-CONVERSATION SEND-GATE ISOLATION: `isEncoding` derives from
 *    `store.getAttachments(convId)` (scoped), NOT the old GLOBAL
 *    `store.isProcessing`. An 'encoding' attachment in conversation A must NOT
 *    disable Send in conversation B. When THIS conversation has an encoding
 *    attachment, Send is blocked AND the visible 'Encoding attachments…' hint
 *    renders.
 *
 *  - PRE-SEND MODALITY GUARD (TASK-002): attaching an image then sending to a
 *    text-only Pi model BLOCKS send (onSend NOT called) and surfaces the
 *    "can't read … attachments" toast. A multimodal model allows the send.
 *
 *  - FRIENDLY CHIPS: rejected/errored attachments render their humanized message
 *    (no raw codes); rejected has NO retry button, error HAS a retry button.
 *
 *  - CONVERSATION SCOPING: addAttachment is called with the threaded
 *    conversationId, never the literal 'default', for a real/ephemeral session.
 *
 * Harness mirrors tests/unit/components/chat/ChatInput-attachments.spec.tsx
 * (mocked attachment store via selector pattern) +
 * ChatInput-model-selector.spec.tsx (partial chatSettingsStore mock to control
 * selectedModel).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Attachment } from '@/stores/attachmentStore'
import { useAttachmentStore } from '@/stores/attachmentStore'
import type { ContentBlockParam } from '@/lib/sdk/content-blocks'
import { createMockAutocomplete } from '../../../helpers/mock-command-autocomplete'

// =============================================================================
// Mocks
// =============================================================================

let mockAutocompleteReturn = createMockAutocomplete()

vi.mock('@/hooks/useCommandAutocomplete', () => ({
  useCommandAutocomplete: vi.fn(() => mockAutocompleteReturn),
}))

// AgentPrefixPill pulls in useAgents (list_agents IPC, null in jsdom) — stub inert.
vi.mock('@/components/chat/AgentPrefixPill', () => ({
  AgentPrefixPill: () => null,
}))

// Toast spy — the modality guard surfaces a toast.error when a model can't read
// an attachment.
const mockToastError = vi.fn()
vi.mock('sonner', () => ({
  toast: {
    error: (...args: unknown[]) => mockToastError(...args),
    success: vi.fn(),
    message: vi.fn(),
  },
}))

// Mock the attachment store (selector pattern, like ChatInput-attachments.spec).
vi.mock('@/stores/attachmentStore', () => ({
  useAttachmentStore: vi.fn(),
}))

// Partial mock of chatSettingsStore — keep real MODEL_REGISTRY / helpers but
// control selectedModel per-test via a mutable holder.
let mockSelectedModel = 'claude-sonnet-4-6[1m]'
vi.mock('@/stores/chatSettingsStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/stores/chatSettingsStore')>()
  const getState = () => ({
    mode: 'default' as const,
    setMode: vi.fn(),
    accessMode: 'sandboxed' as const,
    getAccessMode: () => 'sandboxed' as const,
    selectedModel: mockSelectedModel,
    setSelectedModel: vi.fn(),
    getModelLabel: () => mockSelectedModel,
    effort: 'high' as const,
    setEffort: vi.fn(),
    isYoloMode: false,
    setYoloMode: vi.fn(),
  })
  const store = Object.assign(
    vi.fn((selector?: (state: unknown) => unknown) => {
      const state = getState()
      if (typeof selector === 'function') return selector(state)
      return state
    }),
    {
      getState: vi.fn(() => getState()),
      setState: vi.fn(),
      subscribe: vi.fn(() => vi.fn()),
    },
  )
  return {
    ...actual,
    useChatSettingsStore: store,
  }
})

import { ChatInput } from '@/components/chat/ChatInput'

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

const IMAGE_BLOCK: ContentBlockParam = {
  type: 'image',
  source: { type: 'base64', media_type: 'image/png', data: 'abc123' },
}

/**
 * Build a mocked store. `byConversation` maps conversationId → attachments so a
 * single store can model different per-conversation state (the F3 isolation
 * scenario). Content blocks are derived from each conversation's ready
 * attachments unless overridden.
 */
function setupMockStore(
  byConversation: Record<string, Attachment[]> = {},
  contentBlocksByConversation?: Record<string, ContentBlockParam[]>,
) {
  const addAttachment = vi.fn().mockResolvedValue(undefined)
  const mockStore = {
    // TASK-006: ChatInput subscribes via selector against attachmentsByConversation
    attachmentsByConversation: byConversation,
    getAttachments: vi.fn((convId: string) => byConversation[convId] ?? []),
    getContentBlocks: vi.fn((convId: string) => {
      if (contentBlocksByConversation) return contentBlocksByConversation[convId] ?? []
      return (byConversation[convId] ?? [])
        .filter((a) => a.status === 'ready' && a.contentBlock)
        .map((a) => a.contentBlock as ContentBlockParam)
    }),
    clearAttachments: vi.fn(),
    addAttachment,
    removeAttachment: vi.fn(),
    retryAttachment: vi.fn(),
    injectContentBlock: vi.fn(),
    isProcessing: false,
    error: null,
  }
  ;(useAttachmentStore as unknown as ReturnType<typeof vi.fn>).mockImplementation(
    (selector?: (state: any) => any) => (selector ? selector(mockStore) : mockStore),
  )
  // getState() form used by the pending-prompt injection path.
  ;(useAttachmentStore as unknown as { getState: () => unknown }).getState = () => mockStore
  return mockStore
}

// =============================================================================
// Tests
// =============================================================================

describe('ChatInput — F3 per-conversation send-gate isolation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSelectedModel = 'claude-sonnet-4-6[1m]'
  })

  it('encoding attachment in conversation A does NOT disable Send in conversation B', () => {
    // conv-A is mid-encode; conv-B has a ready attachment. Rendering the composer
    // for conv-B must read conv-B's attachments only.
    setupMockStore({
      'conv-A': [createAttachment({ id: 'a1', status: 'encoding' })],
      'conv-B': [createAttachment({ id: 'b1', status: 'ready' })],
    })

    render(<ChatInput conversationId="conv-B" onSend={vi.fn()} />)

    const sendButton = screen.getByRole('button', { name: 'Send message' })
    // conv-B has a ready attachment (hasContent true) and NO encoding attachment.
    expect(sendButton).not.toBeDisabled()
    // The encoding hint belongs to conv-A and must NOT render for conv-B.
    expect(screen.queryByTestId('encoding-indicator')).not.toBeInTheDocument()
  })

  it('Send IS blocked + hint shown when THIS conversation has an encoding attachment', () => {
    setupMockStore({
      'conv-B': [createAttachment({ id: 'b1', status: 'encoding' })],
    })

    render(<ChatInput conversationId="conv-B" onSend={vi.fn()} />)

    const sendButton = screen.getByRole('button', { name: 'Send message' })
    expect(sendButton).toBeDisabled()
    // Visible hint so the blocked Send reads as intentional.
    expect(screen.getByTestId('encoding-indicator')).toHaveTextContent('Encoding attachments')
  })

  it('Enter does NOT call onSend while THIS conversation is encoding', async () => {
    const user = userEvent.setup()
    const onSend = vi.fn()
    setupMockStore({
      'conv-B': [createAttachment({ id: 'b1', status: 'encoding' })],
    })

    render(<ChatInput conversationId="conv-B" onSend={onSend} />)

    const input = await screen.findByRole('textbox', { name: 'Chat input' })
    await user.type(input, 'go')
    await user.keyboard('{Enter}')

    expect(onSend).not.toHaveBeenCalled()
  })
})

describe('ChatInput — pre-send modality guard (TASK-002)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSelectedModel = 'claude-sonnet-4-6[1m]'
  })

  it('image + text-only Pi model BLOCKS send and surfaces "can\'t read" toast', async () => {
    const user = userEvent.setup()
    const onSend = vi.fn()
    mockSelectedModel = 'openrouter/z-ai/glm-4.6' // text-only catalog modalities

    setupMockStore({
      conv1: [createAttachment({ id: 'img1', type: 'image', status: 'ready' })],
    })

    render(<ChatInput conversationId="conv1" onSend={onSend} />)

    const input = await screen.findByRole('textbox', { name: 'Chat input' })
    await user.type(input, 'read this')
    await user.keyboard('{Enter}')

    expect(onSend).not.toHaveBeenCalled()
    expect(mockToastError).toHaveBeenCalledTimes(1)
    const msg = String(mockToastError.mock.calls[0][0])
    expect(msg).toMatch(/can't read/i)
    expect(msg).toMatch(/image/i)
  })

  it('document + model WITHOUT pdf modality blocks send and names PDF', async () => {
    const user = userEvent.setup()
    const onSend = vi.fn()
    mockSelectedModel = 'openai/gpt-5' // ['text','image'] — image yes, pdf no

    setupMockStore({
      conv1: [
        createAttachment({
          id: 'doc1',
          type: 'document',
          filename: 'spec.pdf',
          mimeType: 'application/pdf',
          status: 'ready',
          thumbnailUrl: undefined,
          contentBlock: {
            type: 'document',
            source: { type: 'base64', media_type: 'application/pdf', data: 'pdf123' },
          } as unknown as ContentBlockParam,
        }),
      ],
    })

    render(<ChatInput conversationId="conv1" onSend={onSend} />)

    const input = await screen.findByRole('textbox', { name: 'Chat input' })
    await user.type(input, 'summarize')
    await user.keyboard('{Enter}')

    expect(onSend).not.toHaveBeenCalled()
    expect(mockToastError).toHaveBeenCalledTimes(1)
    expect(String(mockToastError.mock.calls[0][0])).toMatch(/PDF/i)
  })

  it('image + multimodal model ALLOWS send (onSend called with content blocks)', async () => {
    const user = userEvent.setup()
    const onSend = vi.fn()
    mockSelectedModel = 'google/gemini-2.5-flash' // multimodal

    setupMockStore({
      conv1: [createAttachment({ id: 'img1', type: 'image', status: 'ready' })],
    })

    render(<ChatInput conversationId="conv1" onSend={onSend} />)

    const input = await screen.findByRole('textbox', { name: 'Chat input' })
    await user.type(input, 'describe this')
    await user.keyboard('{Enter}')

    expect(mockToastError).not.toHaveBeenCalled()
    expect(onSend).toHaveBeenCalledWith(
      'describe this',
      expect.arrayContaining([expect.objectContaining({ type: 'image' })]),
    )
  })

  it('image + Claude default model ALLOWS send (Claude special case, never blocks default)', async () => {
    const user = userEvent.setup()
    const onSend = vi.fn()
    mockSelectedModel = 'claude-sonnet-4-6[1m]'

    setupMockStore({
      conv1: [createAttachment({ id: 'img1', type: 'image', status: 'ready' })],
    })

    render(<ChatInput conversationId="conv1" onSend={onSend} />)

    const input = await screen.findByRole('textbox', { name: 'Chat input' })
    await user.type(input, 'look')
    await user.keyboard('{Enter}')

    expect(mockToastError).not.toHaveBeenCalled()
    expect(onSend).toHaveBeenCalled()
  })

  it('only NON-ready attachments present → guard does not block (no ready types)', async () => {
    const user = userEvent.setup()
    const onSend = vi.fn()
    mockSelectedModel = 'openrouter/z-ai/glm-4.6' // text-only

    // An errored (non-ready) image — guard derives types from READY attachments
    // only, so there is nothing to gate; text-only send proceeds.
    setupMockStore(
      { conv1: [createAttachment({ id: 'img1', type: 'image', status: 'error', error: 'Could not read this image.' })] },
      { conv1: [] }, // no content blocks (not ready)
    )

    render(<ChatInput conversationId="conv1" onSend={onSend} />)

    const input = await screen.findByRole('textbox', { name: 'Chat input' })
    await user.type(input, 'hello')
    await user.keyboard('{Enter}')

    expect(mockToastError).not.toHaveBeenCalled()
    expect(onSend).toHaveBeenCalledWith('hello')
  })
})

describe('ChatInput — rejected / errored chips render friendly message', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSelectedModel = 'claude-sonnet-4-6[1m]'
  })

  it('rejected chip shows humanized reason and has NO retry button', () => {
    setupMockStore({
      conv1: [
        createAttachment({
          id: 'rej1',
          status: 'rejected',
          rejectionReason: 'unsupported',
          error: 'This file type is not supported.',
        }),
      ],
    })

    render(<ChatInput conversationId="conv1" onSend={vi.fn()} />)

    expect(screen.getByText('This file type is not supported.')).toBeInTheDocument()
    // Friendly message — no raw code surfaced.
    expect(screen.queryByText(/unsupported_type/)).not.toBeInTheDocument()
    // Rejected = NOT retryable.
    expect(screen.queryByTestId('retry-button')).not.toBeInTheDocument()
  })

  it('errored chip shows friendly message AND a retry button', () => {
    setupMockStore({
      conv1: [
        createAttachment({
          id: 'err1',
          status: 'error',
          error: 'Could not read this image. Try again.',
        }),
      ],
    })

    render(<ChatInput conversationId="conv1" onSend={vi.fn()} />)

    expect(screen.getByText('Could not read this image. Try again.')).toBeInTheDocument()
    expect(screen.getByTestId('retry-button')).toBeInTheDocument()
  })

  it('retry button calls retryAttachment with the threaded conversationId', async () => {
    const user = userEvent.setup()
    const mockStore = setupMockStore({
      conv1: [createAttachment({ id: 'err1', status: 'error', error: 'Encode failed.' })],
    })

    render(<ChatInput conversationId="conv1" onSend={vi.fn()} />)

    await user.click(screen.getByTestId('retry-button'))
    expect(mockStore.retryAttachment).toHaveBeenCalledWith('conv1', 'err1')
  })
})

describe('ChatInput — conversation scoping (no attachment lands under "default")', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSelectedModel = 'claude-sonnet-4-6[1m]'
  })

  it('inline "+" file picker calls addAttachment with the threaded conversationId', async () => {
    const user = userEvent.setup()
    const mockStore = setupMockStore({ 'session-xyz': [] })

    render(<ChatInput conversationId="session-xyz" onSend={vi.fn()} />)

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
    expect(fileInput).toBeTruthy()
    const file = new File(['data'], 'photo.png', { type: 'image/png' })
    await user.upload(fileInput, file)

    expect(mockStore.addAttachment).toHaveBeenCalled()
    const [convIdArg] = mockStore.addAttachment.mock.calls[0]
    expect(convIdArg).toBe('session-xyz')
    expect(convIdArg).not.toBe('default')
  })

  it('reads attachments for the threaded conversationId, never the literal "default"', () => {
    // Only 'session-xyz' has an attachment — reading the literal 'default' key
    // would yield the empty fallback and render NO chips. (TASK-006: ChatInput
    // selects attachmentsByConversation[convId] directly instead of calling
    // getAttachments(), so scoping is proven via the rendered output.)
    setupMockStore({ 'session-xyz': [createAttachment({ id: 'a1' })] })

    render(<ChatInput conversationId="session-xyz" onSend={vi.fn()} />)

    expect(screen.getByTestId('attachment-chips')).toBeInTheDocument()
  })
})
