/**
 * ChatInput Component Tests
 * Story 1.5: Main Chat Column
 *
 * Test IDs: 1.5-UNIT-005 through 1.5-UNIT-007, 1.5-UNIT-010
 *
 * Updated for Tiptap contenteditable editor (ChatInputEditor).
 * Tiptap renders a contenteditable div, not a textarea.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// AgentPrefixPill pulls in the `useAgents` hook, which reads the `list_agents`
// IPC (null in jsdom) and crashes on cold-mount cache contamination. The agent
// pill is irrelevant to ChatInput's input/selection behavior under test, so we
// stub it to an inert element. (Pre-existing environmental crash — verified by
// stashing all IMPL-026 changes: the original suite fails identically.)
vi.mock('@/components/chat/AgentPrefixPill', () => ({
  AgentPrefixPill: () => null,
}))

import { ChatInput } from '@/components/chat/ChatInput'
import { useCanvasStore } from '@/stores/canvasStore'
import { usePendingPromptStore } from '@/stores/pendingPromptStore'
import { useAttachmentStore } from '@/stores/attachmentStore'
import type { SelectionSelectInput } from '@/lib/canvas/bridge'
import type { ContentBlockParam } from '@/lib/sdk/content-blocks'

const IMAGE_BLOCK: ContentBlockParam = {
  type: 'image',
  source: {
    type: 'base64',
    media_type: 'image/png',
    data: 'abc',
  },
}

function visualAnnotationMessage() {
  return `[Queued visual annotation]
<visual_annotation>${JSON.stringify({
  version: 1,
  kind: 'orion.visualAnnotation',
  surface: { kind: 'htmlpreview', tabId: 'tab-1', filePath: '/tmp/demo.html' },
  viewportMode: 'desktop',
  markKind: 'selector',
  intent: 'queue',
  geometry: { viewportRect: { x: 62, y: 240, width: 120, height: 80, unit: 'px' } },
  screenshot: {
    ref: '/tmp/selection.png',
    mimeType: 'image/png',
    width: 770,
    height: 628,
    captureStatus: 'captured',
  },
  createdAt: '2026-06-21T03:25:05.066Z',
})}</visual_annotation>`
}

describe('ChatInput Component', () => {
  beforeEach(() => {
    useCanvasStore.getState().clearLastSelection()
    usePendingPromptStore.getState().reset()
    useAttachmentStore.getState().reset()
  })

  describe('AC#3: Fixed input area at bottom', () => {
    it('1.5-UNIT-005a: should render with shrink-0 to prevent compression', () => {
      render(<ChatInput />)
      const inputContainer = screen.getByTestId('chat-input-container')
      expect(inputContainer).toHaveClass('shrink-0')
    })

    it('1.5-UNIT-005b: should render input element', async () => {
      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      expect(input).toBeInTheDocument()
    })

    it('1.5-UNIT-005c: composer container uses the v3 panel background', () => {
      render(<ChatInput />)
      const inputContainer = screen.getByTestId('chat-input-container')
      // v3 composer: the container is the dark panel (bg-orion-bg); the inner
      // input-field shell carries bg-orion-surface + its own border (NO_LINES —
      // no bottom border on the wrapper itself).
      expect(inputContainer).toHaveClass('bg-orion-bg')
    })
  })

  describe('AC#3: Editorial Luxury styling', () => {
    it('1.5-UNIT-006a: should have transparent background (minimalist underline style)', async () => {
      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      expect(input).toHaveClass('bg-transparent')
    })

    it('1.5-UNIT-006b: should have no rounded classes (Editorial Luxury 0px border-radius)', async () => {
      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      const classes = input.className
      expect(classes).not.toMatch(/rounded-(?!none)/)
    })

    it('1.5-UNIT-006c: should keep the composer shell and send control sharp with visible focus classes', async () => {
      const { container } = render(<ChatInput />)
      await screen.findByRole('textbox', { name: 'Chat input' })

      const shell = container.querySelector('.bg-orion-surface.border-orion-border')
      expect(shell?.className).not.toContain('rounded-4')
      expect(shell?.className).toContain('focus-within:border-orion-gold')

      const sendButton = screen.getByRole('button', { name: 'Send message' })
      expect(sendButton.className).not.toContain('rounded-4')
      expect(sendButton.className).toContain('focus-visible:ring-orion-gold')

      const modelSelector = screen.getByTestId('model-selector')
      expect(modelSelector.className).toContain('focus-visible:ring-orion-gold')
    })
  })

  describe('AC#3 + NFR-5.1: Focus state', () => {
    it('1.5-UNIT-007a: should have outline-none on input (underline border handles focus)', async () => {
      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      expect(input).toHaveClass('outline-none')
    })

    it('1.5-UNIT-007b: should have no rounded classes (Editorial Luxury 0px border-radius)', async () => {
      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      const classes = input.className
      expect(classes).not.toMatch(/rounded-(?!none)/)
    })
  })

  describe('Accessibility', () => {
    it('should have aria-label for screen readers', async () => {
      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      expect(input).toHaveAttribute('aria-label', 'Chat input')
    })

    it('should accept text input', async () => {
      const user = userEvent.setup()
      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })

      await user.type(input, 'Hello Orion')
      expect(input).toHaveTextContent('Hello Orion')
    })
  })

  // IMPL-026: canvas visual-editor selection injection
  describe('IMPL-026: canvas selection injection', () => {
    const SELECTION: SelectionSelectInput = {
      selector: 'div.card > button.primary',
      sourceFile: 'Projects/site/index.html',
      textContent: 'Click me',
    }

    beforeEach(() => {
      // Reset the captured pick between tests.
      useCanvasStore.getState().clearLastSelection()
    })

    it('renders the CanvasSelectionChip when lastSelection is set, not when null', async () => {
      const { rerender } = render(<ChatInput />)
      expect(screen.queryByTestId('canvas-selection-chip')).toBeNull()

      useCanvasStore.getState().recordSelection(SELECTION)
      rerender(<ChatInput />)
      expect(await screen.findByTestId('canvas-selection-chip')).toBeInTheDocument()
    })

    it('dismissing the chip clears lastSelection without sending', async () => {
      const user = userEvent.setup()
      const onSend = vi.fn()
      useCanvasStore.getState().recordSelection(SELECTION)
      render(<ChatInput onSend={onSend} />)

      await user.click(screen.getByTestId('canvas-selection-chip-dismiss'))

      expect(useCanvasStore.getState().lastSelection).toBeNull()
      expect(onSend).not.toHaveBeenCalled()
      await waitFor(() => {
        expect(screen.queryByTestId('canvas-selection-chip')).toBeNull()
      })
    })

    it('submit WITH a selection prepends the <canvas_selection> block and clears it', async () => {
      const user = userEvent.setup()
      const onSend = vi.fn()
      useCanvasStore.getState().recordSelection(SELECTION)
      render(<ChatInput onSend={onSend} />)

      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, 'make this bolder')
      await user.keyboard('{Enter}')

      expect(onSend).toHaveBeenCalledTimes(1)
      const sent = onSend.mock.calls[0][0] as string
      expect(sent).toContain('<canvas_selection>')
      expect(sent).toContain('</canvas_selection>')
      expect(sent).toContain('div.card > button.primary')
      expect(sent).toContain('make this bolder')
      expect(sent.indexOf('<canvas_selection>')).toBeLessThan(sent.indexOf('make this bolder'))
      // Selection consumed exactly once.
      expect(useCanvasStore.getState().lastSelection).toBeNull()
    })

    it('submit WITHOUT a selection leaves the message unchanged', async () => {
      const user = userEvent.setup()
      const onSend = vi.fn()
      render(<ChatInput onSend={onSend} />)

      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, 'plain message')
      await user.keyboard('{Enter}')

      expect(onSend).toHaveBeenCalledTimes(1)
      const sent = onSend.mock.calls[0][0] as string
      expect(sent).not.toContain('<canvas_selection>')
      expect(sent).toContain('plain message')
    })
  })

  describe('visual annotation pending prompts', () => {
    it('renders a selected-area preview instead of raw visual annotation JSON', async () => {
      usePendingPromptStore.getState().setPending({
        message: visualAnnotationMessage(),
        contentBlocks: [IMAGE_BLOCK],
        source: 'annotation',
        autoSend: false,
      })

      render(<ChatInput conversationId="conv-annotation" />)

      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await waitFor(() => {
        expect(screen.getByTestId('pending-visual-annotation')).toBeInTheDocument()
      })
      expect(screen.getByTestId('visual-annotation-preview')).toBeInTheDocument()
      expect(input).not.toHaveTextContent('<visual_annotation>')
      expect(input).not.toHaveTextContent('orion.visualAnnotation')
      expect(screen.queryByTestId('attachment-chips')).not.toBeInTheDocument()
    })

    it('sends the structured visual annotation payload and image block from the preview', async () => {
      const user = userEvent.setup()
      const onSend = vi.fn()
      usePendingPromptStore.getState().setPending({
        message: visualAnnotationMessage(),
        contentBlocks: [IMAGE_BLOCK],
        source: 'annotation',
        autoSend: false,
      })

      render(<ChatInput conversationId="conv-annotation" onSend={onSend} />)

      await screen.findByTestId('pending-visual-annotation')
      await user.click(screen.getByRole('button', { name: 'Send message' }))

      expect(onSend).toHaveBeenCalledTimes(1)
      expect(onSend.mock.calls[0][0]).toContain('<visual_annotation>')
      expect(onSend.mock.calls[0][0]).toContain('orion.visualAnnotation')
      expect(onSend.mock.calls[0][1]).toEqual([IMAGE_BLOCK])
      expect(usePendingPromptStore.getState().pending).toBeNull()
    })
  })
})
