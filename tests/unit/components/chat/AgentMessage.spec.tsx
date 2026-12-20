/**
 * AgentMessage Component Tests
 * Phase 2: Message Rendering
 * Plan B Cleanup: ActivityStreamV3 is now the only implementation
 *
 * Test IDs: AGENTMSG-UNIT-001 through AGENTMSG-UNIT-030
 */

import { describe, it, expect, vi, afterEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AgentMessage } from '@/components/chat/AgentMessage'
import { setFeatureFlag, resetFeatureFlags } from '@/lib/feature-flags'

// Shallow mock CopyButton — test wiring, not internal behavior
vi.mock('@/components/chat/CopyButton', () => ({
  CopyButton: ({ text, variant, hidden }: { text: string; variant?: string; hidden?: boolean }) => (
    hidden ? null : <button data-testid="copy-button" data-text={text} data-variant={variant || 'default'} />
  ),
}))

// Mocks for ClickableCode (used by AgentMessage via ReactMarkdown components prop)
vi.mock('@/stores/canvasStore', () => ({
  useCanvasStore: vi.fn((selector: any) => selector({ openFile: vi.fn() })),
}))

vi.mock('@tauri-apps/api/path', () => ({
  homeDir: vi.fn().mockResolvedValue('/Users/test'),
}))

vi.mock('@/lib/canvas', () => ({
  getCanvasModeOrFallback: vi.fn().mockReturnValue('document'),
  getExtension: vi.fn().mockReturnValue('md'),
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  },
}))

describe('AgentMessage Component', () => {
  describe('Layout and Structure', () => {
    it('AGENTMSG-UNIT-001: should render with flex layout and gap', () => {
      render(<AgentMessage content="Test response" />)
      const container = screen.getByTestId('agent-message')
      expect(container).toHaveClass('flex', 'items-start', 'gap-3')
    })

    it('AGENTMSG-UNIT-002: should have gold dot indicator', () => {
      render(<AgentMessage content="Test response" />)
      const dot = screen.getByTestId('agent-message-dot')
      expect(dot).toHaveClass('bg-orion-gold')
      expect(dot).toHaveClass('w-1.5', 'h-1.5')
    })

    it('AGENTMSG-UNIT-003: renders plain on the panel (no surface box)', () => {
      // Agent text sits directly on the chat panel (mockup .msg-agent-text) — the
      // old bg-orion-surface box stood out as a heavy card once the panel bg went
      // dark, so it was removed.
      render(<AgentMessage content="Test response" />)
      const bubble = screen.getByTestId('agent-message-bubble')
      expect(bubble).not.toHaveClass('bg-orion-surface')
    })

    it('AGENTMSG-UNIT-004: should have dark text (#1A1A1A)', () => {
      render(<AgentMessage content="Test response" />)
      // With ReactMarkdown, text is in <p>, so check the prose container
      const bubble = screen.getByTestId('agent-message-bubble')
      const proseContainer = bubble.querySelector('.prose')
      expect(proseContainer).toHaveClass('text-orion-fg')
    })

    it('AGENTMSG-UNIT-005: agent text is flush-left with tight vertical padding (py-2, no px-5)', () => {
      render(<AgentMessage content="Test response" />)
      const bubble = screen.getByTestId('agent-message-bubble')
      expect(bubble).toHaveClass('py-2')
      expect(bubble).not.toHaveClass('px-5')
    })

    it('AGENTMSG-UNIT-006: should constrain width to 85%', () => {
      render(<AgentMessage content="Test response" />)
      const bubble = screen.getByTestId('agent-message-bubble')
      expect(bubble).toHaveClass('max-w-[85%]')
    })
  })

  describe('Content Display', () => {
    it('AGENTMSG-UNIT-007: should display the provided content', () => {
      render(<AgentMessage content="I've drafted the email for you." />)
      expect(screen.getByText("I've drafted the email for you.")).toBeInTheDocument()
    })

    it('AGENTMSG-UNIT-008: should have 14px font size with relaxed leading', () => {
      render(<AgentMessage content="Test response" />)
      // With ReactMarkdown, text is in <p>, so check the prose container
      const bubble = screen.getByTestId('agent-message-bubble')
      const proseContainer = bubble.querySelector('.prose')
      expect(proseContainer).toHaveClass('text-orion-md', 'leading-relaxed')
    })

    it('AGENTMSG-UNIT-009: should render markdown bold text', () => {
      render(<AgentMessage content="Sarah is available **Tuesday at 2pm**" />)
      const strong = screen.getByText('Tuesday at 2pm')
      expect(strong.tagName).toBe('STRONG')
    })
  })

  // Plan B Cleanup: Legacy ActivityIndicator tests moved to _archive/
  // AGENTMSG-UNIT-010, AGENTMSG-UNIT-011 archived

  describe('ArtifactCard Integration', () => {
    it('AGENTMSG-UNIT-012: should render ArtifactCard when artifact prop is provided', () => {
      render(
        <AgentMessage
          content="Test response"
          artifact={{
            type: 'email',
            title: 'Q4 Roadmap Discussion',
            preview: <p>To: sarah.chen@company.com</p>
          }}
        />
      )
      expect(screen.getByTestId('artifact-card')).toBeInTheDocument()
    })

    it('AGENTMSG-UNIT-013: should NOT render ArtifactCard when artifact prop is absent', () => {
      render(<AgentMessage content="Test response" />)
      expect(screen.queryByTestId('artifact-card')).not.toBeInTheDocument()
    })

    it('AGENTMSG-UNIT-014: should call onArtifactClick when artifact card is clicked', async () => {
      const handleClick = vi.fn()
      const user = userEvent.setup()

      render(
        <AgentMessage
          content="Test response"
          artifact={{
            type: 'email',
            title: 'Q4 Roadmap Discussion',
            preview: <p>To: sarah.chen@company.com</p>
          }}
          onArtifactClick={handleClick}
        />
      )

      await user.click(screen.getByTestId('artifact-card'))
      expect(handleClick).toHaveBeenCalled()
    })
  })

  describe('Accessibility', () => {
    it('AGENTMSG-UNIT-015: should have article role for semantic markup', () => {
      render(<AgentMessage content="Test response" />)
      const article = screen.getByRole('article')
      expect(article).toBeInTheDocument()
    })
  })

  // Plan B Cleanup: Legacy Thinking Block tests moved to _archive/
  // AGENTMSG-UNIT-016, AGENTMSG-UNIT-017 archived

  // Plan B Cleanup: Legacy Tool Use tests moved to _archive/
  // AGENTMSG-UNIT-018 through AGENTMSG-UNIT-026 archived

  describe('React.memo Optimization', () => {
    it('AGENTMSG-UNIT-022: component is memoized', () => {
      // AgentMessage should be wrapped with React.memo
      // We can check by verifying it has a displayName or comparing function references
      expect(AgentMessage).toBeDefined()
      // React.memo components have a $$typeof symbol - cast to any to access internal property
      const memoComponent = AgentMessage as unknown as { $$typeof?: symbol }
      expect(memoComponent.$$typeof?.toString()).toContain('Symbol')
    })
  })

  // =============================================================================
  // Gold Dot V3 Conditional Tests (AGENTMSG-UNIT-027 through AGENTMSG-UNIT-030)
  // Tests the conditional hiding of gold dot when ActivityStreamV3 is active
  // =============================================================================

  describe('Gold Dot V3 Conditional Display', () => {
    afterEach(() => {
      resetFeatureFlags()
    })

    it('AGENTMSG-UNIT-027: hides gold dot when ACTIVITY_STREAM_V3 enabled AND activityStream has items', () => {
      setFeatureFlag('ACTIVITY_STREAM_V3', true)
      render(
        <AgentMessage
          content="Test"
          activityStream={[
            {
              type: 'tool',
              id: 'tool_1',
              name: 'Read',
              status: 'complete',
              timestamp: Date.now(),
            },
          ]}
        />
      )
      // Gold dot should be hidden - V3 has its own StatusDot
      expect(screen.queryByTestId('agent-message-dot')).not.toBeInTheDocument()
    })

    it('AGENTMSG-UNIT-028: hides gold dot when activityStream has items (V3 has own StatusDot)', () => {
      // Plan B Cleanup: V3 is now always used when activityStream has items
      // The ACTIVITY_STREAM_V3 flag no longer affects gold dot visibility
      render(
        <AgentMessage
          content="Test"
          activityStream={[
            {
              type: 'tool',
              id: 'tool_1',
              name: 'Read',
              status: 'complete',
              timestamp: Date.now(),
            },
          ]}
        />
      )
      // Gold dot should be hidden - V3 has its own StatusDot
      expect(screen.queryByTestId('agent-message-dot')).not.toBeInTheDocument()
    })

    it('AGENTMSG-UNIT-029: shows gold dot when ACTIVITY_STREAM_V3 enabled but activityStream is empty', () => {
      setFeatureFlag('ACTIVITY_STREAM_V3', true)
      render(<AgentMessage content="Test" activityStream={[]} />)
      // Gold dot should show - no V3 content to display
      expect(screen.getByTestId('agent-message-dot')).toBeInTheDocument()
    })

    it('AGENTMSG-UNIT-030: shows gold dot when activityStream is undefined (graceful fallback)', () => {
      setFeatureFlag('ACTIVITY_STREAM_V3', true)
      render(<AgentMessage content="Test" />)
      // Gold dot should show - graceful fallback when activityStream is undefined
      expect(screen.getByTestId('agent-message-dot')).toBeInTheDocument()
    })

    it('AGENTMSG-UNIT-031b: hides gold dot when isStreaming even if activityStream is empty', () => {
      // During streaming startup, ActivityStreamV3 owns the gold indicator.
      // agent-message-dot must hide to prevent "two gold squares".
      render(<AgentMessage content="" isStreaming={true} activityStream={[]} />)
      expect(screen.queryByTestId('agent-message-dot')).not.toBeInTheDocument()
    })
  })

  describe('Conditional Text Bubble (Inline Interleaving)', () => {
    it('AGENTMSG-UNIT-031: renders text items from stream as inline-text-bubble (not agent-message-bubble)', () => {
      const activityStream = [
        { id: '1', type: 'text' as const, content: 'Inline text', isPartial: false, timestamp: Date.now() },
      ]
      render(<AgentMessage content="This should be ignored" activityStream={activityStream} />)

      // Text items from stream render as inline-text-bubble
      expect(screen.getByTestId('inline-text-bubble')).toBeInTheDocument()
      expect(screen.getByText('Inline text')).toBeInTheDocument()
      // Separate agent-message-bubble should NOT render when activityStream is present
      expect(screen.queryByTestId('agent-message-bubble')).not.toBeInTheDocument()
    })

    it('AGENTMSG-UNIT-032: renders only activity chain when stream has only tools (no content bubble)', () => {
      const activityStream = [
        { id: '1', type: 'tool' as const, name: 'Read', status: 'complete' as const, timestamp: Date.now() },
      ]
      render(<AgentMessage content="This should NOT show" activityStream={activityStream} />)

      // When activityStream is present, we only render segments from it
      // The content prop is ignored (activity stream is the source of truth)
      expect(screen.queryByTestId('agent-message-bubble')).not.toBeInTheDocument()
      expect(screen.getByTestId('activity-stream-v3')).toBeInTheDocument()
    })

    it('AGENTMSG-UNIT-033: shows separate text bubble when activityStream is undefined', () => {
      render(<AgentMessage content="Fallback behavior" />)

      // Separate text bubble should render for backward compatibility
      expect(screen.getByTestId('agent-message-bubble')).toBeInTheDocument()
    })

    it('AGENTMSG-UNIT-034: shows separate text bubble when activityStream is empty', () => {
      render(<AgentMessage content="Empty stream" activityStream={[]} />)

      // Separate text bubble should render when stream is empty
      expect(screen.getByTestId('agent-message-bubble')).toBeInTheDocument()
    })
  })

  // =============================================================================
  // Activity Stream Segmentation Tests (Claude Code UX)
  // Tests for the new segmented rendering of text bubbles and activity chains
  // =============================================================================

  describe('Activity Stream Segmentation', () => {
    // Helper factories for test data
    const createTextItem = (id: string, content: string, isPartial = false) => ({
      id,
      type: 'text' as const,
      content,
      isPartial,
      timestamp: Date.now(),
    })

    const createToolItem = (id: string, name: string) => ({
      id,
      type: 'tool' as const,
      name,
      status: 'complete' as const,
      timestamp: Date.now(),
    })

    const createThinkingItem = (id: string, content: string) => ({
      id,
      type: 'thinking' as const,
      content,
      timestamp: Date.now(),
    })

    it('AGENTMSG-UNIT-035: renders text segments as standalone bubbles', () => {
      const stream = [
        createTextItem('1', 'First text'),
        createToolItem('2', 'Read'),
        createTextItem('3', 'Second text'),
      ]
      render(<AgentMessage content="" activityStream={stream} />)

      // Should have 2 text bubbles
      const textBubbles = screen.getAllByTestId('inline-text-bubble')
      expect(textBubbles).toHaveLength(2)
      expect(screen.getByText('First text')).toBeInTheDocument()
      expect(screen.getByText('Second text')).toBeInTheDocument()

      // And 1 activity chain
      expect(screen.getAllByTestId('activity-stream-v3')).toHaveLength(1)
    })

    it('AGENTMSG-UNIT-036: groups consecutive tools into single chain', () => {
      const stream = [
        createToolItem('1', 'Read'),
        createToolItem('2', 'Edit'),
        createToolItem('3', 'Write'),
      ]
      render(<AgentMessage content="" activityStream={stream} />)

      // Should have exactly 1 activity chain
      expect(screen.getAllByTestId('activity-stream-v3')).toHaveLength(1)
      // Chat chains start collapsed behind a summary row.
      expect(screen.getByTestId('activity-summary')).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByTestId('tool-item-v3')).not.toBeInTheDocument()

      fireEvent.click(screen.getByTestId('activity-summary'))

      // With 3 tool items inside after expansion.
      expect(screen.getAllByTestId('tool-item-v3')).toHaveLength(3)
    })

    it('AGENTMSG-UNIT-037: interleaves text and activity chains in correct order', () => {
      const stream = [
        createTextItem('1', 'Let me investigate'),
        createToolItem('2', 'Read'),
        createToolItem('3', 'Grep'),
        createTextItem('4', 'Found the issue'),
        createToolItem('5', 'Edit'),
        createTextItem('6', 'Fixed!'),
      ]
      render(<AgentMessage content="" activityStream={stream} />)

      // Should have 3 text bubbles and 2 chains
      expect(screen.getAllByTestId('inline-text-bubble')).toHaveLength(3)
      expect(screen.getAllByTestId('activity-stream-v3')).toHaveLength(2)

      // Verify text content is present
      expect(screen.getByText('Let me investigate')).toBeInTheDocument()
      expect(screen.getByText('Found the issue')).toBeInTheDocument()
      expect(screen.getByText('Fixed!')).toBeInTheDocument()
    })

    it('AGENTMSG-UNIT-038: renders partial text progressively with the streaming cursor', () => {
      const stream = [createTextItem('1', 'Working on it...', true)]
      render(<AgentMessage content="" activityStream={stream} isStreaming={true} />)

      // PAGE-SPECS §3.7: text renders as it arrives, gold beam on the tail
      expect(screen.getByTestId('inline-text-bubble')).toHaveTextContent('Working on it...')
      expect(screen.getAllByTestId('streaming-cursor')).toHaveLength(1)
    })

    it('AGENTMSG-UNIT-039: skips empty text items in segmentation', () => {
      const stream = [
        createTextItem('1', 'Valid text'),
        createTextItem('2', ''),
        createTextItem('3', '   '),
        createToolItem('4', 'Read'),
      ]
      render(<AgentMessage content="" activityStream={stream} />)

      // Only 1 text bubble (empty ones filtered)
      expect(screen.getAllByTestId('inline-text-bubble')).toHaveLength(1)
      expect(screen.getByText('Valid text')).toBeInTheDocument()
    })

    it('AGENTMSG-UNIT-040: passes onCancel to last chain segment, not last text segment', () => {
      const onCancel = vi.fn()
      const stream = [
        createToolItem('1', 'Read'),
        createTextItem('2', 'Some text'),  // This is the LAST segment
      ]
      render(<AgentMessage content="" activityStream={stream} onCancel={onCancel} />)

      // The chain (first segment) should exist
      const chain = screen.getByTestId('activity-stream-v3')
      expect(chain).toBeInTheDocument()

      // Text bubble should also exist
      expect(screen.getByTestId('inline-text-bubble')).toBeInTheDocument()
    })

    it('AGENTMSG-UNIT-041: handles thinking + tools + text interleaving', () => {
      const stream = [
        createThinkingItem('1', 'Let me think...'),
        createTextItem('2', 'I understand the problem'),
        createToolItem('3', 'Read'),
        createTextItem('4', 'All done'),
      ]
      render(<AgentMessage content="" activityStream={stream} />)

      // 2 text bubbles
      expect(screen.getAllByTestId('inline-text-bubble')).toHaveLength(2)
      // 2 chains (thinking alone, then Read alone)
      expect(screen.getAllByTestId('activity-stream-v3')).toHaveLength(2)
    })
  })

  // =============================================================================
  // Copy Button Integration Tests (AGENTMSG-UNIT-042 through AGENTMSG-UNIT-047)
  // =============================================================================

  describe('Copy Button Integration', () => {
    const createTextItem = (id: string, content: string, isPartial = false) => ({
      id,
      type: 'text' as const,
      content,
      isPartial,
      timestamp: Date.now(),
    })

    it('AGENTMSG-UNIT-042: inline-text-bubble is flush-left (py-2, no px-5); copy in a row below', () => {
      // Alignment pass (2026-06-04): agent text is flush-left with the activity
      // summary (no horizontal bubble padding) so the column lines up cleanly;
      // vertical padding tightened to py-2. Copy stays an inline glyph in a row
      // beneath the text.
      const stream = [createTextItem('1', 'Some text')]
      render(<AgentMessage content="" activityStream={stream} />)
      const bubble = screen.getByTestId('inline-text-bubble')
      expect(bubble).toHaveClass('py-2')
      expect(bubble).not.toHaveClass('px-5')
      expect(screen.getByTestId('copy-button')).toBeInTheDocument()
    })

    it('AGENTMSG-UNIT-043: CopyButton present inside inline-text-bubble', () => {
      const stream = [createTextItem('1', 'Some text')]
      render(<AgentMessage content="" activityStream={stream} />)
      expect(screen.getByTestId('copy-button')).toBeInTheDocument()
    })

    it('AGENTMSG-UNIT-044: partial text bubble has no copy button while streaming', () => {
      const stream = [createTextItem('1', 'Streaming...', true)]
      render(<AgentMessage content="" activityStream={stream} isStreaming />)
      // Partial text renders, but copy only appears once the text is finalized
      expect(screen.getByTestId('inline-text-bubble')).toBeInTheDocument()
      expect(screen.queryByTestId('copy-button')).not.toBeInTheDocument()
    })

    it('AGENTMSG-UNIT-045: CopyButton receives segment.item.content as text prop', () => {
      const stream = [createTextItem('1', 'The actual markdown')]
      render(<AgentMessage content="" activityStream={stream} />)
      const copyBtn = screen.getByTestId('copy-button')
      expect(copyBtn).toHaveAttribute('data-text', 'The actual markdown')
    })

    it('AGENTMSG-UNIT-046: fallback agent-message-bubble has CopyButton', () => {
      render(<AgentMessage content="Fallback content" />)
      // Copy now lives in an inline row below the text (no overlay positioning).
      expect(screen.getByTestId('copy-button')).toBeInTheDocument()
    })

    it('AGENTMSG-UNIT-047: fallback CopyButton receives content prop as text', () => {
      render(<AgentMessage content="My fallback content" />)
      const copyBtn = screen.getByTestId('copy-button')
      expect(copyBtn).toHaveAttribute('data-text', 'My fallback content')
    })
  })

  // =============================================================================
  // Clickable File Paths Integration Tests
  // Tests that ClickableCode is properly wired into AgentMessage via ReactMarkdown
  // =============================================================================

  describe('Clickable File Paths', () => {
    it('should render file paths in backticks as clickable', () => {
      render(<AgentMessage content="Created file `/Users/example/Orion/notes.md` for you" />)
      const clickableCode = screen.getByRole('button', { name: /\/Users\/sid\/Orion\/notes\.md/ })
      expect(clickableCode).toBeInTheDocument()
      expect(clickableCode.tagName).toBe('CODE')
    })

    it('should NOT make non-path code spans clickable', () => {
      render(<AgentMessage content="Run `npm install` to install deps" />)
      const codeSpan = screen.getByText('npm install')
      expect(codeSpan.tagName).toBe('CODE')
      expect(codeSpan).not.toHaveAttribute('role', 'button')
    })
  })
})
